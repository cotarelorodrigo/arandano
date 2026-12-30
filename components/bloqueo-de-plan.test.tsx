import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { BloqueoDePlan } from '@/components/bloqueo-de-plan'

describe('BloqueoDePlan', () => {
  // Lo bloqueado se ve y vende: el dueño se entera de en qué plan está y llega
  // a cambiarlo en un toque.
  it('al dueño le dice en qué plan está y lo manda a /suscripcion', () => {
    const html = renderToStaticMarkup(<BloqueoDePlan funcion="bot" plan="Negocio" que="El bot de WhatsApp" esDuenio />)
    expect(html).toContain('El bot de WhatsApp está disponible en el plan Negocio.')
    expect(html).toContain('href="/suscripcion"')
    expect(html).toContain('Cambiar de plan')
    expect(html).toContain('role="status"')
  })

  it('de ARCA dice que va a estar, no que ya está', () => {
    const html = renderToStaticMarkup(
      <BloqueoDePlan funcion="arca" plan="Negocio" que="Facturar con ARCA" esDuenio />,
    )
    expect(html).toContain('Facturar con ARCA va a estar disponible próximamente en el plan Negocio.')
    expect(html).not.toContain('está disponible')
  })

  // Un empleado no puede cambiar el plan: /suscripcion le da 403. El texto sí
  // lo ve, así sabe por qué la pantalla está así y a quién pedírselo.
  it('a un empleado le dice lo mismo, sin link a una pantalla que le da 403', () => {
    const html = renderToStaticMarkup(<BloqueoDePlan funcion="bot" plan="Negocio" que="El bot de WhatsApp" />)
    expect(html).toContain('El bot de WhatsApp está disponible en el plan Negocio.')
    expect(html).not.toContain('/suscripcion')
  })

  // Ningún plan activo la incluye (un recorte, o una excepción por debajo):
  // mandarlo a /suscripcion sería mandarlo a ningún lado.
  it('sin plan que la incluya, no promete ninguno ni linkea', () => {
    const html = renderToStaticMarkup(<BloqueoDePlan funcion="arca" plan={null} que="Facturar con ARCA" esDuenio />)
    expect(html).toContain('Facturar con ARCA no está incluido en tu plan.')
    expect(html).not.toContain('/suscripcion')
  })
})
