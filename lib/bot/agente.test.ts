import { afterEach, describe, expect, it } from 'vitest'
import { crearModelo, MODELO, modeloConfigurado, ruteoOpenRouter, URL_OPENROUTER } from '@/lib/bot/agente'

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
