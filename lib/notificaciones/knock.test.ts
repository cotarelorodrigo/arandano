import { describe, expect, it } from 'vitest'
import { dispararWorkflow, type Disparo } from './knock'

const disparo: Disparo = {
  workflow: 'resumen-diario',
  destinatarios: [{ id: 'u1', email: 'dueño@local.com', name: 'Flor' }],
  tenant: 'flor',
  data: { total: 1500, dia: 'sábado' },
  idempotencia: 'resumen-flor-2026-12-18',
}

function fetchFalso(status = 200) {
  const llamadas: { url: string; init: RequestInit }[] = []
  const fn = (async (url: string, init: RequestInit) => {
    llamadas.push({ url, init })
    return new Response(JSON.stringify({ workflow_run_id: 'r1', echo: disparo.data }), { status })
  }) as unknown as typeof fetch
  return { fn, llamadas }
}

describe('dispararWorkflow', () => {
  it('manda POST a https://api.knock.app/v1/workflows/resumen-diario/trigger con Bearer, Idempotency-Key y body { recipients, tenant, data }', async () => {
    const { fn, llamadas } = fetchFalso()
    await dispararWorkflow(disparo, { apiKey: 'sk_test', fetch: fn })
    expect(llamadas).toHaveLength(1)
    const { url, init } = llamadas[0]
    expect(url).toBe('https://api.knock.app/v1/workflows/resumen-diario/trigger')
    expect(init.method).toBe('POST')
    const headers = init.headers as Record<string, string>
    expect(headers['Authorization']).toBe('Bearer sk_test')
    expect(headers['Idempotency-Key']).toBe('resumen-flor-2026-12-18')
    expect(JSON.parse(init.body as string)).toEqual({
      recipients: [{ id: 'u1', email: 'dueño@local.com', name: 'Flor' }],
      tenant: 'flor',
      data: { total: 1500, dia: 'sábado' },
    })
  })

  it('una respuesta 500 tira un error que nombra el status', async () => {
    const { fn } = fetchFalso(500)
    await expect(dispararWorkflow(disparo, { apiKey: 'k', fetch: fn })).rejects.toThrow(/500/)
  })

  it('un fetch que no contesta tira por timeout', async () => {
    const colgado = ((_u: string, init: RequestInit) =>
      new Promise((_res, rej) => {
        init.signal?.addEventListener('abort', () => rej(init.signal?.reason))
      })) as unknown as typeof fetch
    await expect(
      dispararWorkflow(disparo, { apiKey: 'k', fetch: colgado, timeoutMs: 20 }),
    ).rejects.toThrow()
  })

  it('el mensaje de error no incluye mails de los destinatarios', async () => {
    const { fn } = fetchFalso(500)
    const error = await dispararWorkflow(disparo, { apiKey: 'k', fetch: fn }).catch((e) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).not.toContain('@')
  })
})
