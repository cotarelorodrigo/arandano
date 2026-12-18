import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/bot/agente', async (original) => ({
  ...(await original<typeof import('@/lib/bot/agente')>()),
  responder: vi.fn(),
}))
vi.mock('@/lib/bot/conversaciones', () => ({
  historialDe: vi.fn(async () => []),
  registrarSaliente: vi.fn(async () => undefined),
}))
vi.mock('@/lib/bot/kapso', () => ({ enviarTexto: vi.fn(async () => 'wamid.1') }))
vi.mock('@/lib/observabilidad/log', () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

import { responder, TRASPASO_SIN_RESOLVER } from '@/lib/bot/agente'
import { registrarSaliente } from '@/lib/bot/conversaciones'
import { enviarTexto } from '@/lib/bot/kapso'
import { log } from '@/lib/observabilidad/log'
import { TRASPASO_POR_IDIOMA } from '@/lib/bot/idioma'
import { NO_PUEDO_RESPONDER } from '@/lib/bot/tema'
import { TRASPASO_POR_DATO } from '@/lib/bot/datos'
import { historialDe } from '@/lib/bot/conversaciones'
import { procesarMensaje } from '@/lib/bot/procesar'

const entrada = {
  tenantId: 't1',
  nombreLocal: 'Flor',
  aQueSeDedica: '',
  instrucciones: '',
  phoneNumberId: 'p1',
  conversacionId: 'c1',
  waId: '5491122334455',
  texto: 'hola',
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('procesarMensaje, guarda de idioma', () => {
  it('una respuesta en castellano sale tal cual', async () => {
    vi.mocked(responder).mockResolvedValue({
      texto: 'Sí, sale $15.000.',
      articulos: [{ nombre: 'Funda', precio: '$\u00a015.000,00', disponibilidad: 'hay' }],
      busquedas: 1,
      respaldo: null,
      sinResolver: null,
    })
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: 'Sí, sale $15.000.' }))
    expect(registrarSaliente).toHaveBeenCalledWith('t1', expect.objectContaining({ texto: 'Sí, sale $15.000.' }))
  })

  it('una respuesta en otro idioma NO sale: va el traspaso en su lugar', async () => {
    vi.mocked(responder).mockResolvedValue({ texto: '是的，我们有这个产品。', articulos: [], busquedas: 0, respaldo: null, sinResolver: null })
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledTimes(1)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: TRASPASO_POR_IDIOMA }))
    expect(registrarSaliente).toHaveBeenCalledWith('t1', expect.objectContaining({ texto: TRASPASO_POR_IDIOMA }))
  })

  it('lo avisa en el log sin el texto: un log viaja a un tercero', async () => {
    vi.mocked(responder).mockResolvedValue({ texto: 'Yes, we have it in stock, thanks for your message.', articulos: [], busquedas: 0, respaldo: null, sinResolver: null })
    await procesarMensaje(entrada)
    expect(log.warn).toHaveBeenCalledTimes(1)
    const [, contexto] = vi.mocked(log.warn).mock.calls[0]
    expect(contexto).toEqual({ tenant_id: 't1', conversacion_id: 'c1' })
    expect(JSON.stringify(vi.mocked(log.warn).mock.calls)).not.toContain('stock')
  })
})

describe('procesarMensaje, guarda de tema', () => {
  it('una respuesta con código NO sale: va la negativa', async () => {
    vi.mocked(responder).mockResolvedValue({ texto: 'Podés hacerlo así: const total = a + b;', articulos: [], busquedas: 0, respaldo: null, sinResolver: null })
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledTimes(1)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: NO_PUEDO_RESPONDER }))
    expect(registrarSaliente).toHaveBeenCalledWith('t1', expect.objectContaining({ texto: NO_PUEDO_RESPONDER }))
  })

  /** El código casi siempre trae palabras en inglés: sin este orden, la guarda
   *  de idioma lo atajaría primero y el cliente recibiría el traspaso, cuando
   *  la respuesta pedida a una pregunta de programación es la negativa. */
  it('código en inglés recibe la negativa y no el traspaso de idioma', async () => {
    vi.mocked(responder).mockResolvedValue({ texto: 'def sum(a, b):\n    return a + b  # you can use this for the total', articulos: [], busquedas: 0, respaldo: null, sinResolver: null })
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: NO_PUEDO_RESPONDER }))
  })

  it('lo avisa en el log sin el texto', async () => {
    vi.mocked(responder).mockResolvedValue({ texto: 'function f() { return secreto }', articulos: [], busquedas: 0, respaldo: null, sinResolver: null })
    await procesarMensaje(entrada)
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(vi.mocked(log.warn).mock.calls[0][1]).toEqual({ tenant_id: 't1', conversacion_id: 'c1' })
    expect(JSON.stringify(vi.mocked(log.warn).mock.calls)).not.toContain('secreto')
  })

  it('la negativa que escribió el propio modelo sale tal cual', async () => {
    vi.mocked(responder).mockResolvedValue({ texto: NO_PUEDO_RESPONDER, articulos: [], busquedas: 0, respaldo: null, sinResolver: null })
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: NO_PUEDO_RESPONDER }))
    expect(log.warn).not.toHaveBeenCalled()
  })
})

describe('procesarMensaje, guarda de datos', () => {
  const FUNDA = { nombre: 'Funda', precio: '$\u00a015.000,00', disponibilidad: 'hay' as const }

  it('un precio que la herramienta no trajo NO sale: va el traspaso', async () => {
    vi.mocked(responder).mockResolvedValue({ texto: 'Sale $12.000.', articulos: [FUNDA], busquedas: 1, respaldo: null, sinResolver: null })
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: TRASPASO_POR_DATO }))
    expect(registrarSaliente).toHaveBeenCalledWith('t1', expect.objectContaining({ texto: TRASPASO_POR_DATO }))
    expect(vi.mocked(log.warn).mock.calls[0][1]).toEqual({ tenant_id: 't1', conversacion_id: 'c1', dato: 'PRECIO' })
    expect(JSON.stringify(vi.mocked(log.warn).mock.calls)).not.toContain('12.000')
  })

  it('stock afirmado sin haber buscado NO sale', async () => {
    vi.mocked(responder).mockResolvedValue({ texto: 'Sí, lo tenemos en stock.', articulos: [], busquedas: 0, respaldo: null, sinResolver: null })
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: TRASPASO_POR_DATO }))
  })

  it('un monto de la información del local pasa', async () => {
    vi.mocked(responder).mockResolvedValue({ texto: 'El envío sale $3.000.', articulos: [], busquedas: 0, respaldo: null, sinResolver: null })
    await procesarMensaje({ ...entrada, instrucciones: 'Envío a CABA: $3.000.' })
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: 'El envío sale $3.000.' }))
  })

  it('un precio que el BOT dijo antes pasa; uno que dijo el CLIENTE, no', async () => {
    vi.mocked(historialDe).mockResolvedValueOnce([
      { rol: 'cliente', texto: '¿Me lo dejás en $10.000?' },
      { rol: 'bot', texto: 'La funda sale $15.000.' },
    ])
    vi.mocked(responder).mockResolvedValue({ texto: 'Sí, $15.000.', articulos: [], busquedas: 0, respaldo: null, sinResolver: null })
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenLastCalledWith(expect.objectContaining({ texto: 'Sí, $15.000.' }))

    vi.mocked(historialDe).mockResolvedValueOnce([{ rol: 'cliente', texto: '¿Me lo dejás en $10.000?' }])
    vi.mocked(responder).mockResolvedValue({ texto: 'Dale, a $10.000.', articulos: [], busquedas: 0, respaldo: null, sinResolver: null })
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenLastCalledWith(expect.objectContaining({ texto: TRASPASO_POR_DATO }))
  })
})

describe('procesarMensaje, respaldo pago', () => {
  it('si contestó el pago, queda en el log con el status del gratuito y sin texto', async () => {
    vi.mocked(responder).mockResolvedValue({
      texto: 'No puedo responder esto.',
      articulos: [],
      busquedas: 0,
      respaldo: { status: 429 },
      sinResolver: null,
    })
    await procesarMensaje(entrada)
    expect(log.info).toHaveBeenCalledWith('[bot] contestó el modelo pago: el gratuito falló', {
      tenant_id: 't1',
      conversacion_id: 'c1',
      status_del_gratuito: 429,
    })
    // La respuesta sale igual: el respaldo no cambia nada de lo demás.
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: 'No puedo responder esto.' }))
  })

  it('si contestó el gratuito, no se anota nada', async () => {
    vi.mocked(responder).mockResolvedValue({ texto: 'No puedo responder esto.', articulos: [], busquedas: 0, respaldo: null, sinResolver: null })
    await procesarMensaje(entrada)
    expect(log.info).not.toHaveBeenCalled()
  })
})

describe('procesarMensaje, agente sin resolver', () => {
  it.each(['PASOS', 'TIEMPO'] as const)('%s: manda el traspaso y lo avisa en el log, sin texto', async (motivo) => {
    vi.mocked(responder).mockResolvedValue({
      texto: TRASPASO_SIN_RESOLVER,
      articulos: [],
      busquedas: 3,
      respaldo: null,
      sinResolver: motivo,
    })
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: TRASPASO_SIN_RESOLVER }))
    expect(log.warn).toHaveBeenCalledWith('[bot] el agente no llegó a resolver: va el traspaso', {
      tenant_id: 't1',
      conversacion_id: 'c1',
      motivo,
    })
  })
})
