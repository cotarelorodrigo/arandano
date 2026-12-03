import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createHmac } from 'node:crypto'
import { ErrorDeMercadoPago } from '@/lib/suscripcion/puerto'

const SECRETO = 'secreto-del-webhook'
const DATA_ID = 'pre-123'
const REQUEST_ID = 'req-abc'

const tenantDelRequest = vi.fn()
const leerSuscripcion = vi.fn()
const leerCobro = vi.fn()

vi.mock('@/lib/tenant/desde-request', () => ({ tenantDelRequest: () => tenantDelRequest() }))
// El puerto real habla por HTTP con Mercado Pago: acá va un doble. El
// procesamiento (lib/suscripcion/notificacion.ts) es el real; los casos de
// este archivo no llegan a la base.
vi.mock('@/lib/suscripcion/mercadopago', () => ({
  puertoMercadoPago: () => ({
    crearSuscripcion: vi.fn(),
    leerSuscripcion: (id: string) => leerSuscripcion(id),
    leerCobro: (id: string) => leerCobro(id),
    buscarCobros: vi.fn(async () => []),
    cambiarMonto: vi.fn(),
    cancelar: vi.fn(),
  }),
}))

const { POST } = await import('./route')

function firma(dataId: string, secreto = SECRETO, ts = Math.floor(Date.now() / 1000)) {
  const v1 = createHmac('sha256', secreto)
    .update(`id:${dataId};request-id:${REQUEST_ID};ts:${ts};`, 'utf8')
    .digest('hex')
  return `ts=${ts},v1=${v1}`
}

function pedido(e: { tipo?: string; dataId?: string; xSignature?: string | null; enElCuerpo?: boolean } = {}) {
  const tipo = e.tipo ?? 'subscription_preapproval'
  const dataId = e.dataId ?? DATA_ID
  const cabeceras = new Headers({ 'x-request-id': REQUEST_ID, 'content-type': 'application/json' })
  const xSignature = e.xSignature === undefined ? firma(dataId) : e.xSignature
  if (xSignature !== null) cabeceras.set('x-signature', xSignature)
  const query = e.enElCuerpo ? '' : `?data.id=${encodeURIComponent(dataId)}&type=${encodeURIComponent(tipo)}`
  return new Request(`https://arandano.app/api/mercadopago${query}`, {
    method: 'POST',
    headers: cabeceras,
    body: JSON.stringify({ type: tipo, action: 'updated', data: { id: dataId } }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.MP_ACCESS_TOKEN = 'APP_USR-token'
  process.env.MP_WEBHOOK_SECRET = SECRETO
  tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
})

afterEach(() => {
  delete process.env.MP_ACCESS_TOKEN
  delete process.env.MP_WEBHOOK_SECRET
})

describe('el webhook de Mercado Pago', () => {
  it('un tipo que no interesa, con firma válida: 200 sin pedirle nada a Mercado Pago', async () => {
    const r = await POST(pedido({ tipo: 'payment' }))
    expect(r.status).toBe(200)
    expect(leerSuscripcion).not.toHaveBeenCalled()
    expect(leerCobro).not.toHaveBeenCalled()
  })

  it('toma data.id del cuerpo si no viene en el query string', async () => {
    leerSuscripcion.mockRejectedValue(new ErrorDeMercadoPago(503, 'caído'))
    const r = await POST(pedido({ enElCuerpo: true }))
    expect(leerSuscripcion).toHaveBeenCalledWith(DATA_ID)
    expect(r.status).toBe(500)
  })

  it('si Mercado Pago falla: 500, para que reintente', async () => {
    leerSuscripcion.mockRejectedValue(new ErrorDeMercadoPago(null, 'sin red'))
    const r = await POST(pedido())
    expect(leerSuscripcion).toHaveBeenCalledWith(DATA_ID)
    expect(r.status).toBe(500)
  })

  /** Todo rechazo es el mismo 404 genérico, y ninguno le pide nada a Mercado Pago. */
  it.each([
    ['la firma es de otro secreto', () => pedido({ xSignature: firma(DATA_ID, 'otro') })],
    ['no viene firma', () => pedido({ xSignature: null })],
    ['la firma es de otro data.id', () => pedido({ xSignature: firma('pre-999') })],
  ])('404 cuando %s', async (_caso, armar) => {
    const r = await POST(armar())
    expect(r.status).toBe(404)
    expect(leerSuscripcion).not.toHaveBeenCalled()
    expect(leerCobro).not.toHaveBeenCalled()
  })

  it('404 en un subdominio: el webhook vive sólo en el ápex', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      subdominio: 'flor',
      tenant: { id: 't1', nombre: 'Flor', estado: 'ACTIVO', accesoHasta: null, planId: null, acceso: 'normal' },
    })
    expect((await POST(pedido())).status).toBe(404)
    expect(leerSuscripcion).not.toHaveBeenCalled()
  })

  it('404 sin MP_WEBHOOK_SECRET', async () => {
    delete process.env.MP_WEBHOOK_SECRET
    expect((await POST(pedido())).status).toBe(404)
    expect(leerSuscripcion).not.toHaveBeenCalled()
  })

  it('404 si no viene data.id ni en el query ni en el cuerpo', async () => {
    const r = await POST(
      new Request('https://arandano.app/api/mercadopago', {
        method: 'POST',
        headers: { 'x-signature': firma(''), 'x-request-id': REQUEST_ID },
        body: '{}',
      }),
    )
    expect(r.status).toBe(404)
  })
})
