import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { Mascota } from './mascota'

describe('la mascota animada', () => {
  const salida = renderToStaticMarkup(<Mascota ancho={96} />)

  it('trae sus propias animaciones adentro del SVG', () => {
    expect(salida).toContain('@keyframes ar-breath')
    expect(salida).toContain('@keyframes ar-blink')
    expect(salida).toContain('@keyframes ar-hop')
  })

  // Quien pidió menos movimiento no tiene por qué ver un personaje que
  // respira, parpadea y salta en una pantalla de error.
  it('se queda quieta con prefers-reduced-motion', () => {
    const reducido = salida.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\s*\}\s*<\/style>/)?.[1]
    expect(reducido, 'no se encontró el bloque de prefers-reduced-motion').toBeTruthy()
    expect(reducido).toContain('animation: none !important')
  })

  it('sus colores son los del personaje sobre fondo claro', () => {
    expect(salida).toContain('--ar-body: #4a2aa5')
    expect(salida).toContain('--ar-crown: #2a1760')
    expect(salida).toContain('--ar-ink: #171221')
  })

  // La pantalla sin conexión la sirve el service worker SIN hoja de estilos:
  // una var(--primary) ahí no resuelve a nada y el personaje sale negro.
  it('no depende de ningún token de la hoja de estilos del sitio', () => {
    const variables = [...salida.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1])
    expect(variables.length).toBeGreaterThan(0)
    expect(variables.filter((v) => !v.startsWith('--ar-'))).toEqual([])
  })

  it('`ancho` fija el ancho y el alto sale de la proporción 176:196', () => {
    expect(salida).toContain('width="96"')
    expect(salida).toContain('height="107"')
  })

  it('se anuncia como imagen con nombre', () => {
    expect(salida).toContain('role="img"')
    expect(salida).toContain('aria-label="Arándano, la mascota"')
  })

  // El 404 por notFound() llega en el payload de Flight y se pinta al
  // hidratar; lo que no puede pasar es que la mascota NECESITE un bundle
  // propio de cliente para moverse.
  it('es un componente de servidor', () => {
    expect(readFileSync('components/marca/mascota.tsx', 'utf8')).not.toMatch(/^['"]use client['"]/m)
  })
})
