import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// acciones.ts es 'use server': acá sólo importa qué se renderiza.
//
// `registrarse` imita la referencia que arma Next para una server action
// importada desde un componente de cliente: `$$FORM_ACTION` (y un `bind` que
// la conserva, porque `useActionState` la bindea con el estado) es lo que hace
// que el HTML del servidor salga con method POST y el id de la action, el
// envío sin JS.
vi.mock('./acciones', () => {
  const referencia = (): unknown =>
    Object.assign(() => {}, {
      $$FORM_ACTION: () => ({ name: '$ACTION_ID_registrarse', method: 'POST', encType: 'multipart/form-data', data: null }),
      bind: referencia,
    })
  return {
    registrarse: referencia(),
    reenviarConfirmacion: vi.fn(),
    comprobarSubdominio: vi.fn(),
  }
})

const { limpiarSubdominioTipeado, avisoDeDireccion, RevisaTuMail, NoSalioElMail, FormularioDeRegistro } =
  await import('./formulario')

const texto = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

describe('limpiarSubdominioTipeado', () => {
  it.each([
    ['Celulares Flor', 'celularesflor'],
    ['Peluquería Ñandú', 'peluquerianandu'],
    ['flor-', 'flor-'], // deja escribir el guión que viene antes de la palabra siguiente
    ['flor.celulares', 'florcelulares'],
    ['a'.repeat(80), 'a'.repeat(63)],
  ])('%s → %s', (tipeado, limpio) => {
    expect(limpiarSubdominioTipeado(tipeado)).toBe(limpio)
  })
})

describe('avisoDeDireccion', () => {
  it('vacío no dice nada; los demás, el texto y la clase de Juice', () => {
    expect(avisoDeDireccion({ estado: 'vacio' })).toBeNull()
    expect(avisoDeDireccion({ estado: 'disponible' })).toEqual({ clase: 'is-available', texto: 'Disponible' })
    expect(avisoDeDireccion({ estado: 'tomado' })).toEqual({ clase: 'is-taken', texto: 'Ya está tomada' })
    expect(avisoDeDireccion({ estado: 'comprobando' })).toMatchObject({ clase: 'is-checking' })
    expect(avisoDeDireccion({ estado: 'invalido', motivo: 'tiene que tener entre 3 y 63 caracteres' })).toEqual({
      clase: 'is-taken',
      texto: 'Tiene que tener entre 3 y 63 caracteres',
    })
  })
})

describe('después de mandar', () => {
  it('"Revisá tu mail" muestra el mail tipeado, el vencimiento y el reenviar', () => {
    const t = texto(renderToStaticMarkup(<RevisaTuMail email="Flor@Gmail.com" />))
    expect(t).toContain('Revisá tu mail')
    expect(t).toContain('Te mandamos un mail a Flor@Gmail.com para confirmar. Vence en 24 horas.')
    expect(t).toContain('¿No te llegó? Reenviar')
  })

  it('si el mail no salió, lo dice y ofrece probar de nuevo', () => {
    const t = texto(
      renderToStaticMarkup(
        <NoSalioElMail email="flor@gmail.com" />,
      ),
    )
    expect(t).toContain('No pudimos mandarte el mail')
    expect(t).toContain('Revisá que flor@gmail.com esté bien')
    expect(t).toContain('Probá de nuevo')
    // No promete un envío que acaba de fallar.
    expect(t).not.toContain('Te lo vamos a mandar')
  })
})

describe('el envío sin JS', () => {
  // Un <form> sin action ni method, antes de hidratar, es un GET a la misma
  // página: la contraseña terminaría en la URL (historial, logs de Caddy y de
  // Cloudflare). Tiene que salir del servidor como el POST de la action.
  it('el formulario de registro es un POST a la server action, nunca un GET', () => {
    const html = renderToStaticMarkup(
      <FormularioDeRegistro
        dominio="arandano.app"
        planes={[]}
        planInicial={null}
        limites={{ nombre: 80, claveMinima: 8, claveMaxima: 128 }}
      />,
    )
    const form = html.match(/<form[^>]*>/)?.[0] ?? ''
    expect(form).toMatch(/method="POST"/i)
    expect(html).toContain('$ACTION_ID_registrarse')
    // La clave viaja dentro de ese form.
    expect(html).toMatch(/<form[^>]*>[\s\S]*name="clave"[\s\S]*<\/form>/)
  })
})
