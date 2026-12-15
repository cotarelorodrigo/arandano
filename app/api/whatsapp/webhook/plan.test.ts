import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createHmac } from 'node:crypto'

/**
 * Funciones por plan (Task 5), el circuito entero del webhook con
 * `lib/bot/procesar.ts` de verdad: sin `bot` en el plan, el mensaje entrante
 * queda guardado y no se llama al agente ni a Kapso.
 *
 * Aparte de route.test.ts porque aquél reemplaza `procesarMensaje` por un
 * espía —mira QUÉ se agenda—, y esto tiene que mirar que el modelo y el envío
 * no corran. Lo mockeado es la frontera: la base (el bot del local y el
 * registro del entrante), el modelo y Kapso. `after` se ejecuta en el acto:
 * si algo se agendara, correría acá adentro.
 */

const SECRETO = 'secreto-del-local'
const PHONE_ID = '123456789012345'

const registrarEntrante = vi.fn()
const responder = vi.fn()
const enviarTexto = vi.fn()
const tiene = vi.fn<(f: string) => boolean>()
const pendientes: Promise<unknown>[] = []

vi.mock('@/lib/tenant/desde-request', () => ({
  tenantDelRequest: async () => ({
    tipo: 'tenant',
    subdominio: 'flor',
    tenant: {
      id: 'tenant-1',
      nombre: 'Celulares Flor',
      estado: 'ACTIVO',
      // Un local que paga, en Básico: no es exento.
      accesoHasta: new Date('2099-01-01T00:00:00Z'),
      planId: 'plan-basico',
      acceso: 'normal',
    },
  }),
}))
vi.mock('@/lib/tenant/prisma', () => ({
  prismaParaTenant: () => ({
    botDeWhatsapp: {
      findUnique: async () => ({
        phoneNumberId: PHONE_ID,
        numeroVisible: '+5491166660000',
        webhookSecreto: SECRETO,
        modo: 'TODOS',
        aQueSeDedica: 'una waflería',
        instrucciones: '',
        topeMensual: 1000,
      }),
    },
    numeroDePruebaBot: { findMany: async () => [] },
  }),
}))
vi.mock('@/lib/planes/del-request', () => ({
  funcionesDelRequest: async () => ({ tiene }),
}))
vi.mock('@/lib/bot/conversaciones', () => ({
  registrarEntrante: (...a: unknown[]) => registrarEntrante(...a),
  historialDe: async () => [],
  registrarSaliente: async () => undefined,
}))
vi.mock('@/lib/bot/limites', async (original) => ({
  ...(await original<typeof import('@/lib/bot/limites')>()),
  respuestasDelMes: async () => 0,
  respuestasDeLaUltimaHora: async () => 0,
}))
vi.mock('@/lib/bot/agente', () => ({
  modeloConfigurado: () => true,
  responder: (...a: unknown[]) => responder(...a),
}))
vi.mock('@/lib/bot/kapso', () => ({
  enviarTexto: (...a: unknown[]) => enviarTexto(...a),
}))
vi.mock('next/server', () => ({
  after: (fn: () => Promise<unknown>) => {
    pendientes.push(fn())
  },
}))

const { POST } = await import('./route')

const CUERPO = JSON.stringify({
  phone_number_id: PHONE_ID,
  message: {
    id: 'wamid.ABC',
    type: 'text',
    text: { body: '¿tenés fundas?' },
    kapso: { direction: 'inbound', content: '¿tenés fundas?' },
  },
  conversation: { id: 'conv_1', phone_number: '+5491155550000', kapso: { contact_name: 'Ana' } },
})

function pedido() {
  return new Request('https://flor.arandano.app/api/whatsapp/webhook', {
    method: 'POST',
    body: CUERPO,
    headers: { 'x-webhook-signature': createHmac('sha256', SECRETO).update(CUERPO, 'utf8').digest('hex') },
  })
}

async function recibir() {
  const r = await POST(pedido())
  await Promise.all(pendientes.splice(0))
  return r
}

beforeEach(() => {
  vi.clearAllMocks()
  delete process.env.BOT_HABILITADO_EN
  registrarEntrante.mockResolvedValue({ conversacionId: 'conv-fila-1', esNuevo: true })
  responder.mockResolvedValue({
    texto: 'Sí, tenemos.',
    articulos: [{ nombre: 'Funda', precio: '$\u00a015.000,00', disponibilidad: 'hay' }],
    busquedas: 1,
    respaldo: null,
    agotoLosPasos: false,
  })
  enviarTexto.mockResolvedValue('wamid.SALIENTE')
})

describe('el webhook según el plan', () => {
  it('sin bot, el mensaje entrante queda guardado y no se llama al agente ni a Kapso', async () => {
    tiene.mockImplementation((f) => f !== 'bot')
    const r = await recibir()
    expect(r.status).toBe(200)
    expect(registrarEntrante).toHaveBeenCalledTimes(1)
    expect(registrarEntrante.mock.calls[0][1]).toMatchObject({
      wamid: 'wamid.ABC',
      texto: '¿tenés fundas?',
      motivo: 'BOT_APAGADO',
    })
    expect(responder, 'se llamó al modelo sin bot en el plan').not.toHaveBeenCalled()
    expect(enviarTexto, 'se mandó una respuesta sin bot en el plan').not.toHaveBeenCalled()
  })

  // La otra dirección: sin este caso, un webhook que no contestara nunca
  // pasaría el de arriba en verde.
  it('con bot, contesta: el agente responde y Kapso lo manda', async () => {
    tiene.mockReturnValue(true)
    await recibir()
    expect(registrarEntrante.mock.calls[0][1]).toMatchObject({ motivo: null })
    expect(responder).toHaveBeenCalledTimes(1)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: 'Sí, tenemos.' }))
  })
})
