/**
 * Los colores del personaje, en hex y no en var(--token).
 *
 * Tres de los lugares donde se dibuja no resuelven custom properties: Satori
 * (app/opengraph-image.tsx), la pantalla sin conexión —que el service worker
 * sirve sin hoja de estilos— y los SVG de public/marca. Así que están copiados
 * a mano de app/globals.css, y test/marca.test.ts los compara contra los
 * tokens reales: un repintado de la paleta que se olvide de acá rompe el build.
 *
 * `claro` es el personaje sobre una superficie clara; `oscuro`, sobre el paño
 * de --marca, donde el cuerpo en --primary se perdería contra el fondo.
 */
export type VarianteDelPersonaje = 'claro' | 'oscuro'

export const COLORES_DEL_PERSONAJE: Record<
  VarianteDelPersonaje,
  { cuerpo: string; corona: string; tinta: string }
> = {
  // --primary, --marca, --foreground
  claro: { cuerpo: '#4a2aa5', corona: '#2a1760', tinta: '#171221' },
  // --marca-3, --marca-soft, --foreground
  oscuro: { cuerpo: '#7c5fd6', corona: '#b6a6e8', tinta: '#171221' },
}
