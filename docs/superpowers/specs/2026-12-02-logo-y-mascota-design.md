# Logo y mascota de Arándano — diseño

Fecha: 2026-12-02 · Rama: `feat/logo-mascota`

## Qué y por qué

Arándano tiene logo y mascota propios: un arándano con anteojos, más el nombre
`arandano.app`. Hoy la marca en el sitio es un círculo violeta liso. Este ciclo
reemplaza ese círculo por el logo y suma la mascota animada.

Los assets los generó el usuario, ya en la paleta del sitio (`--primary`
`#4A2AA5`, `--marca` `#2A1760`, `--foreground` `#171221`). Origen:
`~/Downloads/arandano-assets 2/`.

## Objetivos

1. **Nav y pie de la landing** (`app/sitio/nav.tsx`): el logo horizontal
   reemplaza al círculo + texto "Arándano". SVG servido desde `public/marca/`;
   el nombre viene en trazos, no se carga Fredoka.
2. **Login** (`app/login/page.tsx`, `.logo` de `persiana.module.css`): el
   personaje reemplaza al círculo de 22/26 px, en la variante para fondo oscuro
   (el paño es `--marca`). Se conservan las medidas; el texto "Arándano" de al
   lado no cambia.
3. **Favicon**: `favicon.ico` e `icon.svg` del paquete en `app/`, por la
   convención de archivos de Next. Aplica al ápex y a los locales. El
   `apple-touch-icon` del paquete **no entra** (corregido tras la review
   final): saldría en cada local y Safari lo prefiere a los íconos del
   manifest, o sea que pisaría el ícono con la inicial del local.
4. **Imagen OG** (`app/opengraph-image.tsx`): sigue generada en código y suma
   el personaje dibujado adentro.
5. **Mascota animada**: componente `Mascota` con el SVG inline (salta con hover
   o foco, respeta `prefers-reduced-motion`), en la página 404
   (`app/not-found.tsx`) y en la de sin conexión (`app/sin-conexion/page.tsx`).
6. **Maqueta**: el `.pen` dibuja el círculo. Entrada nueva en
   `docs/correcciones-pendientes-del-pen.md` y ajuste de los tests que fijan el
   `.logo` del login y la marca de la nav.

## Fuera de alcance

- **El video** (`Arándano nerd pensando.mp4`): decisión del usuario, por ahora
  no se hace nada con él.
- **PWA de cada local**: `app/manifest.ts` y `app/icono/[tamano]` no se tocan.
  El manifest y el ícono con la inicial son del local, no del producto; no
  entran `site.webmanifest` ni `icon-*.png`.
- **`og-image.png`** del paquete: no entra, para no tener el color en un
  binario que se desincroniza.
- **Sidebar de la app**: sigue siendo el texto "ARÁNDANO"; la maqueta no dibuja
  logo ahí.
- **Paleta y tipografía del sitio**: no cambian.

## Qué no puede pasar

- Que un color de marca quede escrito en un lugar que ningún test compara
  contra los tokens de `app/globals.css`. Los SVG nuevos llevan hex literales:
  un test los compara contra `--primary`, `--marca` y `--foreground`, igual que
  ya hacen `test/opengraph.test.ts` e `icono.test.ts`.
- Que la mascota se mueva con `prefers-reduced-motion: reduce`.

## Enfoques considerados

- **Poner el logo índigo original tal cual.** Descartado: convivían dos tonos
  cercanos al lado de los botones.
- **Migrar el sitio al índigo y a Fredoka.** Descartado: es un rediseño de
  paleta, otro ciclo.
- **Regenerar el logo en la paleta del sitio (elegido).** Lo hizo el usuario;
  el sitio no cambia de color y los assets entran sin repintar.

## Decisiones de quien construye (no del usuario)

- Logo completo `arandano.app` en la nav, en vez de personaje + "Arándano" en
  Archivo.
- Mascota en 404 y sin conexión, en vez de hero o login.
- En la página sin conexión el SVG va inline en el HTML, así que no depende de
  la red; hay que confirmar que el service worker (`public/sw.js`) precachea
  esa página con el cambio.
- Sólo se copian al repo los assets que se usan, no el paquete entero.

## Queda para el plan

Medidas exactas del logo en nav y pie, cómo se dibuja el personaje en Satori
para la OG, y la ubicación y el tamaño de la mascota en las dos páginas.
