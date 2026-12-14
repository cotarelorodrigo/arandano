import { describe, expect, it } from 'vitest'
import {
  numeroFiscal,
  sePuedeReintentar,
  sePuedeVolverAFacturar,
  textoDelComprobante,
  type ResumenComprobante,
} from './formato'

function comprobante(c: Partial<ResumenComprobante> = {}): ResumenComprobante {
  return {
    id: 'c1',
    estado: 'PENDIENTE',
    clase: 'C',
    puntoDeVenta: 1,
    numero: null,
    cae: null,
    caeVencimiento: null,
    qrUrl: null,
    detalleError: null,
    bloqueadoPor: null,
    ...c,
  }
}

const ESTADOS: ResumenComprobante['estado'][] = [
  'PENDIENTE',
  'AUTORIZADO',
  'RECHAZADO',
  'INDETERMINADO',
  'EN_CONFLICTO',
  'CERRADO_SIN_EMITIR',
]

describe('numeroFiscal', () => {
  it('punto de venta a 5 y número a 8, con guion', () => {
    expect(numeroFiscal(1, 12)).toBe('00001-00000012')
    expect(numeroFiscal(99999, 12345678)).toBe('99999-12345678')
  })
})

describe('textoDelComprobante', () => {
  it('AUTORIZADO: clase, número, CAE recortado y vencimiento en formato de acá', () => {
    expect(
      textoDelComprobante(
        comprobante({
          estado: 'AUTORIZADO',
          numero: 12,
          cae: '75123456789012',
          caeVencimiento: '2026-12-24',
        }),
      ),
    ).toBe('Factura C 00001-00000012 · CAE 7512… · vence 24/12/2026')
  })

  it('PENDIENTE', () => {
    expect(textoDelComprobante(comprobante({ estado: 'PENDIENTE', detalleError: 'ARCA no respondió' }))).toBe(
      'Factura pendiente: ARCA no respondió. Reintentala.',
    )
    // Recién creada, todavía sin resultado: mismo texto.
    expect(textoDelComprobante(comprobante({ estado: 'PENDIENTE' }))).toBe(
      'Factura pendiente: ARCA no respondió. Reintentala.',
    )
  })

  it('PENDIENTE por delegación revocada: dice qué revisar', () => {
    expect(
      textoDelComprobante(
        comprobante({
          estado: 'PENDIENTE',
          detalleError: 'ARCA no nos deja facturar por este CUIT: revisá la delegación en /facturacion',
        }),
      ),
    ).toBe(
      'Factura pendiente: ARCA no nos deja facturar por este CUIT: revisá la delegación en /facturacion. Reintentala.',
    )
  })

  it('INDETERMINADO', () => {
    expect(textoDelComprobante(comprobante({ estado: 'INDETERMINADO' }))).toBe(
      'No sabemos si ARCA la emitió. Reintentá: primero se consulta, nunca se emite dos veces.',
    )
  })

  it('INDETERMINADO con detalle: lo precisa', () => {
    expect(
      textoDelComprobante(
        comprobante({
          estado: 'INDETERMINADO',
          detalleError: 'Otra factura de este local espera resolverse; reintentá esa primero',
        }),
      ),
    ).toBe(
      'No sabemos si ARCA la emitió. Reintentá: primero se consulta, nunca se emite dos veces. Otra factura de este local espera resolverse; reintentá esa primero.',
    )
  })

  it('RECHAZADO', () => {
    expect(
      textoDelComprobante(comprobante({ estado: 'RECHAZADO', detalleError: 'El DNI no es válido' })),
    ).toBe('ARCA la rechazó: El DNI no es válido. Corregí el dato y volvé a facturar.')
  })

  // El detalle de `FALTA_IDENTIFICAR` es una oración entera, con su punto: al
  // componer no puede quedar "DNI o CUIT.. Corregí".
  it('RECHAZADO con un detalle que ya termina en punto: un solo punto', () => {
    expect(
      textoDelComprobante(
        comprobante({
          estado: 'RECHAZADO',
          detalleError: 'Desde $ 10.000.000 ARCA pide identificar al consumidor final: cargá su DNI o CUIT.',
        }),
      ),
    ).toBe(
      'ARCA la rechazó: Desde $ 10.000.000 ARCA pide identificar al consumidor final: cargá su DNI o CUIT. Corregí el dato y volvé a facturar.',
    )
  })

  it('PENDIENTE e INDETERMINADO con un detalle que termina en punto: tampoco lo duplican', () => {
    expect(textoDelComprobante(comprobante({ estado: 'PENDIENTE', detalleError: 'Algo pasó.' }))).toBe(
      'Factura pendiente: Algo pasó. Reintentala.',
    )
    expect(textoDelComprobante(comprobante({ estado: 'INDETERMINADO', detalleError: 'Algo pasó.' }))).toBe(
      'No sabemos si ARCA la emitió. Reintentá: primero se consulta, nunca se emite dos veces. Algo pasó.',
    )
  })

  it('EN_CONFLICTO', () => {
    expect(textoDelComprobante(comprobante({ estado: 'EN_CONFLICTO', numero: 12 }))).toBe(
      'Otro comprobante ocupa ese número en ARCA. Avisanos para revisarlo.',
    )
  })

  // Llegan acá dos caminos (comprobantes.ts): la fecha de la entrada salió de
  // la ventana de ARCA, o la secuencia del punto de venta siguió de largo con
  // otra clave (SUPERADO). En los dos esta factura no se emitió y no se puede
  // completar; "ya pasó el plazo" sólo describía el primero.
  it('CERRADO_SIN_EMITIR: un texto que sirve para la fecha vencida y para la secuencia superada', () => {
    const texto = textoDelComprobante(comprobante({ estado: 'CERRADO_SIN_EMITIR' }))
    expect(texto).toBe('Esta factura no se emitió en ARCA y ya no se puede completar. Volvé a facturar.')
    expect(texto).not.toMatch(/plazo/)
  })
})

describe('qué se puede hacer con cada estado', () => {
  it('sePuedeReintentar: sólo PENDIENTE e INDETERMINADO', () => {
    const si = ESTADOS.filter((estado) => sePuedeReintentar(comprobante({ estado })))
    expect(si).toEqual(['PENDIENTE', 'INDETERMINADO'])
  })

  it('sePuedeVolverAFacturar: sin factura, RECHAZADO y CERRADO_SIN_EMITIR', () => {
    expect(sePuedeVolverAFacturar(null)).toBe(true)
    const si = ESTADOS.filter((estado) => sePuedeVolverAFacturar(comprobante({ estado })))
    expect(si).toEqual(['RECHAZADO', 'CERRADO_SIN_EMITIR'])
  })
})
