import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Facturar, LineaDeFactura, receptorParaPostear } from './facturar'

// Sin jsdom (ver la nota de `ticket.test.tsx`): lo que se prueba es el HTML
// que sale, y el estado de un control encendido se siembra con `inicial`, el
// mismo recurso que `lineasIniciales` en `PuntoDeVenta`.

const LISTA = { lista: true, condicion: 'MONOTRIBUTO' as const }

/** Los campos ocultos que viajan con el `<form>` de cobro, ya decodificados. */
function ocultos(html: string): Record<string, string> {
  const salida: Record<string, string> = {}
  for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)) {
    salida[m[1]] = m[2].replaceAll('&quot;', '"').replaceAll('&amp;', '&')
  }
  return salida
}

describe('Facturar en el cobro', () => {
  it('no se renderiza con lista: false', () => {
    const html = renderToStaticMarkup(<Facturar facturacion={{ lista: false, condicion: 'MONOTRIBUTO' }} />)
    expect(html).toBe('')
  })

  it('arranca apagado', () => {
    const html = renderToStaticMarkup(<Facturar facturacion={LISTA} />)
    expect(html).toContain('role="switch"')
    expect(html).toContain('aria-checked="false"')
    expect(html).toContain('Facturar')
    // Apagado no postea nada: el cobro queda idéntico al de antes del ciclo.
    expect(ocultos(html)).toEqual({})
    // Y la identificación no se ofrece hasta que se enciende.
    expect(html).not.toContain('Identificar al comprador')
  })

  it('encendido sin identificar postea facturar y ningún receptor', () => {
    const html = renderToStaticMarkup(<Facturar facturacion={LISTA} inicial={{ encendido: true }} />)
    expect(html).toContain('aria-checked="true"')
    expect(html).toContain('Identificar al comprador')
    expect(ocultos(html)).toEqual({ facturar: '1' })
  })

  it('con DNI cargado postea receptor', () => {
    const html = renderToStaticMarkup(
      <Facturar
        facturacion={LISTA}
        inicial={{ encendido: true, abierto: true, condicion: 'CONSUMIDOR_FINAL', documento: '30.123.456' }}
      />,
    )
    const campos = ocultos(html)
    expect(campos.facturar).toBe('1')
    expect(JSON.parse(campos.receptor)).toEqual({
      condicion: 'CONSUMIDOR_FINAL',
      documento: { tipo: 'DNI', numero: '30123456' },
    })
  })
})

describe('el aviso del CUIT al identificar al comprador', () => {
  const AVISO = 'Para esa condición frente al IVA hace falta el CUIT del comprador.'
  const campos = (condicion: 'CONSUMIDOR_FINAL' | 'MONOTRIBUTO', documento: string) =>
    renderToStaticMarkup(
      <Facturar facturacion={LISTA} inicial={{ encendido: true, abierto: true, condicion, documento }} />,
    )

  // El mismo texto con el que el servidor rechaza (`receptorDelFormulario`):
  // quien no es consumidor final se factura con CUIT, once dígitos.
  it('otra condición sin documento, con un DNI o con un número corto: avisa', () => {
    expect(campos('MONOTRIBUTO', '')).toContain(AVISO)
    expect(campos('MONOTRIBUTO', '30.123.456')).toContain(AVISO)
    expect(campos('MONOTRIBUTO', '20-2222222')).toContain(AVISO)
  })

  it('otra condición con CUIT de 11 dígitos, o consumidor final con DNI: no avisa', () => {
    expect(campos('MONOTRIBUTO', '20-22222222-3')).not.toContain(AVISO)
    expect(campos('CONSUMIDOR_FINAL', '30.123.456')).not.toContain(AVISO)
  })
})

describe('receptorParaPostear', () => {
  it('consumidor final sin documento: nada, es el caso por defecto', () => {
    expect(receptorParaPostear('CONSUMIDOR_FINAL', '')).toBeNull()
    expect(receptorParaPostear('CONSUMIDOR_FINAL', '  ')).toBeNull()
  })

  it('11 dígitos es CUIT, menos es DNI; guiones y puntos se descartan', () => {
    expect(receptorParaPostear('RESPONSABLE_INSCRIPTO', '20-22222222-3')).toEqual({
      condicion: 'RESPONSABLE_INSCRIPTO',
      documento: { tipo: 'CUIT', numero: '20222222223' },
    })
    expect(receptorParaPostear('CONSUMIDOR_FINAL', '30.123.456')).toEqual({
      condicion: 'CONSUMIDOR_FINAL',
      documento: { tipo: 'DNI', numero: '30123456' },
    })
  })

  it('otra condición sin documento viaja igual: el servidor dice qué falta', () => {
    expect(receptorParaPostear('MONOTRIBUTO', '')).toEqual({ condicion: 'MONOTRIBUTO', documento: null })
  })
})

describe('la línea de la factura en el cartel de venta cobrada', () => {
  const linea = (f: Parameters<typeof LineaDeFactura>[0]['factura']) =>
    renderToStaticMarkup(<LineaDeFactura factura={f} ventaId="v-1" />)

  it('autorizada: clase, número y CAE, sin enlace', () => {
    const html = linea({ estado: 'AUTORIZADO', numero: '00003-00000012', clase: 'C', cae: '75123456789012', mensaje: null })
    expect(html).toContain('Factura C 00003-00000012 · CAE 75123456789012')
    expect(html).not.toContain('href')
  })

  it('sin comprobante (estado null): dice que no se facturó', () => {
    const html = linea({
      estado: null,
      numero: null,
      clase: null,
      cae: null,
      mensaje: 'Facturar con ARCA no está incluido en tu plan. Facturá la venta desde su detalle.',
    })
    expect(html).toContain('No se facturó: Facturar con ARCA no está incluido en tu plan.')
    expect(html).toContain('href="/ventas/v-1"')
  })

  it('pendiente sin mensaje: se está emitiendo', () => {
    const html = linea({ estado: 'PENDIENTE', numero: null, clase: null, cae: null, mensaje: null })
    expect(html).toContain('La factura se está emitiendo: mirala en el detalle de la venta.')
    expect(html).not.toContain('No se facturó')
  })

  it('si no, el mensaje y el enlace a la venta', () => {
    const html = linea({ estado: 'PENDIENTE', numero: null, clase: null, cae: null, mensaje: 'ARCA no respondió.' })
    expect(html).toContain('ARCA no respondió.')
    expect(html).toContain('href="/ventas/v-1"')
    expect(html).toContain('Ver la venta')
  })
})
