import localFont from 'next/font/local'

/**
 * DM Sans, la cara de la landing que diseñó Juice (2026-12-14). Sólo la
 * landing la carga: se declara acá y no en app/layout.tsx para que ninguna
 * pantalla de la aplicación pague su preload. Ver app/fuentes/LEEME.md.
 *
 * Variable en peso (400 a 700) y en tamaño óptico (`opsz` 9 a 40): el
 * navegador aplica el tamaño óptico solo (`font-optical-sizing: auto`), que es
 * lo que hace que el titular de 88 px y la letra de 14 px no parezcan la misma
 * fuente estirada — como en la página de Juice, que la pedía con ese eje.
 */
export const dmSans = localFont({
  src: '../fuentes/dm-sans-latin-var.woff2',
  variable: '--font-dm-sans',
  display: 'swap',
  weight: '400 700',
})
