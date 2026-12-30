import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const registrarEvento = vi.fn()
vi.mock('./navegador', () => ({ registrarEvento }))

let documento: EventTarget & { referrer: string }

async function seguir(busqueda = '', referrer = '') {
  vi.resetModules()
  documento.referrer = referrer
  vi.stubGlobal('window', { location: { search: busqueda } })
  return (await import('./sitio')).seguirSitio()
}
function clic(datos: Record<string, string> | null) {
  const target = { closest: () => (datos ? { dataset: datos } : null) }
  const evento = new Event('click')
  Object.defineProperty(evento, 'target', { value: target })
  documento.dispatchEvent(evento)
}

beforeEach(() => {
  registrarEvento.mockReset()
  documento = Object.assign(new EventTarget(), { referrer: '' })
  vi.stubGlobal('document', documento)
})
afterEach(() => vi.unstubAllGlobals())

describe('seguirSitio', () => {
  it('manda la visita con el dominio de origen y las UTM, y nada más de la URL', async () => {
    await seguir('?utm_source=ig&utm_campaign=lanzamiento&token=secreto', 'https://www.google.com/search?q=ana')
    expect(registrarEvento).toHaveBeenCalledWith('$pageview', {
      $referring_domain: 'www.google.com',
      utm_source: 'ig',
      utm_campaign: 'lanzamiento',
    }, undefined)
  })

  it('sin referrer es una visita directa', async () => {
    await seguir()
    expect(registrarEvento).toHaveBeenCalledWith('$pageview', { $referring_domain: '$direct' }, undefined)
  })

  it('un clic lleva qué, dónde, el plan y el origen de la visita', async () => {
    await seguir('?utm_source=ig')
    registrarEvento.mockReset()
    clic({ clic: 'probar', lugar: 'precios', plan: 'Negocio' })
    expect(registrarEvento).toHaveBeenCalledWith(
      'clic_sitio',
      { $referring_domain: '$direct', utm_source: 'ig', clic: 'probar', lugar: 'precios', plan: 'Negocio' },
      { alSalir: true },
    )
  })

  it('un clic sin marcar no se registra, y al desmontar deja de escuchar', async () => {
    const dejar = await seguir()
    registrarEvento.mockReset()
    clic(null)
    dejar()
    clic({ clic: 'probar', lugar: 'hero' })
    expect(registrarEvento).not.toHaveBeenCalled()
  })

  it('un formulario enviado lleva el origen de la visita: dice qué canal trae contactos', async () => {
    await seguir('?utm_source=ig')
    ;(await import('./sitio')).registrarEnSitio('lead_enviado')
    expect(registrarEvento).toHaveBeenLastCalledWith(
      'lead_enviado',
      { $referring_domain: '$direct', utm_source: 'ig' },
      undefined,
    )
  })
})
