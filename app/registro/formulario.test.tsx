import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// acciones.ts es 'use server': acá sólo importa qué se renderiza.
vi.mock('./acciones', () => ({
  registrarse: vi.fn(),
  reenviarConfirmacion: vi.fn(),
  comprobarSubdominio: vi.fn(),
}))

const { limpiarSubdominioTipeado, avisoDeDireccion, RevisaTuMail, NoSalioElMail } = await import('./formulario')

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
