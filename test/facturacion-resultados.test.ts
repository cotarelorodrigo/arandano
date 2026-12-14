import { describe, it, expect, beforeAll } from 'vitest'
import { ArcaInputError, createArcaClient, createMemoryStore } from 'facturas'
import type { IssueOutcome } from 'facturas'
import { urlApp } from './postgres-efimero'
import { ErrorDeInputFiscal, type EntradaFiscal } from '@/lib/facturacion/puerto'

/**
 * Cómo se traduce lo que sale y lo que vuelve de `facturas`. Vive en test/ por
 * lo mismo que facturacion-fallas.test.ts: construye objetos de la librería, y
 * bajo lib/ sólo arca.ts puede importarla. Ningún caso habla con ARCA: los
 * resultados se arman a mano.
 */
let entradaDeFacturas: typeof import('@/lib/facturacion/arca').entradaDeFacturas
let resultadoDe: typeof import('@/lib/facturacion/arca').resultadoDe
let errorDeInput: typeof import('@/lib/facturacion/arca').errorDeInput
let puertoArca: typeof import('@/lib/facturacion/arca').puertoArca

beforeAll(async () => {
  // arca.ts arrastra lib/db.ts, que arma su Pool al importarse.
  process.env.DATABASE_URL = urlApp()
  // Un cliente con PEMs de relleno: nada de estos tests llega a la red.
  process.env.ARCA_TAX_ID = '20111111112'
  process.env.ARCA_ENVIRONMENT = 'test'
  process.env.ARCA_CERTIFICATE_PEM = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'
  process.env.ARCA_PRIVATE_KEY_PEM = '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----'
  ;({ entradaDeFacturas, resultadoDe, errorDeInput, puertoArca } = await import('@/lib/facturacion/arca'))
})

const base: EntradaFiscal = {
  condicionEmisor: 'MONOTRIBUTO',
  puntoDeVenta: 1,
  fecha: '2026-12-14',
  concepto: 'PRODUCTOS',
  receptor: { condicion: 'CONSUMIDOR_FINAL' },
  items: [{ centavos: 150_000, alicuota: null }],
  totalCentavos: 150_000,
}

describe('entradaDeFacturas', () => {
  it('monotributo va como amount, sin vat', () => {
    const r = entradaDeFacturas(base)
    expect(r.items).toEqual([{ amount: 150_000 }])
    expect(r.issuer).toBe('monotributo')
    expect(r.to.condition).toBe('consumidor_final')
    expect(r.total).toBe(150_000)
    expect(r.date).toBe('2026-12-14')
    expect(r.concept).toBe('products')
    expect(r.service).toBeUndefined()
  })

  it('responsable inscripto va como gross con su alícuota', () => {
    const r = entradaDeFacturas({
      ...base,
      condicionEmisor: 'RESPONSABLE_INSCRIPTO',
      items: [
        { centavos: 11_000_000, alicuota: '21' },
        { centavos: 1_100_000, alicuota: '10.5' },
      ],
      totalCentavos: 12_100_000,
    })
    expect(r.issuer).toBe('responsable_inscripto')
    expect(r.items).toEqual([
      { gross: 11_000_000, vat: 21 },
      { gross: 1_100_000, vat: 10.5 },
    ])
  })

  it('un ítem de responsable inscripto sin alícuota no se manda como IVA 0', () => {
    const f = () =>
      entradaDeFacturas({
        ...base,
        condicionEmisor: 'RESPONSABLE_INSCRIPTO',
        items: [{ centavos: 100, alicuota: null }],
      })
    expect(f).toThrow(ErrorDeInputFiscal)
    expect(f).toThrow(/falta la alícuota/)
    try {
      f()
    } catch (e) {
      expect((e as ErrorDeInputFiscal).codigo).toBe('OTRO')
    }
  })

  it('servicios llevan período y vencimiento con la fecha del comprobante', () => {
    const r = entradaDeFacturas({ ...base, concepto: 'SERVICIOS' })
    expect(r.concept).toBe('services')
    expect(r.service).toEqual({ from: '2026-12-14', to: '2026-12-14', dueDate: '2026-12-14' })
  })

  // Spec, decisión 6 (M9 de la review final): el período del servicio es el
  // día de la VENTA; el vencimiento de pago, el del comprobante, que la
  // librería exige igual o posterior a la fecha de la factura.
  it('con la fecha de la venta, el período es ese día y el vencimiento el del comprobante', () => {
    const r = entradaDeFacturas({ ...base, concepto: 'SERVICIOS', fechaDeLaVenta: '2026-12-10' })
    expect(r.date).toBe('2026-12-14')
    expect(r.service).toEqual({ from: '2026-12-10', to: '2026-12-10', dueDate: '2026-12-14' })
  })

  // Una entrada congelada antes de este cambio no la trae, y un reintento tiene
  // que mandar EXACTAMENTE lo que se reservó con esa clave.
  it('una entrada sin la fecha de la venta sigue mandando la del comprobante', () => {
    const r = entradaDeFacturas({ ...base, concepto: 'SERVICIOS' })
    expect(r.service).toEqual({ from: '2026-12-14', to: '2026-12-14', dueDate: '2026-12-14' })
  })

  it('productos sin servicios no mandan período aunque haya fecha de la venta', () => {
    const r = entradaDeFacturas({ ...base, fechaDeLaVenta: '2026-12-10' })
    expect(r.service).toBeUndefined()
  })

  it('productos y servicios también llevan período', () => {
    const r = entradaDeFacturas({ ...base, concepto: 'PRODUCTOS_Y_SERVICIOS' })
    expect(r.concept).toBe('products_and_services')
    expect(r.service).toEqual({ from: '2026-12-14', to: '2026-12-14', dueDate: '2026-12-14' })
  })

  it('el receptor identificado lleva su condición, CUIT y DNI', () => {
    const r = entradaDeFacturas({
      ...base,
      receptor: { condicion: 'RESPONSABLE_INSCRIPTO', cuit: '30711111119' },
    })
    expect(r.to).toMatchObject({ condition: 'responsable_inscripto', cuit: '30711111119' })
    const cf = entradaDeFacturas({
      ...base,
      receptor: { condicion: 'CONSUMIDOR_FINAL', dni: '30111222' },
    })
    expect(cf.to).toMatchObject({ condition: 'consumidor_final', dni: '30111222' })
  })
})

// Lo mínimo de un IssueOutcome: resultadoDe sólo mira estos campos.
const comoOutcome = (o: unknown) => o as IssueOutcome

describe('resultadoDe', () => {
  it('una autorización lleva número, CAE, vencimiento y QR', () => {
    expect(
      resultadoDe(
        comoOutcome({
          kind: 'authorized',
          recoveredByMatch: false,
          voucher: { number: 12, cae: '7412345678901', caeExpiry: '2026-12-24', qr: 'https://qr' },
        }),
      ),
    ).toEqual({
      tipo: 'AUTORIZADO',
      numero: 12,
      cae: '7412345678901',
      caeVencimiento: '2026-12-24',
      qr: 'https://qr',
    })
  })

  it('una autorización sin QR no se pierde: qr null', () => {
    const r = resultadoDe(
      comoOutcome({
        kind: 'authorized',
        recoveredByMatch: true,
        voucher: { number: 3, cae: '1', caeExpiry: '2026-12-24' },
      }),
    )
    expect(r).toMatchObject({ tipo: 'AUTORIZADO', qr: null })
  })

  it('un rechazo junta los motivos de ARCA', () => {
    expect(
      resultadoDe(
        comoOutcome({
          kind: 'rejected',
          attempted: { salesPoint: 1, voucherType: 11, number: 5 },
          issues: [{ code: '10016', message: 'x' }],
        }),
      ),
    ).toEqual({ tipo: 'RECHAZADO', numero: 5, motivos: ['10016: x'] })
  })

  it('un rechazo sin código no inventa uno', () => {
    const r = resultadoDe(
      comoOutcome({ kind: 'rejected', attempted: { number: 5 }, issues: [{ message: 'y' }] }),
    )
    expect(r).toEqual({ tipo: 'RECHAZADO', numero: 5, motivos: ['y'] })
  })

  it.each([
    [{ kind: 'not_found' }, 'VACIO'],
    [{ kind: 'failed', error: {} }, 'FALLO'],
    [{ kind: 'aborted' }, 'FALLO'],
    [{ kind: 'incomplete', reason: 'r' }, 'INCOMPLETO'],
    [{ kind: 'blocked', by: 'k', byTaxId: '1' }, 'BLOQUEADO'],
    [{ kind: 'superseded', by: 'k', byTaxId: '1' }, 'SUPERADO'],
  ])('el lookup %j cae en la consulta %s', (lookup, consulta) => {
    expect(
      resultadoDe(
        comoOutcome({ kind: 'indeterminate', attempted: { number: 7 }, lookup }),
      ),
    ).toMatchObject({ tipo: 'INDETERMINADO', numero: 7, consulta })
  })

  // M6 de la review final: `by` es la clave que ocupa la secuencia, o sea el
  // id de otra fila de comprobantes_fiscales. Sólo el bloqueo la lleva: es lo
  // que hay que resolver primero.
  it('el bloqueo dice por qué clave', () => {
    const lookup = { kind: 'blocked', by: '0193a1b2-0000-7000-8000-000000000001', byTaxId: '1' }
    expect(
      resultadoDe(comoOutcome({ kind: 'indeterminate', attempted: { number: 7 }, lookup })),
    ).toEqual({
      tipo: 'INDETERMINADO',
      numero: 7,
      consulta: 'BLOQUEADO',
      bloqueadoPor: '0193a1b2-0000-7000-8000-000000000001',
    })
    const vacio = resultadoDe(
      comoOutcome({ kind: 'indeterminate', attempted: { number: 7 }, lookup: { kind: 'not_found' } }),
    )
    expect(vacio).toEqual({ tipo: 'INDETERMINADO', numero: 7, consulta: 'VACIO' })
  })

  it('un conflicto lleva el número intentado', () => {
    expect(
      resultadoDe(comoOutcome({ kind: 'conflict', attempted: { number: 9 }, reason: 'r' })),
    ).toEqual({ tipo: 'CONFLICTO', numero: 9 })
  })
})

describe('errorDeInput', () => {
  it('el umbral de identificación es FALTA_IDENTIFICAR', () => {
    const e = errorDeInput(
      new ArcaInputError('falta', { code: 'ARCA_INPUT_MISSING_FIELD', field: 'to' }),
    )
    expect(e.codigo).toBe('FALTA_IDENTIFICAR')
    expect(e.message).toContain('DNI o CUIT')
  })

  it('un campo faltante que no es el receptor es OTRO, con el mensaje de la librería', () => {
    const e = errorDeInput(
      new ArcaInputError('falta total', { code: 'ARCA_INPUT_MISSING_FIELD', field: 'total' }),
    )
    expect(e.codigo).toBe('OTRO')
    expect(e.message).toBe('falta total')
  })

  it('la fecha fuera de ventana y la reserva inexistente tienen su código', () => {
    expect(
      errorDeInput(new ArcaInputError('f', { code: 'ARCA_INPUT_DATE_OUTSIDE_WINDOW' })).codigo,
    ).toBe('FECHA_FUERA_DE_VENTANA')
    expect(
      errorDeInput(new ArcaInputError('r', { code: 'ARCA_INPUT_RESERVATION_NOT_FOUND' })).codigo,
    ).toBe('SIN_RESERVA')
  })

  it('cualquier otro código es OTRO', () => {
    expect(
      errorDeInput(new ArcaInputError('m', { code: 'ARCA_INPUT_AMOUNT_MISMATCH' })).codigo,
    ).toBe('OTRO')
  })
})

describe('la vista previa de verdad, sin red', () => {
  // `preview()` no hace I/O. createArcaClient sólo valida la forma de los PEM
  // (el encabezado), no que sean un certificado real: con encabezados de
  // relleno alcanza, y no hay secretos de por medio.
  const previa = (e: EntradaFiscal) =>
    createArcaClient({
      taxId: '20111111112',
      environment: 'test',
      certificatePem: '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----',
      privateKeyPem: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----',
      store: createMemoryStore(),
    }).preview(entradaDeFacturas(e), { representedTaxId: '20222222223' })

  it('una Factura C de ARS 1 a consumidor final es la clase C, tipo 11', () => {
    const p = previa({ ...base, items: [{ centavos: 100, alicuota: null }], totalCentavos: 100 })
    expect(p.voucherClass).toBe('C')
    expect(p.voucherType).toBe(11)
    expect(p.date).toBe('2026-12-14')
    expect(p.amounts.sentTotal).toBe(100)
  })

  it('un responsable inscripto a consumidor final es Factura B, tipo 6', () => {
    const p = previa({
      ...base,
      condicionEmisor: 'RESPONSABLE_INSCRIPTO',
      items: [{ centavos: 12_100, alicuota: '21' }],
      totalCentavos: 12_100,
    })
    expect(p.voucherClass).toBe('B')
    expect(p.voucherType).toBe(6)
    expect(p.amounts.sentTotal).toBe(12_100)
  })
})

// M10 de la review final: `sentTotal` es el `total` que le pasamos, así que
// compararlo con lo armado no prueba nada. `computedTotal` es el que la
// librería suma desde los renglones: ése es el que tiene que dar lo cobrado.
// Con un responsable inscripto la librería tolera un centavo por alícuota
// entre los dos (lo absorbe en el IVA): justo el caso donde sólo comparar
// `computedTotal` lo ve.
describe('previsualizar devuelve el total que la librería calcula desde los renglones', () => {
  it('no el que le mandamos', () => {
    const p = puertoArca()!.previsualizar({
      entrada: {
        ...base,
        condicionEmisor: 'RESPONSABLE_INSCRIPTO',
        items: [{ centavos: 12_100, alicuota: '21' }],
        totalCentavos: 12_101,
      },
      cuitRepresentado: '20222222223',
    })
    expect(p.totalCentavos).toBe(12_100)
  })
})

describe('un error de input sale del puerto como ErrorDeInputFiscal', () => {
  // Quien emite trata distinto un ErrorDeArca (ARCA no respondió: se reintenta)
  // que un ErrorDeInputFiscal (el pedido está mal: se rechaza). Si el segundo
  // se disfrazara del primero, una alícuota faltante se reintentaría para siempre.
  const sinAlicuota: EntradaFiscal = {
    ...base,
    condicionEmisor: 'RESPONSABLE_INSCRIPTO',
    items: [{ centavos: 100, alicuota: null }],
  }
  const cuit = '20222222223'

  it('previsualizar', () => {
    const f = () => puertoArca()!.previsualizar({ entrada: sinAlicuota, cuitRepresentado: cuit })
    expect(f).toThrow(ErrorDeInputFiscal)
    expect(f).toThrow(expect.objectContaining({ codigo: 'OTRO' }))
  })

  // La entrada se arma antes de llamar a `issue`, así que falla antes de
  // tocar el store, el login o la red.
  it('emitir', async () => {
    const p = puertoArca()!.emitir({ clave: 'c1', entrada: sinAlicuota, cuitRepresentado: cuit })
    await expect(p).rejects.toBeInstanceOf(ErrorDeInputFiscal)
    await expect(p).rejects.toMatchObject({ codigo: 'OTRO' })
  })
})
