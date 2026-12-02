import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { hexDelToken } from '@/scripts/tokens.mts'
import { COLORES_DEL_PERSONAJE } from '@/lib/marca/colores'

/**
 * El personaje se dibuja en lugares que no resuelven var(--token): Satori (la
 * tarjeta social), la pantalla sin conexión —que se sirve sin hoja de estilos—
 * y los SVG que se sirven como archivo. Así que sus colores están escritos en
 * hex, y esto es lo que impide que un repintado de la paleta los deje atrás.
 */
describe('la marca no se desincroniza de la paleta', () => {
  it('los colores del personaje son los tokens reales', () => {
    expect(COLORES_DEL_PERSONAJE.claro).toEqual({
      cuerpo: hexDelToken('--primary'),
      corona: hexDelToken('--marca'),
      tinta: hexDelToken('--foreground'),
    })
    expect(COLORES_DEL_PERSONAJE.oscuro).toEqual({
      cuerpo: hexDelToken('--marca-3'),
      corona: hexDelToken('--marca-soft'),
      tinta: hexDelToken('--foreground'),
    })
  })

  it.each(['public/marca/arandano-logo-horizontal.svg', 'app/icon.svg'])(
    '%s no tiene ningún color suelto',
    (ruta) => {
      const permitidos = new Set([
        hexDelToken('--primary'),
        hexDelToken('--marca'),
        hexDelToken('--foreground'),
        '#ffffff',
      ])
      const usados = readFileSync(ruta, 'utf8').match(/#[0-9a-fA-F]{6}\b/g) ?? []
      expect(usados.length).toBeGreaterThan(0)
      for (const hex of usados) {
        expect(permitidos, `${hex} en ${ruta} no es un token de la paleta`).toContain(
          hex.toLowerCase(),
        )
      }
    },
  )

  // Un apple-touch-icon en app/ sale en el <head> de TODAS las páginas,
  // también las de cada local, y Safari lo prefiere a los íconos del manifest:
  // "Agregar a inicio" en un iPhone pasaría a instalar el arándano del producto
  // en vez de la inicial del local (app/icono/[tamano]). El favicon de la
  // pestaña sí es del producto; el ícono instalado es del negocio.
  it('no hay apple-touch-icon del producto que pise el ícono de cada local', () => {
    expect(readdirSync('app').filter((f) => /^apple-(touch-)?icon/.test(f))).toEqual([])
  })
})
