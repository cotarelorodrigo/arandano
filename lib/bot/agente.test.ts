import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  crearModelo,
  crearRespaldo,
  MODELO,
  MODELO_DE_RESPALDO,
  modeloConfigurado,
  ruteoOpenRouter,
  URL_OPENROUTER,
  TIEMPO_DEL_GRATUITO_MS,
  TIMEOUT_MS,
} from '@/lib/bot/agente'

/**
 * El cuerpo que llega a OpenRouter, sin red: `invocationParams` es lo que
 * `ChatOpenAI` manda en cada pedido. Cada regla de ruteo se afirma por
 * separado porque cada una protege de algo distinto (ver `ruteoOpenRouter`):
 * perder una no rompe nada visible, sólo deja de proteger.
 */
describe('crearModelo', () => {
  const cuerpo = () => crearModelo().invocationParams({}) as Record<string, unknown>

  it('pide el modelo fijado, no otro', () => {
    expect(cuerpo().model).toBe(MODELO)
    expect(MODELO).toBe('nvidia/nemotron-3-ultra-550b-a55b:free')
  })

  it('le habla a OpenRouter y no a OpenAI', () => {
    expect(crearModelo().clientConfig.baseURL).toBe(URL_OPENROUTER)
  })

  it('el ruteo que manda es el del modelo fijado', () => {
    expect(cuerpo().provider).toEqual(ruteoOpenRouter(MODELO).provider)
  })

  it('a un modelo pago le excluye los proveedores que guardan o entrenan con los mensajes', () => {
    expect(ruteoOpenRouter('deepseek/deepseek-v4.1-flash').provider.data_collection).toBe('deny')
  })

  it('a un modelo gratuito se lo permite: si no, ningún proveedor lo sirve', () => {
    expect(ruteoOpenRouter('google/gemma-4-31b-it:free').provider.data_collection).toBe('allow')
  })

  it('"free" en el medio del nombre no es un modelo gratuito', () => {
    expect(ruteoOpenRouter('acme/freedom-7b').provider.data_collection).toBe('deny')
  })

  it('excluye a los proveedores que no soportan herramientas', () => {
    expect(cuerpo().provider).toMatchObject({ require_parameters: true })
  })

  it('apaga el razonamiento para que no se coma el tope de salida', () => {
    expect(cuerpo().reasoning).toEqual({ enabled: false })
    expect(cuerpo().max_tokens).toBe(400)
  })

  it('temperatura cero', () => {
    expect(cuerpo().temperature).toBe(0)
  })
})

describe('modeloConfigurado', () => {
  const antes = { ...process.env }
  afterEach(() => {
    process.env = { ...antes }
  })

  it('sí con OPENROUTER_API_KEY', () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-test'
    expect(modeloConfigurado()).toBe(true)
  })

  it('no con sólo la clave de Anthropic, que ya no se usa', () => {
    delete process.env.OPENROUTER_API_KEY
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
    expect(modeloConfigurado()).toBe(false)
  })
})

describe('el modelo de respaldo', () => {
  it('es pago: con un respaldo gratuito, se agotaría el mismo cupo', () => {
    expect(MODELO_DE_RESPALDO.endsWith(':free')).toBe(false)
    expect(MODELO_DE_RESPALDO).toBe('deepseek/deepseek-v4.1-flash')
  })

  it('va con su propio ruteo: no hereda el "allow" del gratuito', () => {
    const cuerpo = crearModelo(MODELO_DE_RESPALDO).invocationParams({}) as Record<string, unknown>
    expect(cuerpo.model).toBe(MODELO_DE_RESPALDO)
    expect(cuerpo.provider).toMatchObject({ data_collection: 'deny', require_parameters: true })
  })

  /** Con el cupo agotado, los 6 reintentos por defecto de LangChain gastan el
   *  tope por minuto y se comen el timeout de la corrida antes de rendirse:
   *  el gratuito tiene que fallar al toque para que conteste el pago. */
  it('el gratuito no reintenta; el pago sí, un par de veces', () => {
    // `maxRetries` es protegido en AsyncCaller: se lee igual, es lo que se afirma.
    const reintentos = (m: unknown) => (m as { caller: { maxRetries: number } }).caller.maxRetries
    expect(reintentos(crearModelo(MODELO))).toBe(0)
    expect(reintentos(crearModelo(MODELO_DE_RESPALDO))).toBe(2)
  })
})

describe('tope de tiempo por llamada', () => {
  /** El 2026-12-16 el gratuito estaba degradado (503 y respuestas lentas) y una
   *  corrida de Waffles Pro agotó los 30 s sin contestar: un gratuito LENTO no
   *  falla, así que el respaldo nunca entraba. Con tope, la llamada lenta se
   *  corta, eso es un error, y contesta el pago. */
  it('el gratuito se corta a los 20 s; el pago no tiene tope propio', () => {
    const tope = (m: unknown) => (m as { timeout?: number }).timeout
    expect(TIEMPO_DEL_GRATUITO_MS).toBe(20_000)
    expect(tope(crearModelo(MODELO))).toBe(TIEMPO_DEL_GRATUITO_MS)
    expect(tope(crearModelo(MODELO_DE_RESPALDO))).toBeUndefined()
  })

  /** El pago, después de un gratuito cortado, hace hasta tres búsquedas y la
   *  respuesta: unas cuatro llamadas de ~3-5 s. Si alguien sube el tope del
   *  gratuito sin subir el plazo, el pago se queda sin tiempo y el cliente
   *  recibe el traspaso con una respuesta que estaba por llegar. */
  it('el plazo de la corrida deja al pago 40 s después de un gratuito cortado', () => {
    expect(TIMEOUT_MS).toBe(60_000)
    expect(TIMEOUT_MS - TIEMPO_DEL_GRATUITO_MS).toBeGreaterThanOrEqual(40_000)
  })
})

describe('crearRespaldo', () => {
  const PRIMARIO = { nombre: 'gratis' }
  const PAGO = { nombre: 'pago' }
  const pedido = { model: PRIMARIO as unknown, otro: 1 }
  const error429 = Object.assign(new Error('rate limited'), { status: 429 })

  it('si el gratuito contesta, el pago no se toca', async () => {
    const r = crearRespaldo(PAGO, () => false)
    const handler = vi.fn(async (q: typeof pedido) => q.model)
    expect(await r.envolver(pedido, handler)).toBe(PRIMARIO)
    expect(handler).toHaveBeenCalledTimes(1)
    expect(r.usado()).toBeNull()
  })

  it('si el gratuito falla, la misma llamada sale por el pago y queda el motivo', async () => {
    const r = crearRespaldo(PAGO, () => false)
    const handler = vi.fn(async (q: typeof pedido) => {
      if (q.model === PRIMARIO) throw error429
      return q.model
    })
    expect(await r.envolver(pedido, handler)).toBe(PAGO)
    expect(handler.mock.calls[1][0]).toMatchObject({ model: PAGO, otro: 1 })
    expect(r.usado()).toEqual({ status: 429 })
  })

  it('una vez que cayó al pago, el resto de la corrida no vuelve a probar el gratuito', async () => {
    const r = crearRespaldo(PAGO, () => false)
    const handler = vi.fn(async (q: typeof pedido) => {
      if (q.model === PRIMARIO) throw error429
      return q.model
    })
    await r.envolver(pedido, handler)
    handler.mockClear()
    expect(await r.envolver(pedido, handler)).toBe(PAGO)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('un error sin status HTTP también cae al pago, con status null', async () => {
    const r = crearRespaldo(PAGO, () => false)
    const handler = vi.fn(async (q: typeof pedido) => {
      if (q.model === PRIMARIO) throw new Error('socket hang up')
      return q.model
    })
    expect(await r.envolver(pedido, handler)).toBe(PAGO)
    expect(r.usado()).toEqual({ status: null })
  })

  it('si se cortó por el timeout de la corrida, no gasta plata en el pago', async () => {
    const r = crearRespaldo(PAGO, () => true)
    const handler = vi.fn(async () => {
      throw new Error('aborted')
    })
    await expect(r.envolver(pedido, handler)).rejects.toThrow('aborted')
    expect(handler).toHaveBeenCalledTimes(1)
    expect(r.usado()).toBeNull()
  })

  it('si falla también el pago, el error sube: procesarMensaje lo asienta', async () => {
    const r = crearRespaldo(PAGO, () => false)
    const handler = vi.fn(async () => {
      throw error429
    })
    await expect(r.envolver(pedido, handler)).rejects.toThrow('rate limited')
    expect(handler).toHaveBeenCalledTimes(2)
  })
})
