import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * La falla de producción del 2026-12-15, reproducida sin red: en Waffles Pro
 * (3 artículos, ninguno "waffle") el cliente escribió "Queria hacer un pedido
 * de wsffles proteicos". Cada búsqueda volvía vacía, el prompt le pide al
 * modelo reintentar con otras palabras, y el agente agotó sus pasos
 * (`Recursion limit of 6 reached`) antes de contestar: el cliente no recibió
 * NADA, ni un "no lo encontré".
 *
 * El modelo falso busca en cada turno, que es el peor caso de ese bucle.
 */

const { buscarParaElBot } = vi.hoisted(() => ({ buscarParaElBot: vi.fn(async () => []) }))
vi.mock('@/lib/bot/catalogo', () => ({ buscarParaElBot }))

// Un modelo que pide la herramienta en todos sus turnos y nunca contesta.
vi.mock('@langchain/openai', async () => {
  const { FakeToolCallingModel } = await import('langchain')
  const busca = (i: number) => [{ name: 'buscar_articulos', args: { texto: `waffles ${i}` }, id: `llamada-${i}` }]
  class ChatOpenAI extends FakeToolCallingModel {
    constructor() {
      super({ toolCalls: Array.from({ length: 50 }, (_, i) => busca(i)) })
    }
  }
  return { ChatOpenAI }
})

import { BUSQUEDAS_MAXIMAS, responder, TRASPASO_SIN_RESOLVER } from '@/lib/bot/agente'

const entrada = {
  tenantId: 't1',
  nombreLocal: 'Waffles Pro',
  aQueSeDedica: 'una waflería',
  instrucciones: '',
  historial: [],
  mensaje: 'Queria hacer un pedido de wsffles proteicos',
}

beforeEach(() => {
  buscarParaElBot.mockClear()
})

describe('un modelo que no deja de buscar', () => {
  it('no deja al cliente sin respuesta: contesta el traspaso', async () => {
    const r = await responder(entrada)
    expect(r.texto).toBe(TRASPASO_SIN_RESOLVER)
    expect(r.sinResolver).toBe('PASOS')
  })

  it('la herramienta deja de consultar la base pasado el tope de búsquedas', async () => {
    await responder(entrada)
    expect(buscarParaElBot).toHaveBeenCalledTimes(BUSQUEDAS_MAXIMAS)
  })

  it('el tope deja reintentar: un modelo que obedece el prompt tiene margen', () => {
    expect(BUSQUEDAS_MAXIMAS).toBe(3)
  })
})
