import { describe, expect, it } from 'vitest'
import { ErrorFiscal } from './errores'
import { receptorDelFormulario } from './receptor'

function datos(receptor?: unknown): FormData {
  const f = new FormData()
  if (receptor !== undefined) f.set('receptor', typeof receptor === 'string' ? receptor : JSON.stringify(receptor))
  return f
}

const SIGUE = 'Facturá la venta desde su detalle.'

/** El texto con el que rechaza, o null si no rechaza. */
function texto(receptor: unknown, siguePaso?: string): string | null {
  try {
    receptorDelFormulario(datos(receptor), siguePaso)
    return null
  } catch (e) {
    expect(e).toBeInstanceOf(ErrorFiscal)
    expect((e as ErrorFiscal).codigo).toBe('DATOS_DE_FACTURA')
    return (e as ErrorFiscal).message
  }
}

describe('receptorDelFormulario: lo que acepta', () => {
  it('sin campo: consumidor final sin identificar', () => {
    expect(receptorDelFormulario(datos())).toEqual({ condicion: 'CONSUMIDOR_FINAL', documento: null })
    expect(receptorDelFormulario(datos('  '))).toEqual({ condicion: 'CONSUMIDOR_FINAL', documento: null })
  })

  it('consumidor final con DNI o con CUIT', () => {
    const dni = { condicion: 'CONSUMIDOR_FINAL', documento: { tipo: 'DNI', numero: '30123456' } }
    expect(receptorDelFormulario(datos(dni))).toEqual(dni)
    const cuit = { condicion: 'CONSUMIDOR_FINAL', documento: { tipo: 'CUIT', numero: '20222222223' } }
    expect(receptorDelFormulario(datos(cuit))).toEqual(cuit)
  })

  it('otra condición con CUIT de 11 dígitos', () => {
    const r = { condicion: 'RESPONSABLE_INSCRIPTO', documento: { tipo: 'CUIT', numero: '20222222223' } }
    expect(receptorDelFormulario(datos(r))).toEqual(r)
  })
})

describe('receptorDelFormulario: los textos, con y sin el paso siguiente', () => {
  const casos: [string, unknown, string][] = [
    ['JSON ilegible', '{no', 'No se entendió el comprador que llegó.'],
    ['condición desconocida', { condicion: 'OTRA', documento: null }, 'No se entendió el comprador que llegó.'],
    [
      'documento de largo inválido',
      { condicion: 'CONSUMIDOR_FINAL', documento: { tipo: 'DNI', numero: '123' } },
      'El DNI o CUIT del comprador tiene que tener entre 7 y 11 números.',
    ],
    [
      'otra condición sin documento',
      { condicion: 'MONOTRIBUTO', documento: null },
      'Para esa condición frente al IVA hace falta el CUIT del comprador.',
    ],
    // ARCA no acepta otro documento que el CUIT para quien no es consumidor
    // final: con un DNI, la librería rechazaría el pedido y quien cobra leería
    // "Escribinos" en vez de qué corregir.
    [
      'otra condición con DNI',
      { condicion: 'RESPONSABLE_INSCRIPTO', documento: { tipo: 'DNI', numero: '30123456' } },
      'Para esa condición frente al IVA hace falta el CUIT del comprador.',
    ],
    [
      'otra condición con "CUIT" de menos de 11 dígitos',
      { condicion: 'EXENTO', documento: { tipo: 'CUIT', numero: '301234567' } },
      'Para esa condición frente al IVA hace falta el CUIT del comprador.',
    ],
  ]

  it.each(casos)('%s', (_caso, receptor, esperado) => {
    expect(texto(receptor)).toBe(esperado)
    expect(texto(receptor, SIGUE)).toBe(`${esperado} ${SIGUE}`)
  })
})
