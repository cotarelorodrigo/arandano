import { describe, expect, it, vi } from 'vitest'

/**
 * La falla de producción del 2026-12-16, reproducida sin red: en Waffles Pro,
 * "Queria pedir waffles proteicos" agotó el plazo de la corrida (`The operation
 * was aborted due to timeout`) y el cliente no recibió NADA. Mismo agujero que
 * el de los pasos (agente-bucle.test.ts), por otro camino: cualquier corte
 * tiene que terminar en un traspaso, no en silencio.
 *
 * El modelo falso nunca contesta, que es el peor caso de un gratuito colgado.
 */

vi.mock('@/lib/bot/catalogo', () => ({ buscarParaElBot: vi.fn(async () => []) }))

vi.mock('@langchain/openai', async () => {
  const { FakeToolCallingModel } = await import('langchain')
  class ChatOpenAI extends FakeToolCallingModel {
    constructor() {
      super({})
    }
    // La base arma una instancia NUEVA de sí misma en `bindTools`, y con eso se
    // perdería el `_generate` de abajo: el agente siempre bindea la herramienta.
    override bindTools() {
      return this as never
    }
    // Una llamada que no vuelve nunca, salvo que la aborten.
    override async _generate(_mensajes: unknown, opciones?: { signal?: AbortSignal }) {
      return new Promise<never>((_, rechazar) => {
        opciones?.signal?.addEventListener('abort', () => rechazar(opciones.signal!.reason))
      })
    }
  }
  return { ChatOpenAI }
})

import { responder, TRASPASO_SIN_RESOLVER } from '@/lib/bot/agente'

const entrada = {
  tenantId: 't1',
  nombreLocal: 'Waffles Pro',
  aQueSeDedica: 'una waflería',
  instrucciones: '',
  historial: [],
  mensaje: 'Queria pedir waffles proteicos',
}

describe('un modelo que no contesta a tiempo', () => {
  it('no deja al cliente sin respuesta: contesta el traspaso y dice por qué', async () => {
    const r = await responder(entrada, { plazoMs: 200 })
    expect(r.texto).toBe(TRASPASO_SIN_RESOLVER)
    expect(r.sinResolver).toBe('TIEMPO')
  })
})
