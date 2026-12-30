import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { avisosPorKnock } from './knock'
import { avisos, usarAvisos } from './index'
import { avisosFalso } from '@/test/avisos-falso'

const fetchMock = vi.fn()
const dest = { id: 'u1', email: 'flor@ejemplo.test' }

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(new Response('{"workflow_run_id":"x"}', { status: 200 }))
  vi.stubEnv('KNOCK_API_KEY', 'sk_test')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  usarAvisos(null)
})

describe('avisosPorKnock', () => {
  it('arma el request del trigger', async () => {
    await avisosPorKnock().enviar('confirmar-registro', dest, { enlace: 'https://x.test/a' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.knock.app/v1/workflows/confirmar-registro/trigger')
    expect(init.method).toBe('POST')
    expect(init.headers.Authorization).toBe('Bearer sk_test')
    expect(init.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(init.body)).toEqual({ recipients: [dest], data: { enlace: 'https://x.test/a' } })
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('codifica el workflow en la URL', async () => {
    await avisosPorKnock().enviar('a/b', dest, {})
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.knock.app/v1/workflows/a%2Fb/trigger')
  })

  it('un no-2xx tira, sin el mail ni el body en el mensaje', async () => {
    fetchMock.mockResolvedValue(new Response('{"message":"bad flor@ejemplo.test"}', { status: 422 }))
    const e = await avisosPorKnock().enviar('w', dest, {}).catch((x: Error) => x)
    expect(e).toBeInstanceOf(Error)
    expect((e as Error).message).toContain('422')
    expect((e as Error).message).not.toContain('bad')
    expect((e as Error).message).not.toContain('flor@ejemplo.test')
  })

  it('sin KNOCK_API_KEY tira un error claro y no llama a la red', async () => {
    vi.stubEnv('KNOCK_API_KEY', '')
    await expect(avisosPorKnock().enviar('w', dest, {})).rejects.toThrow(/KNOCK_API_KEY/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('un fallo de red tira sin el mail', async () => {
    fetchMock.mockRejectedValue(new Error('boom flor@ejemplo.test'))
    const e = await avisosPorKnock().enviar('w', dest, {}).catch((x: Error) => x)
    expect((e as Error).message).not.toContain('flor@ejemplo.test')
    expect((e as Error).message).toMatch(/Knock no respondió/)
    expect((e as Error).message).toContain('w')
  })

  it('un timeout deja el nombre del error y el workflow', async () => {
    fetchMock.mockRejectedValue(new DOMException('x', 'TimeoutError'))
    const e = await avisosPorKnock().enviar('confirmar-registro', dest, {}).catch((x: Error) => x)
    expect((e as Error).message).toContain('TimeoutError')
    expect((e as Error).message).toContain('confirmar-registro')
  })

  it('recorta la clave: un salto de línea en el .env no rompe el header', async () => {
    vi.stubEnv('KNOCK_API_KEY', '  sk_test\n')
    await avisosPorKnock().enviar('w', dest, {})
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer sk_test')
  })
})

describe('avisos()', () => {
  it('devuelve el sustituto mientras esté puesto, y el real después', async () => {
    const falso = avisosFalso()
    usarAvisos(falso)
    const datos = { direccion: 'flor.arandano.test', link: 'https://flor.arandano.test/login' }
    await avisos().enviar('registro-ya-tenes-negocio', dest, datos)
    expect(falso.enviados).toEqual([{ workflow: 'registro-ya-tenes-negocio', destinatario: dest, datos }])
    expect(fetchMock).not.toHaveBeenCalled()
    usarAvisos(null)
    await avisos().enviar('w', dest, {})
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('avisosFalso ata los datos a VARIABLES_DE_WORKFLOW', () => {
  // Las plantillas de Knock viven en el dashboard: lo único que las ata al
  // código es esa lista, y el doble la hace cumplir en cada test que manda.
  it('rechaza un workflow sin variables documentadas y unas claves que no son las de la lista', async () => {
    const falso = avisosFalso()
    await expect(falso.enviar('otro', dest, {})).rejects.toThrow(/sin variables documentadas/)
    await expect(
      falso.enviar('confirmar-registro', dest, { negocio: 'x', direccion: 'y', enlace: 'z' }),
    ).rejects.toThrow(/la plantilla espera/)
    await expect(falso.enviar('registro-ya-tenes-negocio', dest, { direccion: 'y' })).rejects.toThrow(/la plantilla espera/)
    expect(falso.enviados).toHaveLength(0)
  })
})
