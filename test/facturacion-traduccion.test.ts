import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { ArcaInputError, ArcaLockTimeoutError, createArcaClient } from 'facturas'
import { urlApp } from './postgres-efimero'
import type { PedidoDeFactura } from '@/lib/facturacion/puerto'

/**
 * La traducción entre el puerto propio y `facturas`, en las dos direcciones:
 * nuestro pedido → su `IssueInput`, y su `IssueOutcome` → nuestro resultado.
 * Vive en test/ y no al lado de arca.ts por lo mismo que
 * test/facturacion-fallas.test.ts: construye objetos de la librería, y bajo
 * lib/ el único que puede importarla es arca.ts (test/limite-de-facturas.test.ts).
 *
 * Nada de esto habla con ARCA. Los outcomes se arman a mano con la forma de
 * los tipos de `facturas` 0.28.0, y el `preview` que se usa es puro: sin
 * store, sin WSAA, sin SOAP. Por eso alcanza un certificado de mentira — la
 * librería al construir el cliente sólo mira el encabezado del PEM.
 */
let arca: typeof import('@/lib/facturacion/arca')

const CERT_DE_MENTIRA = '-----BEGIN CERTIFICATE-----\nno-es-un-certificado\n-----END CERTIFICATE-----'
const CLAVE_DE_MENTIRA = '-----BEGIN PRIVATE KEY-----\nno-es-una-clave\n-----END PRIVATE KEY-----'

/** Un cliente sólo para `preview`, que no hace I/O. */
const clienteSinRed = () =>
  createArcaClient({
    taxId: '20111111112',
    environment: 'test',
    certificatePem: CERT_DE_MENTIRA,
    privateKeyPem: CLAVE_DE_MENTIRA,
  })

/** Hoy en Argentina: `preview` valida la ventana de fechas contra el reloj. */
const hoy = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date())

const ENV_ARCA = ['ARCA_TAX_ID', 'ARCA_ENVIRONMENT', 'ARCA_CERTIFICATE_PEM', 'ARCA_PRIVATE_KEY_PEM'] as const
const envAntes: Record<string, string | undefined> = {}

beforeAll(async () => {
  // arca.ts arrastra lib/db.ts, que arma su Pool al importarse.
  process.env.DATABASE_URL = urlApp()
  arca = await import('@/lib/facturacion/arca')
})

const monotributoProductos: PedidoDeFactura = {
  emisor: 'MONOTRIBUTO',
  puntoDeVenta: 3,
  fecha: '2026-12-19',
  concepto: 'PRODUCTOS',
  receptor: { condicion: 'CONSUMIDOR_FINAL', documento: null },
  items: [
    { descripcion: 'Funda', centavos: 150000, alicuota: null },
    { descripcion: 'Vidrio templado', centavos: 80050, alicuota: null },
  ],
  totalCentavos: 230050,
}

describe('aInputDeFacturas', () => {
  it('monotributo, productos, consumidor final sin documento', () => {
    expect(arca.aInputDeFacturas(monotributoProductos)).toEqual({
      issuer: 'monotributo',
      salesPoint: 3,
      date: '2026-12-19',
      concept: 'products',
      to: { condition: 'consumidor_final' },
      items: [
        { amount: 150000, description: 'Funda' },
        { amount: 80050, description: 'Vidrio templado' },
      ],
    })
  })

  it('consumidor final con DNI', () => {
    const input = arca.aInputDeFacturas({
      ...monotributoProductos,
      receptor: { condicion: 'CONSUMIDOR_FINAL', documento: { tipo: 'DNI', numero: '30111222' } },
    })
    expect(input.to).toEqual({ condition: 'consumidor_final', dni: '30111222' })
  })

  it('consumidor final con CUIT', () => {
    const input = arca.aInputDeFacturas({
      ...monotributoProductos,
      receptor: { condicion: 'CONSUMIDOR_FINAL', documento: { tipo: 'CUIT', numero: '20111111112' } },
    })
    expect(input.to).toEqual({ condition: 'consumidor_final', cuit: '20111111112' })
  })

  it('responsable inscripto con dos alícuotas y el CUIT del receptor', () => {
    expect(
      arca.aInputDeFacturas({
        emisor: 'RESPONSABLE_INSCRIPTO',
        puntoDeVenta: 2,
        fecha: '2026-12-19',
        concepto: 'PRODUCTOS',
        receptor: {
          condicion: 'RESPONSABLE_INSCRIPTO',
          documento: { tipo: 'CUIT', numero: '30700000016' },
        },
        items: [
          { descripcion: 'Celular', centavos: 121000, alicuota: '21' },
          { descripcion: 'Cargador', centavos: 11050, alicuota: '10.5' },
        ],
        totalCentavos: 132050,
      }),
    ).toEqual({
      issuer: 'responsable_inscripto',
      salesPoint: 2,
      date: '2026-12-19',
      concept: 'products',
      to: { condition: 'responsable_inscripto', cuit: '30700000016' },
      items: [
        { gross: 121000, vat: 21, description: 'Celular' },
        { gross: 11050, vat: 10.5, description: 'Cargador' },
      ],
    })
  })

  it('servicios: lleva `service` con las tres fechas iguales a la del comprobante', () => {
    const input = arca.aInputDeFacturas({
      ...monotributoProductos,
      concepto: 'SERVICIOS',
      items: [{ descripcion: 'Cambio de pantalla', centavos: 5000000, alicuota: null }],
      totalCentavos: 5000000,
    })
    expect(input.concept).toBe('services')
    expect(input.service).toEqual({ from: '2026-12-19', to: '2026-12-19', dueDate: '2026-12-19' })
  })

  it('productos y servicios también lleva `service`', () => {
    const input = arca.aInputDeFacturas({ ...monotributoProductos, concepto: 'PRODUCTOS_Y_SERVICIOS' })
    expect(input.concept).toBe('products_and_services')
    expect(input.service).toEqual({ from: '2026-12-19', to: '2026-12-19', dueDate: '2026-12-19' })
  })

  it('sólo productos no lleva `service`', () => {
    expect(arca.aInputDeFacturas(monotributoProductos)).not.toHaveProperty('service')
  })

  it('lo que arma, `facturas` lo acepta: el total enviado es el del pedido', () => {
    const preview = clienteSinRed().preview(
      arca.aInputDeFacturas({ ...monotributoProductos, fecha: hoy() }),
    )
    expect(preview).toMatchObject({ voucherClass: 'C', voucherType: 11 })
    expect(preview.amounts.sentTotal).toBe(230050)
  })
})

// --- resultadoDe -----------------------------------------------------------

const voucher = {
  salesPoint: 3,
  voucherType: 11,
  number: 42,
  voucherClass: 'C' as const,
  date: '2026-12-19',
  cae: '76123456789012',
  caeExpiry: '2026-12-29',
  qr: 'https://www.arca.gob.ar/fe/qr/?p=xyz',
}
const intento = { salesPoint: 3, voucherType: 11, number: 42 }
const AUTORIZADO = {
  tipo: 'AUTORIZADO',
  tipoDeComprobante: 11,
  clase: 'C',
  numero: 42,
  cae: '76123456789012',
  caeVence: '2026-12-29',
  fecha: '2026-12-19',
  qrUrl: 'https://www.arca.gob.ar/fe/qr/?p=xyz',
}

type Outcome = Parameters<typeof import('@/lib/facturacion/arca').resultadoDe>[0]
/** Los outcomes se arman a mano: sólo con los campos que la traducción lee. */
const outcome = (o: unknown) => o as Outcome

describe('resultadoDe', () => {
  it('authorized', () => {
    expect(
      arca.resultadoDe(outcome({ kind: 'authorized', recoveredByMatch: false, voucher, authorization: {} })),
    ).toEqual(AUTORIZADO)
  })

  it('authorized por coincidencia (recoveredByMatch): también autorizado', () => {
    expect(
      arca.resultadoDe(
        outcome({ kind: 'authorized', recoveredByMatch: true, voucher, attempt: {}, lookup: { number: 42 } }),
      ),
    ).toEqual(AUTORIZADO)
  })

  it('authorized sin QR: el CAE no se pierde por el QR', () => {
    const sinQr: Partial<typeof voucher> = { ...voucher }
    delete sinQr.qr
    expect(
      arca.resultadoDe(outcome({ kind: 'authorized', recoveredByMatch: false, voucher: sinQr, authorization: {} })),
    ).toEqual({ ...AUTORIZADO, qrUrl: null })
  })

  it('rejected: los motivos con su código', () => {
    expect(
      arca.resultadoDe(
        outcome({
          kind: 'rejected',
          attempted: intento,
          authorization: {},
          issues: [
            { service: 'wsfe', operation: 'FECAESolicitar', source: 'error', category: 'business', code: '10016', message: 'Fecha fuera de rango' },
            { service: 'wsfe', operation: 'FECAESolicitar', source: 'observation', category: 'observation', message: 'Sin código' },
          ],
        }),
      ),
    ).toEqual({
      tipo: 'RECHAZADO',
      motivos: [
        { codigo: '10016', mensaje: 'Fecha fuera de rango' },
        { codigo: null, mensaje: 'Sin código' },
      ],
    })
  })

  it.each([
    [{ kind: 'not_found' }, 'NO_ENCONTRADO'],
    [{ kind: 'incomplete', reason: 'sin CAE' }, 'INCOMPLETO'],
    [{ kind: 'failed', error: { name: 'ArcaTransportError', message: 'x' } }, 'FALLO'],
    [{ kind: 'aborted' }, 'CORTADO'],
    [{ kind: 'blocked', by: 'otra-clave', byTaxId: '20111111112' }, 'BLOQUEADO'],
    [{ kind: 'superseded', by: 'otra-clave', byTaxId: '20111111112' }, 'SUPERADO'],
  ])('indeterminate con lookup %o → %s', (lookup, consulta) => {
    expect(
      arca.resultadoDe(outcome({ kind: 'indeterminate', attempted: intento, attempt: {}, lookup })),
    ).toEqual({ tipo: 'INDETERMINADO', consulta })
  })

  it('conflict: el número que se intentó', () => {
    expect(
      arca.resultadoDe(
        outcome({ kind: 'conflict', attempted: intento, attempt: {}, found: { number: 42 }, reason: 'otro total' }),
      ),
    ).toEqual({ tipo: 'EN_CONFLICTO', numero: 42 })
  })
})

// --- fallaDeDatos ----------------------------------------------------------

describe('fallaDeDatos', () => {
  it('fecha fuera de la ventana de ARCA → FUERA_DE_FECHA', () => {
    const e = new ArcaInputError('fuera', {
      code: 'ARCA_INPUT_DATE_OUTSIDE_WINDOW',
      field: 'date',
      window: { from: '2026-12-09', to: '2026-12-29' },
    })
    expect(arca.fallaDeDatos(e)).toBe('FUERA_DE_FECHA')
  })

  // El código del umbral no está en la documentación: sale de la propia
  // librería. Se pide el preview de verdad de ARS 10.000.000 a un consumidor
  // final sin documento (RG 5866, docs/guides/invoices.md) y se lee qué lanza:
  // `ARCA_INPUT_MISSING_FIELD` con `field: 'to'`. Si una versión nueva lo
  // cambia, este caso se pone rojo en vez de dejar pasar el error como OTRA.
  it('consumidor final sin identificar desde ARS 10.000.000 → FALTA_IDENTIFICAR', () => {
    const pedido: PedidoDeFactura = {
      ...monotributoProductos,
      fecha: hoy(),
      items: [{ descripcion: 'Notebook', centavos: 1_000_000_000, alicuota: null }],
      totalCentavos: 1_000_000_000,
    }
    let lanzado: unknown
    try {
      clienteSinRed().preview(arca.aInputDeFacturas(pedido))
    } catch (e) {
      lanzado = e
    }
    expect(lanzado).toBeInstanceOf(ArcaInputError)
    expect(lanzado).toMatchObject({ code: 'ARCA_INPUT_MISSING_FIELD', field: 'to' })
    expect(arca.fallaDeDatos(lanzado)).toBe('FALTA_IDENTIFICAR')
  })

  it('un centavo menos del umbral no exige identificar', () => {
    const pedido: PedidoDeFactura = {
      ...monotributoProductos,
      fecha: hoy(),
      items: [{ descripcion: 'Notebook', centavos: 999_999_999, alicuota: null }],
      totalCentavos: 999_999_999,
    }
    expect(() => clienteSinRed().preview(arca.aInputDeFacturas(pedido))).not.toThrow()
  })

  it('otro campo faltante no es "falta identificar"', () => {
    const e = new ArcaInputError('falta', { code: 'ARCA_INPUT_MISSING_FIELD', field: 'salesPoint' })
    expect(arca.fallaDeDatos(e)).toBe('OTRA')
  })

  it('cualquier otro ArcaInputError → OTRA', () => {
    const e = new ArcaInputError('monto', { code: 'ARCA_INPUT_INVALID_AMOUNT', field: 'items[0].amount' })
    expect(arca.fallaDeDatos(e)).toBe('OTRA')
  })

  it('un Error cualquiera no es una falla de datos: null', () => {
    expect(arca.fallaDeDatos(new Error('red'))).toBeNull()
    expect(arca.fallaDeDatos('texto')).toBeNull()
  })
})

// --- validar, con el puerto real ------------------------------------------

describe('validar (puerto real, sin red)', () => {
  let validar: NonNullable<ReturnType<typeof import('@/lib/facturacion/arca').puertoArca>>['validar']

  beforeAll(() => {
    for (const v of ENV_ARCA) envAntes[v] = process.env[v]
    process.env.ARCA_TAX_ID = '20111111112'
    process.env.ARCA_ENVIRONMENT = 'test'
    process.env.ARCA_CERTIFICATE_PEM = CERT_DE_MENTIRA
    process.env.ARCA_PRIVATE_KEY_PEM = CLAVE_DE_MENTIRA
    const puerto = arca.puertoArca()
    expect(puerto).not.toBeNull()
    validar = puerto!.validar
  })

  afterAll(() => {
    for (const v of ENV_ARCA) {
      if (envAntes[v] === undefined) delete process.env[v]
      else process.env[v] = envAntes[v]
    }
    delete (globalThis as { arandanoArca?: unknown }).arandanoArca
  })

  const CUIT = '20111111112'

  it('un pedido sano pasa', () => {
    expect(() => validar({ cuitRepresentado: CUIT, pedido: { ...monotributoProductos, fecha: hoy() } })).not.toThrow()
  })

  it('un total que no es la suma de los ítems → IMPORTE_DISTINTO', () => {
    expect(() =>
      validar({ cuitRepresentado: CUIT, pedido: { ...monotributoProductos, fecha: hoy(), totalCentavos: 230051 } }),
    ).toThrow(expect.objectContaining({ name: 'ErrorDeDatosFiscales', falla: 'IMPORTE_DISTINTO' }))
  })

  it('una fecha fuera de la ventana → FUERA_DE_FECHA', () => {
    expect(() =>
      validar({ cuitRepresentado: CUIT, pedido: { ...monotributoProductos, fecha: '2020-01-01' } }),
    ).toThrow(expect.objectContaining({ falla: 'FUERA_DE_FECHA' }))
  })

  it('consumidor final sin identificar sobre el umbral → FALTA_IDENTIFICAR', () => {
    expect(() =>
      validar({
        cuitRepresentado: CUIT,
        pedido: {
          ...monotributoProductos,
          fecha: hoy(),
          items: [{ descripcion: 'Notebook', centavos: 1_000_000_000, alicuota: null }],
          totalCentavos: 1_000_000_000,
        },
      }),
    ).toThrow(expect.objectContaining({ falla: 'FALTA_IDENTIFICAR' }))
  })
})

// --- emitir y recuperar, con un cliente de mentira -------------------------

/**
 * Cómo enruta el puerto real los errores y resultados de `issue` y `recover`,
 * sin red: `puertoArca()` usa el cliente cacheado en `globalThis.arandanoArca`,
 * y acá se lo reemplaza por uno que contesta lo que diga cada caso.
 */
describe('emitir y recuperar (puerto real, cliente de mentira)', () => {
  type Opciones = { idempotencyKey?: string; representedTaxId?: string; abortSignal?: AbortSignal }
  const g = globalThis as { arandanoArca?: unknown }
  let pedidos: { metodo: string; clave?: string; opciones: Opciones }[]
  let contesta: () => unknown

  const falla = (e: Error) => () => {
    throw e
  }

  beforeEach(() => {
    for (const v of ENV_ARCA) envAntes[v] = process.env[v]
    process.env.ARCA_TAX_ID = '20111111112'
    process.env.ARCA_ENVIRONMENT = 'test'
    process.env.ARCA_CERTIFICATE_PEM = CERT_DE_MENTIRA
    process.env.ARCA_PRIVATE_KEY_PEM = CLAVE_DE_MENTIRA
    pedidos = []
    g.arandanoArca = {
      issue: async (_input: unknown, opciones: Opciones) => {
        pedidos.push({ metodo: 'issue', opciones })
        return contesta()
      },
      recover: async (clave: string, opciones: Opciones) => {
        pedidos.push({ metodo: 'recover', clave, opciones })
        return contesta()
      },
    }
  })

  afterEach(() => {
    for (const v of ENV_ARCA) {
      if (envAntes[v] === undefined) delete process.env[v]
      else process.env[v] = envAntes[v]
    }
    delete g.arandanoArca
  })

  const CUIT = '20111111112'
  const puerto = () => arca.puertoArca()!
  const autorizado = { kind: 'authorized', recoveredByMatch: false, voucher, authorization: {} }

  it('emitir pasa la clave, el CUIT representado y un tope de tiempo', async () => {
    contesta = () => autorizado
    expect(await puerto().emitir({ cuitRepresentado: CUIT, pedido: monotributoProductos, clave: 'c-1' })).toEqual(
      AUTORIZADO,
    )
    expect(pedidos).toHaveLength(1)
    expect(pedidos[0].opciones).toMatchObject({ idempotencyKey: 'c-1', representedTaxId: CUIT })
    expect(pedidos[0].opciones.abortSignal).toBeInstanceOf(AbortSignal)
  })

  it('recuperar pasa la clave, el CUIT representado y un tope de tiempo', async () => {
    contesta = () => autorizado
    expect(await puerto().recuperar({ cuitRepresentado: CUIT, clave: 'c-1' })).toEqual(AUTORIZADO)
    expect(pedidos[0]).toMatchObject({ metodo: 'recover', clave: 'c-1', opciones: { representedTaxId: CUIT } })
    expect(pedidos[0].opciones.abortSignal).toBeInstanceOf(AbortSignal)
  })

  // Una reserva previa con otro pedido: puede haber un comprobante autorizado
  // detrás, así que NO es "datos mal, nada se emitió".
  it.each(['ARCA_INPUT_IDEMPOTENCY_MISMATCH', 'ARCA_INPUT_RESERVATION_NOT_FOUND'] as const)(
    'emitir: %s es ErrorDeArca OTRA, no un error de datos',
    async (code) => {
      contesta = falla(new ArcaInputError('reserva', { code }))
      await expect(
        puerto().emitir({ cuitRepresentado: CUIT, pedido: monotributoProductos, clave: 'c-1' }),
      ).rejects.toMatchObject({ name: 'ErrorDeArca', falla: 'OTRA' })
    },
  )

  it('emitir: un error de input de verdad es ErrorDeDatosFiscales', async () => {
    contesta = falla(new ArcaInputError('fuera', { code: 'ARCA_INPUT_DATE_OUTSIDE_WINDOW', field: 'date' }))
    await expect(
      puerto().emitir({ cuitRepresentado: CUIT, pedido: monotributoProductos, clave: 'c-1' }),
    ).rejects.toMatchObject({ name: 'ErrorDeDatosFiscales', falla: 'FUERA_DE_FECHA' })
  })

  it('emitir: sin el lock del store es NO_RESPONDE', async () => {
    contesta = falla(new ArcaLockTimeoutError('lock', { reason: 'held' }))
    await expect(
      puerto().emitir({ cuitRepresentado: CUIT, pedido: monotributoProductos, clave: 'c-1' }),
    ).rejects.toMatchObject({ name: 'ErrorDeArca', falla: 'NO_RESPONDE' })
  })

  it('recuperar: una clave que nunca reservó es SIN_RESERVA', async () => {
    contesta = falla(new ArcaInputError('nada', { code: 'ARCA_INPUT_RESERVATION_NOT_FOUND' }))
    expect(await puerto().recuperar({ cuitRepresentado: CUIT, clave: 'c-1' })).toEqual({ tipo: 'SIN_RESERVA' })
  })

  it('recuperar: IDEMPOTENCY_MISMATCH es ErrorDeArca OTRA', async () => {
    contesta = falla(new ArcaInputError('otra', { code: 'ARCA_INPUT_IDEMPOTENCY_MISMATCH' }))
    await expect(puerto().recuperar({ cuitRepresentado: CUIT, clave: 'c-1' })).rejects.toMatchObject({
      name: 'ErrorDeArca',
      falla: 'OTRA',
    })
  })

  it('recuperar: un resultado de exportación es ErrorDeArca OTRA', async () => {
    contesta = () => ({ ...autorizado, service: 'wsfex' })
    await expect(puerto().recuperar({ cuitRepresentado: CUIT, clave: 'c-1' })).rejects.toMatchObject({
      name: 'ErrorDeArca',
      falla: 'OTRA',
    })
  })

  it('recuperar: sin el lock del store es NO_RESPONDE', async () => {
    contesta = falla(new ArcaLockTimeoutError('lock', { reason: 'held' }))
    await expect(puerto().recuperar({ cuitRepresentado: CUIT, clave: 'c-1' })).rejects.toMatchObject({
      falla: 'NO_RESPONDE',
    })
  })
})
