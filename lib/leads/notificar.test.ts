import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { notificarLead } from './notificar'

const lead = { nombre: null, email: null, whatsapp: null, rubro: null, mensaje: null }

const fetchMock = vi.fn()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(new Response('{"id":"x"}', { status: 200 }))
  vi.spyOn(console, 'info').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function cuerpoEnviado() {
  const [, init] = fetchMock.mock.calls[0]
  return JSON.parse(init.body as string)
}

describe('notificarLead', () => {
  it('sin RESEND_API_KEY no manda nada (dev, stage, ensayo)', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    vi.stubEnv('LEADS_AVISO_A', 'yo@ejemplo.test')
    await notificarLead({ ...lead, email: 'flor@ejemplo.test' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sin LEADS_AVISO_A tampoco: no hay a quién avisarle', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_test')
    vi.stubEnv('LEADS_AVISO_A', '')
    await notificarLead({ ...lead, email: 'flor@ejemplo.test' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  describe('configurado', () => {
    beforeEach(() => {
      vi.stubEnv('RESEND_API_KEY', 're_test')
      vi.stubEnv('LEADS_AVISO_A', 'yo@ejemplo.test')
      vi.stubEnv('LEADS_AVISO_DESDE', '')
    })

    it('manda el mail por la API de Resend con la key', async () => {
      await notificarLead({ ...lead, email: 'flor@ejemplo.test' })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toBe('https://api.resend.com/emails')
      expect(init.method).toBe('POST')
      expect(init.headers.Authorization).toBe('Bearer re_test')
      const cuerpo = cuerpoEnviado()
      expect(cuerpo.to).toEqual(['yo@ejemplo.test'])
      expect(cuerpo.text).toContain('flor@ejemplo.test')
    })

    it('si dejó mail, responder el aviso le contesta a él', async () => {
      await notificarLead({ ...lead, email: 'flor@ejemplo.test' })
      expect(cuerpoEnviado().reply_to).toBe('flor@ejemplo.test')
    })

    it('si dejó WhatsApp, el aviso lo trae con link a wa.me y sin reply_to', async () => {
      await notificarLead({ ...lead, whatsapp: '+54 9 11 5555-5555' })
      const cuerpo = cuerpoEnviado()
      expect(cuerpo.reply_to).toBeUndefined()
      expect(cuerpo.text).toContain('+54 9 11 5555-5555')
      expect(cuerpo.text).toContain('https://wa.me/5491155555555')
    })

    it('el remitente por defecto es el de prueba de Resend; LEADS_AVISO_DESDE lo cambia', async () => {
      await notificarLead({ ...lead, email: 'flor@ejemplo.test' })
      expect(cuerpoEnviado().from).toContain('onboarding@resend.dev')

      fetchMock.mockClear()
      vi.stubEnv('LEADS_AVISO_DESDE', 'Arándano <avisos@arandano.app>')
      await notificarLead({ ...lead, email: 'flor@ejemplo.test' })
      expect(cuerpoEnviado().from).toBe('Arándano <avisos@arandano.app>')
    })

    it('una respuesta que no es 2xx tira, para que guardarLead lo loguee', async () => {
      fetchMock.mockResolvedValue(new Response('{"message":"invalid"}', { status: 422 }))
      await expect(notificarLead({ ...lead, email: 'flor@ejemplo.test' })).rejects.toThrow(/422/)
    })
  })
})
