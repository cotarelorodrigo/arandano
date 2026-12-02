# Logo y mascota de Arándano — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reemplazar el círculo violeta que hoy hace de logo por el arándano con anteojos, y sumar la mascota animada en las páginas 404 y sin conexión.

**Architecture:** El personaje se dibuja con dos componentes de servidor sin estado: `Personaje` (estático) y `Mascota` (animado con CSS adentro del propio SVG). Los colores viven una sola vez en `lib/marca/colores.ts`, en hex, porque dos de los consumidores (Satori y la página sin conexión) no resuelven `var(--token)`; un test los ata a `app/globals.css`. El logo con nombre es el único asset que se sirve como archivo.

**Tech Stack:** Next.js 16 (App Router), React 19, Tailwind, Vitest, `next/og` (Satori).

**Spec:** `docs/superpowers/specs/2026-12-02-logo-y-mascota-design.md`

**Origen de los assets:** `~/Downloads/arandano-assets 2/` (fuera del repo; sólo se copia lo que se usa).

## Global Constraints

- Paleta y tipografía del sitio no cambian. Colores del personaje: cuerpo `--primary` `#4A2AA5`, corona `--marca` `#2A1760`, tinta `--foreground` `#171221`; sobre fondo oscuro, cuerpo `--marca-3` `#7C5FD6` y corona `--marca-soft` `#B6A6E8`.
- No se tocan `app/manifest.ts`, `app/icono/[tamano]/route.tsx` ni el sidebar de la app.
- No entran al repo: el video, `site.webmanifest`, `icon-*.png`, `og-image.png`, ningún PNG de `png/`.
- No se carga Fredoka: el nombre del logo viene en trazos.
- `app/sin-conexion/page.tsx` sigue sin `className`, sin tenant y sin leer headers (lo fija `page.test.tsx`).
- `app/not-found.tsx` sigue sin formularios ni nada que requiera JS, y sin `--marca` como superficie.
- Un solo corte responsive: `lg:` (1024 px).
- Commits: sólo con el OK del usuario. Cada tarea termina con los archivos listos para commitear y el mensaje propuesto.
- Verificación por tarea: `npx vitest run <archivos>`; al final, `npm test`, `npx tsc --noEmit` y `npm run lint`.

## Review Focus

1. **`prefers-reduced-motion: reduce`** → la mascota queda quieta. Test en Task 3.
2. **Página sin conexión servida desde la caché del SW, sin hoja de estilos** → la mascota se ve y se anima igual, porque su CSS va adentro del SVG y sus colores son hex. Test en Task 3; además hay que subir `VERSION` de `public/sw.js` o los dispositivos instalados siguen viendo la página vieja.
3. **Un color de marca escrito en un archivo que nadie compara con los tokens** → cualquier hex de los SVG nuevos que no sea un token rompe el build. Test en Task 1.
4. **Lector de pantalla en la nav** → el logo reemplaza al texto "Arándano", así que la imagen tiene que nombrar la marca (`alt="Arándano"`); el personaje decorativo va `aria-hidden`. Tests en Task 2.
5. **El 404 se sirve por dos caminos** (HTML normal y payload de Flight) → el marcador `pagina-404` pelado tiene que seguir estando y la mascota no puede depender de JS. Test en Task 3.

---

### Task 1: Assets, colores y el componente `Personaje`

**Files:**
- Create: `lib/marca/colores.ts`
- Create: `components/marca/personaje.tsx`
- Create: `components/marca/personaje.test.tsx`
- Create: `test/marca.test.ts`
- Create: `public/marca/arandano-logo-horizontal.svg` (copia de `svg/arandano-logo-horizontal.svg`)
- Create: `app/icon.svg` (copia de `favicon/favicon.svg`)
- Create: `app/apple-icon.png` (copia de `favicon/apple-touch-icon.png`)
- Modify: `app/favicon.ico` (reemplazar por `favicon/favicon.ico`)

**Interfaces:**
- Produces:
  - `COLORES_DEL_PERSONAJE: Record<'claro' | 'oscuro', { cuerpo: string; corona: string; tinta: string }>` en `lib/marca/colores.ts`, hex en minúscula: claro `#4a2aa5` / `#2a1760` / `#171221`; oscuro `#7c5fd6` / `#b6a6e8` / `#171221`.
  - `type VarianteDelPersonaje = 'claro' | 'oscuro'`
  - `Personaje({ variante = 'claro', ancho, className }: { variante?: VarianteDelPersonaje; ancho?: number; className?: string })` en `components/marca/personaje.tsx`. SVG inline, `viewBox="18 23 164 164"`, `aria-hidden="true"`, sin `<title>`. `ancho` setea `width` y `height` (es cuadrado). Sin hooks ni `'use client'`: lo consume Satori en Task 4.

- [ ] **Step 1: Copiar los cuatro assets** a las rutas de arriba.

- [ ] **Step 2: Escribir los tests que fallan**

`test/marca.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { hexDelToken } from '@/scripts/tokens.mts'
import { COLORES_DEL_PERSONAJE } from '@/lib/marca/colores'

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
        hexDelToken('--primary'), hexDelToken('--marca'), hexDelToken('--foreground'), '#ffffff',
      ])
      const usados = readFileSync(ruta, 'utf8').match(/#[0-9a-fA-F]{6}\b/g) ?? []
      expect(usados.length).toBeGreaterThan(0)
      for (const hex of usados) expect(permitidos, `${hex} en ${ruta}`).toContain(hex.toLowerCase())
    },
  )
})
```

`components/marca/personaje.test.tsx` (con `renderToStaticMarkup`):
- claro: el markup contiene `fill="#4a2aa5"` y `#2a1760`; oscuro: `fill="#7c5fd6"` y `#b6a6e8`.
- contiene `aria-hidden="true"` y no contiene `<title>`.
- `ancho={18}` produce `width="18"` y `height="18"`.
- el archivo fuente no contiene `use client`.

- [ ] **Step 3: Correr y ver que fallan**

Run: `npx vitest run test/marca.test.ts components/marca/personaje.test.tsx`
Expected: FAIL, no existe `@/lib/marca/colores`.

- [ ] **Step 4: Implementar `lib/marca/colores.ts` y `components/marca/personaje.tsx`**

La geometría sale de `svg/arandano-mark.svg` (claro) y `svg/arandano-mark-dark.svg` (oscuro). Diferencias entre variantes, además de los colores: el oscuro no dibuja el brillo del cuerpo (la elipse con `opacity="0.16"`) ni los dos reflejos blancos de los ojos. Los blancos (`#FFFFFF`) quedan literales.

- [ ] **Step 5: Correr y ver que pasan**

Run: `npx vitest run test/marca.test.ts components/marca/personaje.test.tsx`
Expected: PASS.

- [ ] **Step 6: Commit propuesto** — `feat(marca): el personaje, sus colores atados a los tokens y el favicon`

---

### Task 2: El logo en la landing y en el login

**Files:**
- Modify: `app/sitio/nav.tsx:32-39` (Nav) y `:112-115` (Pie)
- Modify: `app/sitio/nav.test.tsx`
- Modify: `app/login/page.tsx:65`
- Modify: `app/login/persiana.module.css:184-208`
- Modify: `app/login/persiana.test.ts:92-100`

**Interfaces:**
- Consumes: `Personaje` de Task 1; `/marca/arandano-logo-horizontal.svg`.

- [ ] **Step 1: Escribir los tests que fallan**

En `app/sitio/nav.test.tsx`:
- Nav: el markup contiene `src="/marca/arandano-logo-horizontal.svg"` y `alt="Arándano"`; ya no contiene `rounded-full bg-primary`. El caso existente que busca `'Arándano'` sigue pasando por el `alt`.
- Pie: sigue conteniendo `Arándano, Buenos Aires`, contiene un `<svg` con `aria-hidden="true"` y `width="18"`, y no contiene `rounded-full bg-primary`.

En `app/login/persiana.test.ts`, el caso de `.logo`: conserva las cuatro aserciones de 22/26 px y agrega que el bloque base **no** contiene `background-color` ni `border-radius`.

Caso nuevo (donde ya se testea el render de `app/login/page.tsx`, o por fuente si no hay): la página usa `<Personaje variante="oscuro"` con `className={estilos.logo}`.

- [ ] **Step 2: Correr y ver que fallan**

Run: `npx vitest run app/sitio/nav.test.tsx app/login`
Expected: FAIL en los casos nuevos.

- [ ] **Step 3: Implementar**

- **Nav:** el `<div>` con círculo + `<span>Arándano</span>` pasa a ser un `<img src="/marca/arandano-logo-horizontal.svg" alt="Arándano" width={603} height={120} className="h-[26px] w-auto lg:h-[30px]" />`. Es `<img>` y no `next/image`: un SVG no se optimiza. Si `@next/next/no-img-element` lo marca, se desactiva en esa línea con el motivo.
- **Pie:** el círculo de 18 px pasa a `<Personaje ancho={18} />`. El texto no cambia.
- **Login:** `<span className={estilos.logo} />` pasa a `<Personaje variante="oscuro" className={estilos.logo} />`. En `.logo` se van `border-radius` y `background-color`; quedan `width`, `height` y `flex-shrink`. El comentario del CSS se reescribe: ya no es un círculo liso, y la maqueta (nodos `K0PRd` y `rkk0s`) queda contradicha a propósito, con referencia a la entrada 45 de `docs/correcciones-pendientes-del-pen.md` (Task 5).

- [ ] **Step 4: Correr y ver que pasan**

Run: `npx vitest run app/sitio app/login`
Expected: PASS.

- [ ] **Step 5: Commit propuesto** — `feat(marca): el logo en la nav y el pie de la landing, y el personaje en el login`

---

### Task 3: La mascota animada en 404 y sin conexión

**Files:**
- Create: `components/marca/mascota.tsx`
- Create: `components/marca/mascota.test.tsx`
- Modify: `app/not-found.tsx` (dentro del `<main>`, antes de la firma "Arándano")
- Modify: `app/not-found.test.tsx`
- Modify: `app/sin-conexion/page.tsx` (dentro del `<main>`, antes de la firma)
- Modify: `app/sin-conexion/page.test.tsx`
- Modify: `public/sw.js:25` (`VERSION = 'v1'` → `'v2'`)

**Interfaces:**
- Consumes: `COLORES_DEL_PERSONAJE.claro` de Task 1.
- Produces: `Mascota({ ancho }: { ancho: number })` en `components/marca/mascota.tsx`. SVG inline con su `<style>` adentro, `viewBox="12 6 176 196"`, alto = `ancho * 196 / 176` redondeado, `role="img"`, `aria-label="Arándano, la mascota"`, clase raíz `ar`. Sin hooks ni `'use client'`.

- [ ] **Step 1: Escribir los tests que fallan**

`components/marca/mascota.test.tsx`:
- el markup contiene `@keyframes ar-breath`, `@keyframes ar-blink` y `@keyframes ar-hop`;
- contiene `@media (prefers-reduced-motion: reduce)` y, adentro, `animation: none !important`;
- contiene `--ar-body: #4a2aa5`, `--ar-crown: #2a1760`, `--ar-ink: #171221`;
- no contiene ningún `var(--` que no empiece con `--ar-` (no depende de la hoja de estilos del sitio);
- `ancho={96}` produce `width="96"` y `height="107"`;
- el archivo fuente no contiene `use client`.

`app/not-found.test.tsx`: el render contiene `class="ar"` y sigue conteniendo `data-testid="pagina-404"`; la fuente no contiene `<form`.

`app/sin-conexion/page.test.tsx`: el render contiene `@keyframes ar-breath`. El caso existente de "ningún color suelto" tiene que seguir pasando sin tocarlo: la página importa `Mascota`, no escribe hex nuevos.

Caso nuevo en el test que ya cubra `public/sw.js` (o en `test/marca.test.ts` si no hay): `sw.js` contiene `const VERSION = 'v2'`.

- [ ] **Step 2: Correr y ver que fallan**

Run: `npx vitest run components/marca/mascota.test.tsx app/not-found.test.tsx app/sin-conexion`
Expected: FAIL, no existe `mascota.tsx`.

- [ ] **Step 3: Implementar `Mascota`**

Transcripción a JSX de `animado/arandano-animado.svg`: misma geometría, mismas clases `ar-*` y mismos keyframes, sin cambios de tiempos. El CSS va en un `<style>` con `dangerouslySetInnerHTML`, con las tres variables `--ar-*` interpoladas desde `COLORES_DEL_PERSONAJE.claro`. Los `id` de los `clipPath` (`ar-lens-l`, `ar-lens-r`) quedan fijos: son idénticos entre instancias, así que repetirlos en una página no rompe nada.

- [ ] **Step 4: Ubicarla en las dos páginas y subir la versión del SW**

- **404:** `<Mascota ancho={112} />` como primer hijo del `<main>`, y la firma "Arándano" pasa de no tener margen a `mt-6`. El comentario "NADA DE --marca" suma una línea: la corona del personaje usa ese hex, pero es un trazo de la mascota y no una superficie.
- **Sin conexión:** `<Mascota ancho={96} />` como primer hijo del `<main>`. Sin `className`.
- **`public/sw.js`:** `VERSION` a `'v2'`, con una línea de comentario: el SW sólo vuelve a cachear `/sin-conexion` cuando cambia este archivo.

- [ ] **Step 5: Correr y ver que pasan**

Run: `npx vitest run components/marca app/not-found.test.tsx app/sin-conexion test`
Expected: PASS.

- [ ] **Step 6: Commit propuesto** — `feat(marca): la mascota animada en el 404 y en la pantalla sin conexión`

---

### Task 4: El personaje en la imagen OG

**Files:**
- Modify: `app/opengraph-image.tsx`
- Modify: `test/opengraph.test.ts`

**Interfaces:**
- Consumes: `Personaje` de Task 1.

- [ ] **Step 1: Escribir el test que falla**

En `test/opengraph.test.ts`: la fuente contiene `<Personaje variante="oscuro"`. Los dos casos existentes (`--marca` y `--marca-foreground`) no se tocan.

- [ ] **Step 2: Correr y ver que falla**

Run: `npx vitest run test/opengraph.test.ts`
Expected: FAIL en el caso nuevo.

- [ ] **Step 3: Implementar**

`<Personaje variante="oscuro" ancho={140} />` arriba de la línea "Arándano", que gana `marginTop: 28`. Si Satori rechaza algún atributo del SVG (candidatos: `fill-opacity`, `stroke-linejoin`), se ajusta en `Personaje`, no acá.

- [ ] **Step 4: Verificar el render real**

Run: levantar la app (`npm run dev -- -p 3001`) y pedir `curl -s -o og.png -w '%{http_code} %{content_type}\n' http://localhost:3001/opengraph-image` desde el scratchpad.
Expected: `200 image/png`, y la imagen abierta muestra el personaje sobre el paño violeta con el texto debajo.

- [ ] **Step 5: Commit propuesto** — `feat(marca): el personaje en la tarjeta social`

---

### Task 5: Documentación y verificación final

**Files:**
- Modify: `docs/correcciones-pendientes-del-pen.md` (entrada 45, antes de "Cómo agregar una entrada")
- Modify: `docs/sistema-de-diseno.md` (donde describe el logo del login y la marca de la landing)
- Modify: `docs/contexto/proximos-pasos.md` (entrada del ciclo)

- [ ] **Step 1: Entrada 45 en `correcciones-pendientes-del-pen.md`**

Título: "El logo es el arándano con anteojos, no un círculo liso". Contenido: la maqueta dibuja un círculo en el login (nodos `K0PRd`, `rkk0s`), en la nav (`g3oxH`) y en el pie de la landing; el código pasó al personaje y al logo `arandano.app`. Qué hay que redibujar en el `.pen` y con qué assets. Y que el código nombra la marca `arandano.app` en Fredoka mientras la maqueta escribe "Arándano" en Archivo.

- [ ] **Step 2: `sistema-de-diseno.md` y `proximos-pasos.md`**

En el sistema de diseño: dónde viven `Personaje`, `Mascota` y `COLORES_DEL_PERSONAJE`, las dos variantes y cuándo usar cada una, y el tamaño mínimo (por debajo de 24 px de alto, el personaje solo). En próximos pasos: qué se hizo, y lo pendiente: el video, el sidebar de la app y el manifest de los locales, que no se tocaron.

- [ ] **Step 3: Gate completo**

Run: `npm test && npx tsc --noEmit && npm run lint`
Expected: todo en verde. El test conocido de orden de unidades libres puede fallar en la Mac sin ser de este cambio: si falla, confirmar que también falla en `main`.

- [ ] **Step 4: Mirar las pantallas en el navegador**

Con la app en `:3001`: landing en 390 px y en 1280 px (nav y pie), login en los dos anchos, una ruta inexistente (404, pasar el mouse por la mascota), `/sin-conexion`, y la pestaña del navegador (favicon). Repetir 404 con "reducir movimiento" activado: la mascota quieta.

- [ ] **Step 5: Commit propuesto** — `docs(marca): el logo nuevo contra la maqueta, y el cierre del ciclo`
