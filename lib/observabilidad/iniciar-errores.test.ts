import { afterEach, describe, expect, it, vi } from 'vitest'
import { gunzipSync } from 'node:zlib'
import { capturarError, registrarCaptura } from './captura'
import { iniciarSeguimientoDeErrores, MAX_POR_MINUTO } from './iniciar-errores'
import { log } from './log'

type Evento = { event: string; distinct_id?: string; properties: Record<string, unknown> }

function arrancar() {
  const eventos: Evento[] = []
  const fetch = vi.fn(async (_url: string, opciones: { body?: unknown }) => {
    let cuerpo = opciones.body
    if (cuerpo instanceof Blob) cuerpo = Buffer.from(await cuerpo.arrayBuffer())
    if (typeof cuerpo !== 'string') {
      const b = Buffer.from(cuerpo as Uint8Array)
      cuerpo = (b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b).toString()
    }
    eventos.push(...(JSON.parse(cuerpo as string).batch ?? []))
    return { status: 200, text: async () => '{}', json: async () => ({}), headers: new Headers() }
  })
  const cliente = iniciarSeguimientoDeErrores(
    { POSTHOG_PROJECT_KEY: 'phc_prueba', GIT_SHA: 'abc1234' },
    { fetch: fetch as never },
  )!
  return { cliente, eventos }
}

afterEach(() => {
  registrarCaptura(null)
  vi.restoreAllMocks()
})

describe('iniciarSeguimientoDeErrores', () => {
  it('sin la clave no arranca, y capturar no hace nada', () => {
    expect(iniciarSeguimientoDeErrores({})).toBeNull()
    expect(() => capturarError(new Error('x'))).not.toThrow()
  })

  it('un log.error con su error llega con el local y la versión, sin datos de clientes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { cliente, eventos } = arrancar()
    log.error('[bot] falló', { tenant_id: 't1', otra_cosa: 'Ana' }, new TypeError('ana@gmail.com no va'))
    await cliente.shutdown()

    expect(eventos).toHaveLength(1)
    const [evento] = eventos
    expect(evento.event).toBe('$exception')
    expect(evento.distinct_id ?? evento.properties.distinct_id).toBe('t1')
    expect(evento.properties).toMatchObject({ tenant_id: 't1', version: 'abc1234', origen: 'servidor' })
    const texto = JSON.stringify(evento.properties)
    expect(texto).toContain('TypeError')
    expect(texto).toContain('[email] no va')
    expect(JSON.stringify(evento.properties.$exception_list)).toContain('frames')
    expect(texto).not.toContain('Ana')
  })

  it('un warn o un error sin excepción no abre un issue', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { cliente, eventos } = arrancar()
    log.warn('algo', {}, new Error('previsto'))
    log.error('sin error')
    await cliente.shutdown()
    expect(eventos).toEqual([])
  })

  it('con todo roto no pasa del tope por minuto', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    const { cliente, eventos } = arrancar()
    for (let i = 0; i < MAX_POR_MINUTO + 40; i++) capturarError(new Error(`e${i}`))
    await cliente.shutdown()
    expect(eventos).toHaveLength(MAX_POR_MINUTO)
  })
})
