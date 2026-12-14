import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { DialogoDePrueba, PantallaDeGracias, TEXTO_DEL_BOTON } from './formulario'

// El action no se ejercita acá —tiene su propio archivo, contra la base—: lo
// que este test cuida es el contrato del FORMULARIO con el action, que es el
// que se rompe en silencio si alguien renombra el campo.
vi.mock('./acciones', () => ({ enviarLead: vi.fn() }))

const html = (whatsapp = '5491155555555') => renderToStaticMarkup(<DialogoDePrueba whatsapp={whatsapp} />)

// PantallaDeGracias es la rama de estado.enviado === true, a la que
// renderToStaticMarkup no llega (no hay jsdom en este repo para disparar la
// transición de useActionState): por eso se afirma sobre el componente.
const gracias = (whatsapp: string) => renderToStaticMarkup(<PantallaDeGracias whatsapp={whatsapp} />)

describe('el diálogo de prueba', () => {
  it('manda un solo campo, "contacto"', () => {
    const markup = html()
    expect(markup).toContain('name="contacto"')
    for (const campo of ['nombre', 'email', 'rubro', 'mensaje']) expect(markup).not.toContain(`name="${campo}"`)
  })

  // Juice dibujó "Nombre o rubro de tu local (opcional)": enviarLead no lo
  // guarda, y un campo que se descarta en silencio hace escribir de gusto.
  it('no pide el nombre del local, que el servidor no guarda', () => {
    const markup = html()
    expect(markup).not.toContain('name="shop"')
    expect(markup).not.toContain('Nombre o rubro')
    expect(markup.match(/<input /g)).toHaveLength(2) // el contacto y el honeypot
  })

  it('el campo es accesible: su etiqueta apunta al MISMO id que el input', () => {
    const markup = html()
    const id = markup.match(/<input id="([^"]+)" type="text"[^>]*name="contacto"/)?.[1]
    expect(id).toBeTruthy()
    expect(markup).toContain(`for="${id}"`)
  })

  it('el honeypot existe, no se ve y no lo lee un lector de pantalla', () => {
    const markup = html()
    expect(markup).toContain('name="sitio-web"')
    expect(markup).toMatch(/aria-hidden="true"><label[^>]*>No completar/)
    expect(markup).toMatch(/<input [^>]*tabindex="-1"[^>]*name="sitio-web"/)
  })

  it('el botón dice lo que pasa al apretarlo', () => {
    expect(TEXTO_DEL_BOTON).toBe('Que me escriban')
    expect(html()).toContain(`>${TEXTO_DEL_BOTON}</button>`)
  })

  it('arranca cerrado pero está en el HTML del servidor', () => {
    const markup = html()
    expect(markup).toContain('role="dialog"')
    expect(markup).toContain('aria-hidden="true"')
    expect(markup).not.toMatch(/is-open/)
  })
})

describe('la pantalla de gracias', () => {
  it('con whatsapp, trae el wa.me', () => {
    expect(gracias('5491155555555')).toContain('href="https://wa.me/5491155555555"')
  })

  it('sin whatsapp, no trae el wa.me', () => {
    expect(gracias('')).not.toContain('wa.me')
  })

  it('no promete un plazo ni un canal', () => {
    const markup = gracias('5491155555555')
    expect(markup).not.toContain('minutos')
    expect(markup).toContain('Te escribimos a la brevedad')
  })
})
