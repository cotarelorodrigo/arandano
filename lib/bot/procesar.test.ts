import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/bot/agente', () => ({ responder: vi.fn() }))
vi.mock('@/lib/bot/conversaciones', () => ({
  historialDe: vi.fn(async () => []),
  registrarSaliente: vi.fn(async () => undefined),
}))
vi.mock('@/lib/bot/kapso', () => ({ enviarTexto: vi.fn(async () => 'wamid.1') }))
vi.mock('@/lib/observabilidad/log', () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

import { responder } from '@/lib/bot/agente'
import { registrarSaliente } from '@/lib/bot/conversaciones'
import { enviarTexto } from '@/lib/bot/kapso'
import { log } from '@/lib/observabilidad/log'
import { TRASPASO_POR_IDIOMA } from '@/lib/bot/idioma'
import { NO_PUEDO_RESPONDER } from '@/lib/bot/tema'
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
    vi.mocked(responder).mockResolvedValue('Sí, sale $15.000.')
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: 'Sí, sale $15.000.' }))
    expect(registrarSaliente).toHaveBeenCalledWith('t1', expect.objectContaining({ texto: 'Sí, sale $15.000.' }))
  })

  it('una respuesta en otro idioma NO sale: va el traspaso en su lugar', async () => {
    vi.mocked(responder).mockResolvedValue('是的，我们有这个产品。')
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledTimes(1)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: TRASPASO_POR_IDIOMA }))
    expect(registrarSaliente).toHaveBeenCalledWith('t1', expect.objectContaining({ texto: TRASPASO_POR_IDIOMA }))
  })

  it('lo avisa en el log sin el texto: un log viaja a un tercero', async () => {
    vi.mocked(responder).mockResolvedValue('Yes, we have it in stock, thanks for your message.')
    await procesarMensaje(entrada)
    expect(log.warn).toHaveBeenCalledTimes(1)
    const [, contexto] = vi.mocked(log.warn).mock.calls[0]
    expect(contexto).toEqual({ tenant_id: 't1', conversacion_id: 'c1' })
    expect(JSON.stringify(vi.mocked(log.warn).mock.calls)).not.toContain('stock')
  })
})

describe('procesarMensaje, guarda de tema', () => {
  it('una respuesta con código NO sale: va la negativa', async () => {
    vi.mocked(responder).mockResolvedValue('Podés hacerlo así: const total = a + b;')
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledTimes(1)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: NO_PUEDO_RESPONDER }))
    expect(registrarSaliente).toHaveBeenCalledWith('t1', expect.objectContaining({ texto: NO_PUEDO_RESPONDER }))
  })

  /** El código casi siempre trae palabras en inglés: sin este orden, la guarda
   *  de idioma lo atajaría primero y el cliente recibiría el traspaso, cuando
   *  la respuesta pedida a una pregunta de programación es la negativa. */
  it('código en inglés recibe la negativa y no el traspaso de idioma', async () => {
    vi.mocked(responder).mockResolvedValue('def sum(a, b):\n    return a + b  # you can use this for the total')
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: NO_PUEDO_RESPONDER }))
  })

  it('lo avisa en el log sin el texto', async () => {
    vi.mocked(responder).mockResolvedValue('function f() { return secreto }')
    await procesarMensaje(entrada)
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(vi.mocked(log.warn).mock.calls[0][1]).toEqual({ tenant_id: 't1', conversacion_id: 'c1' })
    expect(JSON.stringify(vi.mocked(log.warn).mock.calls)).not.toContain('secreto')
  })

  it('la negativa que escribió el propio modelo sale tal cual', async () => {
    vi.mocked(responder).mockResolvedValue(NO_PUEDO_RESPONDER)
    await procesarMensaje(entrada)
    expect(enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: NO_PUEDO_RESPONDER }))
    expect(log.warn).not.toHaveBeenCalled()
  })
})
