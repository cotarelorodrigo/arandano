import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { Personaje } from './personaje'

describe('el personaje', () => {
  it('sobre fondo claro lleva el cuerpo en --primary y la corona en --marca', () => {
    const salida = renderToStaticMarkup(<Personaje />)
    expect(salida).toContain('fill="#4a2aa5"')
    expect(salida).toContain('#2a1760')
  })

  it('sobre fondo oscuro lleva el cuerpo en --marca-3 y la corona en --marca-soft', () => {
    const salida = renderToStaticMarkup(<Personaje variante="oscuro" />)
    expect(salida).toContain('fill="#7c5fd6"')
    expect(salida).toContain('#b6a6e8')
    expect(salida).not.toContain('#4a2aa5')
  })

  // Siempre va al lado de un texto que ya nombra la marca: anunciarlo sería
  // leerla dos veces.
  it('es decorativo: oculto para el lector de pantalla y sin título', () => {
    const salida = renderToStaticMarkup(<Personaje />)
    expect(salida).toContain('aria-hidden="true"')
    expect(salida).not.toContain('<title')
  })

  it('`ancho` fija el lado, porque es cuadrado', () => {
    const salida = renderToStaticMarkup(<Personaje ancho={18} />)
    expect(salida).toContain('width="18"')
    expect(salida).toContain('height="18"')
  })

  // Lo dibuja Satori en app/opengraph-image.tsx, que no corre hooks ni
  // componentes de cliente.
  it('es un componente de servidor', () => {
    // La directiva, no la frase: el comentario del archivo la nombra.
    expect(readFileSync('components/marca/personaje.tsx', 'utf8')).not.toMatch(/^['"]use client['"]/m)
  })
})
