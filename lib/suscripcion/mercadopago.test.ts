import { describe, it, expect } from 'vitest'
import { puertoMercadoPago } from './mercadopago'
import { ErrorDeMercadoPago } from './puerto'

// El host real vive sólo en mercadopago.ts (test/limite-de-mercadopago.test.ts):
// acá se lo reconstruye para no nombrarlo.
const HOST = 'api.mercadopago' + '.com'

type Pedido = { url: string; init: RequestInit }

function falso(respuesta: { status?: number; cuerpo?: unknown } = {}) {
  const pedidos: Pedido[] = []
  const f = (async (url: string, init: RequestInit) => {
    pedidos.push({ url: url.replace(`https://${HOST}/`, 'https://MP/'), init })
    return new Response(JSON.stringify(respuesta.cuerpo ?? {}), { status: respuesta.status ?? 200 })
  }) as unknown as typeof fetch
  return { f, pedidos }
}

const base = {
  motivo: 'Arándano Profesional',
  monto: 79900,
  payerEmail: 'dueno@flor.com',
  externalReference: 'tenant-1',
  backUrl: 'https://flor.arandano.app/suscripcion',
}
const rta = { id: 'pre1', status: 'pending', auto_recurring: { transaction_amount: 79900 } }

describe('crearSuscripcion', () => {
  it('sin inicio: pending, ARS, y sin start_date', async () => {
    const { f, pedidos } = falso({ cuerpo: rta })
    await puertoMercadoPago('tok', f).crearSuscripcion({ ...base, inicio: null })
    expect(pedidos[0].url).toBe('https://MP/preapproval')
    expect(pedidos[0].init.method).toBe('POST')
    const h = pedidos[0].init.headers as Record<string, string>
    expect(h.Authorization).toBe('Bearer tok')
    expect(h['X-Idempotency-Key']).toBeTruthy()
    const b = JSON.parse(pedidos[0].init.body as string)
    expect(b.status).toBe('pending')
    expect(b.external_reference).toBe('tenant-1')
    expect(b.payer_email).toBe('dueno@flor.com')
    expect(b.back_url).toBe(base.backUrl)
    expect(b.auto_recurring.transaction_amount).toBe(79900)
    expect(b.auto_recurring.currency_id).toBe('ARS')
    expect(b.auto_recurring).not.toHaveProperty('start_date')
    expect(b.auto_recurring).not.toHaveProperty('end_date')
  })

  it('con inicio: start_date y end_date a 10 años', async () => {
    const { f, pedidos } = falso({ cuerpo: rta })
    await puertoMercadoPago('tok', f).crearSuscripcion({
      ...base,
      inicio: new Date('2027-01-05T00:00:00Z'),
    })
    const b = JSON.parse(pedidos[0].init.body as string)
    expect(b.auto_recurring.start_date).toBe('2027-01-05T00:00:00.000Z')
    expect(b.auto_recurring.end_date).toBe('2037-01-05T00:00:00.000Z')
  })
})

describe('lecturas', () => {
  it('leerSuscripcion normaliza cancelled a canceled y mapea nulos', async () => {
    const { f, pedidos } = falso({
      cuerpo: { id: 'p', status: 'cancelled', auto_recurring: { transaction_amount: 100 } },
    })
    const s = await puertoMercadoPago('tok', f).leerSuscripcion('p')
    expect(pedidos[0].url).toBe('https://MP/preapproval/p')
    expect(s).toEqual({
      id: 'p',
      estado: 'canceled',
      monto: 100,
      externalReference: null,
      proximoDebito: null,
      initPoint: null,
    })
  })

  it('leerSuscripcion mapea los opcionales presentes', async () => {
    const { f } = falso({
      cuerpo: {
        id: 'p',
        status: 'authorized',
        auto_recurring: { transaction_amount: 100 },
        external_reference: 'x',
        next_payment_date: '2027-01-05T00:00:00.000Z',
        init_point: 'https://mp/init',
      },
    })
    const s = await puertoMercadoPago('tok', f).leerSuscripcion('p')
    expect(s.proximoDebito).toEqual(new Date('2027-01-05T00:00:00.000Z'))
    expect(s.initPoint).toBe('https://mp/init')
    expect(s.externalReference).toBe('x')
  })

  it('leerCobro mapea preapproval_id, debit_date y payment.status', async () => {
    const { f, pedidos } = falso({
      cuerpo: {
        id: 77,
        preapproval_id: 'p',
        transaction_amount: 79900,
        debit_date: '2027-01-05T10:00:00.000Z',
        payment: { id: 999, status: 'approved', status_detail: 'accredited' },
      },
    })
    const c = await puertoMercadoPago('tok', f).leerCobro('77')
    expect(pedidos[0].url).toBe('https://MP/authorized_payments/77')
    expect(c).toEqual({
      id: '77',
      preapprovalId: 'p',
      monto: 79900,
      fechaDebito: new Date('2027-01-05T10:00:00.000Z'),
      pagoId: '999',
      pagoEstado: 'approved',
    })
  })

  it('leerCobro sin payment deja pago nulo', async () => {
    const { f } = falso({
      cuerpo: { id: 1, preapproval_id: 'p', transaction_amount: 1, debit_date: '2027-01-05T10:00:00.000Z' },
    })
    const c = await puertoMercadoPago('tok', f).leerCobro('1')
    expect(c.pagoId).toBeNull()
    expect(c.pagoEstado).toBeNull()
  })
})

describe('buscarCobros', () => {
  const pago = (id: number) => ({
    id,
    preapproval_id: 'pre1',
    transaction_amount: 24900,
    debit_date: '2026-12-03T17:56:26.000Z',
    payment: { id: id * 10, status: 'approved' },
  })

  /** Una respuesta por pedido, en orden: la búsqueda pagina. */
  function paginas(...cuerpos: unknown[]) {
    const pedidos: string[] = []
    const f = (async (url: string) => {
      pedidos.push(url.replace(`https://${HOST}/`, 'https://MP/'))
      return new Response(JSON.stringify(cuerpos[pedidos.length - 1] ?? {}), { status: 200 })
    }) as unknown as typeof fetch
    return { f, pedidos }
  }

  it('busca por preapproval_id y mapea cada resultado igual que leerCobro', async () => {
    const { f, pedidos } = paginas({ paging: { offset: 0, limit: 12, total: 1 }, results: [pago(7)] })
    const cobros = await puertoMercadoPago('tok', f).buscarCobros('pre 1')
    // limit=12 es el máximo que Mercado Pago acepta: con 20 o 50 responde 400.
    expect(pedidos).toEqual(['https://MP/authorized_payments/search?preapproval_id=pre%201&offset=0&limit=12'])
    expect(cobros).toEqual([
      {
        id: '7',
        preapprovalId: 'pre1',
        monto: 24900,
        fechaDebito: new Date('2026-12-03T17:56:26.000Z'),
        pagoId: '70',
        pagoEstado: 'approved',
      },
    ])
  })

  it('pagina hasta el total', async () => {
    const primera = Array.from({ length: 12 }, (_, i) => pago(i + 1))
    const { f, pedidos } = paginas(
      { paging: { offset: 0, limit: 12, total: 13 }, results: primera },
      { paging: { offset: 12, limit: 12, total: 13 }, results: [pago(13)] },
    )
    const cobros = await puertoMercadoPago('tok', f).buscarCobros('pre1')
    expect(cobros).toHaveLength(13)
    expect(pedidos[1]).toBe('https://MP/authorized_payments/search?preapproval_id=pre1&offset=12&limit=12')
  })

  it('una página vacía corta aunque el total diga otra cosa', async () => {
    const { f, pedidos } = paginas({ paging: { offset: 0, limit: 12, total: 99 }, results: [] })
    expect(await puertoMercadoPago('tok', f).buscarCobros('pre1')).toEqual([])
    expect(pedidos).toHaveLength(1)
  })
})

describe('escrituras', () => {
  it('cambiarMonto hace PUT con auto_recurring', async () => {
    const { f, pedidos } = falso()
    await puertoMercadoPago('tok', f).cambiarMonto('p', 44900)
    expect(pedidos[0].init.method).toBe('PUT')
    expect(pedidos[0].url).toBe('https://MP/preapproval/p')
    expect(JSON.parse(pedidos[0].init.body as string)).toEqual({
      auto_recurring: { transaction_amount: 44900, currency_id: 'ARS' },
    })
  })

  it('cancelar hace PUT con status canceled', async () => {
    const { f, pedidos } = falso()
    await puertoMercadoPago('tok', f).cancelar('p')
    expect(pedidos[0].init.method).toBe('PUT')
    expect(JSON.parse(pedidos[0].init.body as string)).toEqual({ status: 'canceled' })
  })
})

describe('errores', () => {
  it('un 500 rechaza con ErrorDeMercadoPago y status', async () => {
    const { f } = falso({ status: 500 })
    const e = await puertoMercadoPago('tok', f).leerSuscripcion('p').catch((x) => x)
    expect(e).toBeInstanceOf(ErrorDeMercadoPago)
    expect(e.status).toBe(500)
  })

  it('un fetch que tira rechaza con status null', async () => {
    const f = (async () => {
      throw new Error('ECONNRESET')
    }) as unknown as typeof fetch
    const e = await puertoMercadoPago('tok', f).cancelar('p').catch((x) => x)
    expect(e).toBeInstanceOf(ErrorDeMercadoPago)
    expect(e.status).toBeNull()
  })
})
