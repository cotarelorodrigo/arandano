# Cargar el costo después, y no vender sin costo — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** El dueño carga o corrige el costo de un producto ya ingresado sin tocar el stock, y ningún producto que nunca tuvo costo se puede cobrar.

**Architecture:** El costo tardío es un `MovimientoStock` nuevo de motivo `COSTO` y delta 0 (append-only intacto). Las tres consultas de "último costo" se unifican en una función que no mira el motivo. El bloqueo vive en `crearVenta`, único creador de ventas; el mostrador lo anticipa en el buscador.

**Tech Stack:** Next.js App Router, Prisma, Postgres (RLS), vitest (Postgres efímero para operaciones, `renderToStaticMarkup` para componentes).

**Spec:** `docs/superpowers/specs/2026-11-30-cargar-costo-design.md` — leerlo entero antes de la Task 1.

## Global Constraints

- **Dos deploys.** La Task 1 (valor de enum) se mergea y deploya **sola**, como patch. Las Tasks 2–9 van en una segunda rama y un segundo deploy (minor). No se mezclan: un rollback con filas `COSTO` escritas dejaría a la imagen anterior sin poder leerlas.
- "Sin costo" = `PRODUCTO` sin ningún movimiento con `costoUnitario` no nulo. Es del artículo, no de la tanda. `SERVICIO` nunca se bloquea. Costo `0` cuenta como cargado. Un costo en USD cuenta aunque el ítem sea en ARS.
- `MovimientoStock` sigue append-only: nada de `update`/`delete`, y no se toca el `REVOKE` de `scripts/setup-db-roles.sh`.
- Cargar costo exige el permiso `COSTOS`, del lado del servidor (`comoPuede('COSTOS')`). No se crea permiso nuevo.
- El costo nunca se convierte de moneda. `Decimal(12, 2)`, no negativo; parseo con `aDecimalOpcional` y validación con `validarCosto`.
- Las ventas ya cobradas no se tocan.
- Cada rama nace en un worktree. `EnterWorktree` ramifica de `origin/main`, que suele estar atrás del `main` local: reapuntar la rama a `main` antes de empezar.
- Un solo vitest a la vez en toda la máquina (el Postgres de test tiene nombre fijo). `npx vitest run <archivo>` para lo puntual, `npm test` al final de cada rama.
- Comentarios en español, con el porqué, como el código de alrededor. Los comentarios que hoy dicen "único camino que escribe `costoUnitario`" o "sólo el ingreso lo escribe" (`stock.ts`, `schema.prisma`, `crear.ts`, `valuacion.ts`) se actualizan en la task que los vuelve falsos.
- Deployar es decisión del dueño, en ventana (antes de las 9 o después de las 20, hora Argentina). El plan no corre `deploy.sh` por su cuenta.

## Review Focus

1. **Carrito armado antes del deploy con un producto sin costo**: el cobro falla con el cartel "*X* no tiene costo cargado", no con un 500, y el carrito no se pierde. (Task 6)
2. **Costo en USD sobre un ítem en ARS**: se vende (no está "sin costo"), y `VentaItem.costoUnitario` sigue `NULL` como hoy. (Task 6)
3. **La fila `COSTO` en el historial**: no muestra "+0", y la columna "Queda" de las filas vecinas no cambia. (Task 4)
4. **Producto sin stock o con stock negativo y sin costo**: también bloqueado; vender sin stock sigue permitido sólo si hay costo. (Task 6)
5. **Cargar costo a un servicio, a un artículo de otro tenant o a uno dado de baja**: los dos primeros fallan con error de dominio; el dado de baja se acepta (se puede reactivar después). (Task 2)

---

## Parte 1 — primer deploy (patch)

### Task 1: El valor `COSTO` en el enum

**Files:**
- Create: `docs/superpowers/specs/2026-11-30-cargar-costo-design.md` y este plan ya existen sin commitear en `/root/arandano`: se commitean acá.
- Modify: `prisma/schema.prisma` (`enum MotivoMovimiento`, líneas 108–115)
- Create: `prisma/migrations/<timestamp>_motivo_costo/migration.sql`
- Test: `test/schema.test.ts`

**Interfaces:**
- Produces: el valor `'COSTO'` en `MotivoMovimiento` (Postgres `motivo_movimiento`).

- [ ] **Step 1: Test que falla** en `test/schema.test.ts`: `it('motivo_movimiento acepta COSTO')`, que consulta `SELECT unnest(enum_range(NULL::motivo_movimiento))::text` y espera que contenga `'COSTO'` además de los cuatro actuales.
- [ ] **Step 2:** `npx vitest run test/schema.test.ts` → FAIL (falta `COSTO`).
- [ ] **Step 3:** Agregar `COSTO` al enum en `schema.prisma`, con un comentario de una línea ("carga o corrección de costo sin mover stock: delta 0"). Generar con `npx prisma migrate dev --name motivo_costo` contra `arandano-dev`. El SQL tiene que ser exactamente `ALTER TYPE "motivo_movimiento" ADD VALUE 'COSTO';` (mismo patrón que `20260829214100_permiso_bot`).
- [ ] **Step 4:** `npx vitest run test/schema.test.ts` → PASS. `npx tsc --noEmit` → sin errores (ningún `switch` exhaustivo sobre el motivo debería romper; si rompe, agregar el caso mínimo y anotarlo).
- [ ] **Step 5:** `npm test` completo → PASS. Commit: `feat(schema): el motivo COSTO en MovimientoStock`, incluyendo spec y plan.
- [ ] **Step 6: Alto.** Review, merge a `main` y pedirle al dueño el deploy de esta parte. La Parte 2 no arranca hasta que este deploy tenga su tag.

---

## Parte 2 — segundo deploy (minor)

### Task 2: `cargarCosto`, el escritor

**Files:**
- Modify: `lib/inventario/stock.ts`, `lib/inventario/errores.ts`
- Test: `test/inventario.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export async function cargarCosto(entrada: {
    tenantId: string
    articuloId: string
    usuarioId: string
    costoUnitario: Decimal   // obligatorio: cargar "nada" no es una operación
    monedaCosto: Moneda
  }): Promise<void>
  ```
  Tira `ErrorDeInventario` con `'COSTO_INVALIDO'` (negativo), `'ESCALA_EXCEDIDA'`, `'ARTICULO_INEXISTENTE'`, `'SERVICIO_SIN_STOCK'`.

- [ ] **Step 1: Tests que fallan**, en un `describe('cargarCosto')`:
  - crea un producto con `ingresarStock` de 5 sin costo; `cargarCosto` con `7400` ARS deja un movimiento `{ motivo: 'COSTO', delta: 0, costoUnitario: 7400, monedaCosto: 'ARS', usuarioId }` y `Articulo.stock` sigue en `5`.
  - sobre un producto sin ningún movimiento (stock 0) también funciona.
  - costo `0` se acepta; costo `-1` → `COSTO_INVALIDO`; `1.234` → `ESCALA_EXCEDIDA`.
  - sobre un `SERVICIO` → `SERVICIO_SIN_STOCK`; sobre un id de otro tenant → `ARTICULO_INEXISTENTE`.
  - sobre un artículo dado de baja → se acepta.
- [ ] **Step 2:** `npx vitest run test/inventario.test.ts` → FAIL (`cargarCosto` no existe).
- [ ] **Step 3:** Implementar en `stock.ts`, dentro de `enTransaccionDeTenant`, con `exigirUsuario` y `exigirArticuloConStock` (que ya rechaza servicios) y `traducirErrorDeBase` en el catch, igual que `ingresarStock`. Crea la fila con `tx.movimientoStock.create` directo: **no** usa `aplicarMovimiento`, que además hace un `update` de stock que acá no corresponde. Actualizar el docblock de `ingresarStock` ("único camino…") y el comentario de `costoUnitario` en `schema.prisma`.
- [ ] **Step 4:** `npx vitest run test/inventario.test.ts` → PASS.
- [ ] **Step 5:** Commit: `feat(inventario): cargarCosto, el costo sin mover stock`.

### Task 3: Una sola función para "último costo"

**Files:**
- Create: `lib/inventario/ultimo-costo.ts`
- Modify: `lib/inventario/valuacion.ts:92-129`, `lib/ventas/crear.ts:235-272`, `app/(app)/inventario/[id]/page.tsx:346-360`
- Test: `test/valuacion.test.ts`

**Interfaces:**
- Consumes: `cargarCosto` (Task 2), para los fixtures.
- Produces:
  ```ts
  export type UltimoCosto = { costoUnitario: Prisma.Decimal; monedaCosto: Moneda }
  /** El movimiento con costo más reciente de cada artículo. Sin `articuloIds`, todos los del tenant. */
  export async function ultimosCostos(
    db: { movimientoStock: PrismaDeTenant['movimientoStock'] },  // sirve prisma de tenant o tx
    articuloIds?: string[],
  ): Promise<Map<string, UltimoCosto>>
  ```

- [ ] **Step 1: Tests que fallan**, `describe('ultimosCostos')`:
  - `INGRESO` a 100 y después `COSTO` a 180 → 180.
  - `COSTO` a 180 y después `INGRESO` a 100 → 100.
  - `INGRESO` a 100 y después `INGRESO` sin costo → 100.
  - `INGRESO` en ARS y después `COSTO` en USD → moneda `USD`.
  - artículo sin ningún costo → ausente del `Map`.
  - con `articuloIds`, no devuelve otros artículos.
  - y en `valuacionDelTenant`: un producto con stock 5, ingresado sin costo y con `cargarCosto(7400)` suma `37000` a `total` y **no** cuenta en `sinCosto`.
- [ ] **Step 2:** `npx vitest run test/valuacion.test.ts` → FAIL.
- [ ] **Step 3:** Implementar con el `findMany` que hoy está en `valuacion.ts` (`distinct: ['articuloId']`, orden `articuloId asc, creadoEn desc, id desc`), **sin filtro de `motivo`**: `where: { costoUnitario: { not: null } }`. Mudar ahí el comentario largo de `crear.ts` sobre el `DISTINCT ON` y el desempate. Reemplazar las tres consultas por la llamada; la ficha pasa a `ultimosCostos(prisma, [id])`, conservando el salteo cuando no es producto o no hay `COSTOS`.
- [ ] **Step 4:** `npx vitest run test/valuacion.test.ts test/ventas.test.ts "app/(app)/inventario/[id]/page.test.tsx"` → PASS.
- [ ] **Step 5:** Commit: `refactor(inventario): una sola consulta para el último costo`.

### Task 4: La ficha: "Cargar costo", y el historial

**Files:**
- Modify: `app/(app)/inventario/acciones.ts`, `app/(app)/inventario/formularios.tsx`, `app/(app)/inventario/[id]/page.tsx`, `app/(app)/inventario/historial.tsx`
- Test: `app/(app)/inventario/acciones.test.ts`, `app/(app)/inventario/formularios.test.tsx`, `app/(app)/inventario/historial.test.tsx`, `app/(app)/inventario/[id]/page.test.tsx`

**Interfaces:**
- Consumes: `cargarCosto` (Task 2).
- Produces: `export async function cargarCostoAccion(_e: EstadoInventario, datos: FormData): Promise<EstadoInventario>` — lee `articuloId`, `costoUnitario`, `monedaCosto`; y `export function CargarCosto({ articuloId, costoActual, monedaPropuesta }: { articuloId: string; costoActual: string | null; monedaPropuesta: 'ARS' | 'USD' })`.

- [ ] **Step 1: Tests que fallan:**
  - `acciones.test.ts`: con `COSTOS`, `cargarCostoAccion` con `7400` devuelve `{ error: null, aviso: 'Costo cargado.' }` y escribe el movimiento; sin `COSTOS` no escribe nada y devuelve el mismo rechazo que `comoPuede` da en las otras acciones; con el campo vacío devuelve error ("Escribí el costo.") y no escribe.
  - `historial.test.tsx`: `detalleDeMovimiento` de una fila `COSTO` con permiso da `Costo cargado: $ 7.400 c/u · <usuario>`; sin permiso da `Costo cargado · <usuario>`. `textoDeMotivo('COSTO')` da `'Costo'`. La fila armada tiene `cambioTexto: '—'` y `negativo: false`. `calcularSaldos` con deltas `[2, 0, 5]` y stock 7 da `[7, 5, 5]`.
  - `formularios.test.tsx`: `CargarCosto` con `costoActual: null` rotula el botón "Cargar costo"; con `'7400'`, "Corregir costo"; el selector propone `monedaPropuesta`.
  - `[id]/page.test.tsx`: con `COSTOS` y producto, la ficha renderiza `CargarCosto`; sin `COSTOS` o en un servicio, no.
- [ ] **Step 2:** `npx vitest run "app/(app)/inventario"` → FAIL.
- [ ] **Step 3:** Implementar:
  - `cargarCostoAccion` con `comoPuede('COSTOS', …)`, `aDecimalOpcional` (null → error de formato), `monedaDe(datos)` como el ingreso, y los mismos `revalidatePath` que `ingresarMercaderia` más `/dashboard`.
  - `CargarCosto` junto al tile "Último costo", con `useActionState`, un input de monto y el `SelectorDeMoneda` que ya usa el ingreso. `monedaPropuesta` = la moneda del último costo si hay, si no la del artículo.
  - `historial.tsx`: `Motivo` suma `'COSTO'`; `CONFIG_MOTIVO.COSTO` con texto `'Costo'`, un ícono de lucide de plata y una de las clases de chip ya existentes; el `case 'COSTO'` de `detalleDeMovimiento`; `cambioTexto` `'—'` cuando el motivo es `COSTO`.
  - El CSV (`exportarHistorialCsv`) usa `'—'` en la columna de cambio para `COSTO`.
- [ ] **Step 4:** `npx vitest run "app/(app)/inventario"` → PASS.
- [ ] **Step 5:** Agregar a `docs/correcciones-pendientes-del-pen.md` una entrada: la ficha tiene "Cargar costo" y el chip `Costo`, que `design/arandano.pen` no dibuja. Commit: `feat(inventario): cargar y corregir el costo desde la ficha`.

### Task 5: El alta ya no pierde el costo

**Files:**
- Modify: `lib/inventario/articulos.ts:395-445`
- Test: `test/inventario.test.ts`

**Interfaces:**
- Consumes: el valor `COSTO` (Task 1), `ultimosCostos` (Task 3) para asertar.

- [ ] **Step 1: Tests que fallan:**
  - `crearArticulo` de un producto con `costoUnitario: 5100`, sin stock inicial → existe un movimiento `{ motivo: 'COSTO', delta: 0, costoUnitario: 5100 }` y `ultimosCostos` lo devuelve.
  - lo mismo con `llevaSerie: true` y cero unidades.
  - con stock inicial y costo → sigue habiendo **un solo** movimiento, el `INGRESO` (no se duplica con un `COSTO`).
  - un `SERVICIO` con costo → ningún movimiento, como hoy.
- [ ] **Step 2:** `npx vitest run test/inventario.test.ts` → FAIL en los dos primeros.
- [ ] **Step 3:** En la transacción de `crearArticulo`, después de las dos ramas de stock inicial: si es producto, vino `costoUnitario` y ninguna rama creó movimiento, crear el movimiento `COSTO` con delta 0 y `monedaCosto ?? 'ARS'`. Reemplazar el comentario que hoy documenta la pérdida silenciosa.
- [ ] **Step 4:** `npx vitest run test/inventario.test.ts "app/(app)/inventario"` → PASS.
- [ ] **Step 5:** Commit: `fix(inventario): el alta con costo y sin stock guarda el costo`.

### Task 6: El bloqueo en `crearVenta`

**Files:**
- Modify: `lib/ventas/crear.ts`, `lib/ventas/errores.ts`, `app/(app)/vender/acciones.ts` (sólo si `traducir` necesita el código nuevo)
- Modify (fixtures): `test/ventas.test.ts`, `test/clientes.test.ts`, `test/unidades.test.ts`, `test/buscar-por-imei.test.ts`, `app/(app)/ventas/acciones.test.ts`, `app/(app)/vender/acciones.test.ts`, `scripts/sembrar-ventas-dev.mts`, `scripts/sembrar-dashboard-dev.mts`, `scripts/sembrar-catalogo-dev.mts`
- Test: `test/ventas.test.ts`, `app/(app)/vender/acciones.test.ts`

**Interfaces:**
- Consumes: `ultimosCostos` (Task 3), `cargarCosto` (Task 2).
- Produces: `CodigoErrorDeVenta` suma `'ARTICULO_SIN_COSTO'`, con mensaje `` `${a.nombre} no tiene costo cargado y no se puede vender` ``.

- [ ] **Step 1: Tests que fallan**, en `describe('no se vende sin costo')` de `test/ventas.test.ts`:
  - producto ingresado sin costo → `crearVenta` rechaza con `ARTICULO_SIN_COSTO`; no queda venta, ni movimiento, y el stock no cambia.
  - el mismo producto después de `cargarCosto(7400)` → se vende y congela `7400`.
  - producto con stock 0 y sin costo → `ARTICULO_SIN_COSTO`; con costo y stock 0 → se vende (como hoy).
  - `SERVICIO` sin costo → se vende.
  - ítem en ARS con último costo en USD → se vende, `VentaItem.costoUnitario` es `NULL`.
  - costo `0` → se vende y congela `0`.
  - carrito con un producto con costo y otro sin → rechaza todo, nombrando al que no tiene.
  - En `app/(app)/vender/acciones.test.ts`: cobrar ese carrito devuelve el estado de error con el texto "no tiene costo cargado" (no relanza).
- [ ] **Step 2:** `npx vitest run test/ventas.test.ts` → FAIL en los nuevos.
- [ ] **Step 3:** En el `items.map` de `crearVenta`, después del chequeo de `desactivadoEn`: si `a.tipo === 'PRODUCTO'` y `costoPorArticulo` no tiene al artículo, tirar `ErrorDeVenta('ARTICULO_SIN_COSTO', …)`. Actualizar el docblock de `VentaItem.costoUnitario` en `schema.prisma` ("NULL cuando el artículo no tenía ningún ingreso con costo" deja de ser alcanzable para ventas nuevas).
- [ ] **Step 4: Fixtures.** `npx vitest run test/ventas.test.ts` va a mostrar cuántos tests existentes venden productos sin costo. Darles costo en el helper que crea el artículo de cada archivo (un costo por default en `crearArticulo`/`crearArticuloConSerie` locales), no test por test. Los dos tests del `describe('el costo se congela al cobrar')` que afirman lo contrario (líneas ~2834 y ~2952: "sin ningún ingreso con costo queda en NULL", "un ítem con costo y otro sin él") se reescriben: el caso "sin costo" que sigue existiendo es el **servicio**, y el de "dos columnas cubren sólo el primero" pasa a ser producto con costo + servicio. Los tres scripts de `sembrar-*` dejan todo `PRODUCTO` con costo (`sembrar-catalogo-dev.mts` tiene `costoUnitario: string | null`: ningún producto queda en `null`).
- [ ] **Step 5:** `npx vitest run test/ventas.test.ts test/clientes.test.ts test/unidades.test.ts test/buscar-por-imei.test.ts "app/(app)/ventas" "app/(app)/vender"` → PASS.
- [ ] **Step 6:** Commit: `feat(ventas): un producto sin costo no se vende`.

### Task 7: El mostrador avisa antes de cobrar

**Files:**
- Modify: `lib/ventas/buscar.ts`, `app/(app)/vender/punto-de-venta.tsx`
- Test: `test/buscar-por-imei.test.ts` (o el test existente de `buscarArticulosVendibles`), `app/(app)/vender/punto-de-venta.test.tsx`

**Interfaces:**
- Consumes: `ultimosCostos` (Task 3).
- Produces: `ArticuloVendible` suma `sinCosto: boolean` — `true` sólo para un `PRODUCTO` sin costo conocido; siempre `false` para un servicio.

- [ ] **Step 1: Tests que fallan:**
  - `buscarArticulosVendibles` devuelve `sinCosto: true` para un producto sin costo, `false` después de `cargarCosto`, y `false` para un servicio; también por el camino de búsqueda por IMEI.
  - `punto-de-venta.test.tsx`: una fila con `sinCosto: true` muestra el texto "sin costo", su botón está `disabled`, y `agregar` no la suma al carrito (cubre el escaneo por código, que no pasa por el botón); una fila con `sinCosto: false` se comporta como hoy.
- [ ] **Step 2:** `npx vitest run test/buscar-por-imei.test.ts "app/(app)/vender/punto-de-venta.test.tsx"` → FAIL.
- [ ] **Step 3:** En `buscar.ts`, una sola llamada a `ultimosCostos(db, ids)` con los ids del resultado, al final de cada camino, y `sinCosto` al armar la fila. En `punto-de-venta.tsx`: la fila deshabilitada con el rótulo "sin costo · no se puede vender", y `agregar()` que corta con un aviso (`toast`, como los demás avisos de la pantalla) cuando `a.sinCosto`. El rótulo se muestra a todos, tenga o no `COSTOS`: no revela ningún monto. Si el usuario tiene `COSTOS`, el aviso linkea a `/inventario/<id>`.
- [ ] **Step 4:** mismos tests → PASS.
- [ ] **Step 5:** Commit: `feat(vender): el buscador marca lo que no tiene costo`.

### Task 8: Filtro "Sin costo" en el inventario

**Files:**
- Modify: `app/(app)/inventario/consulta.ts`, `app/(app)/inventario/page.tsx`, `app/(app)/dashboard/page.tsx`
- Test: `app/(app)/inventario/page.test.tsx`, y el test existente del dashboard que cubre `pieDelCostoDelStock`

**Interfaces:**
- Produces: `FiltrosActivos` suma `sinCosto: boolean`; query param `?costo=sin`; `hrefListado` lo conserva.

- [ ] **Step 1: Tests que fallan:**
  - `hrefListado({ …, sinCosto: true })` incluye `costo=sin`; con `false` no lo incluye; cambiar de página lo conserva.
  - con `?costo=sin` el listado trae sólo productos sin costo: no trae servicios, ni un producto con `COSTO` cargado.
  - sin el permiso `COSTOS`, el control del filtro no se renderiza y el param se ignora.
  - en el dashboard, cuando `sinCosto > 0` el pie "N artículos sin costo" es un link a `/inventario?costo=sin`.
- [ ] **Step 2:** `npx vitest run "app/(app)/inventario/page.test.tsx" "app/(app)/dashboard"` → FAIL.
- [ ] **Step 3:** El `where` del listado suma, con el filtro activo, `tipo: 'PRODUCTO'` y `movimientos: { none: { costoUnitario: { not: null } } }` (la relación `Articulo.movimientos`). El control es un chip junto a las tabs de Tipo. Nota: el contador del dashboard cuenta sólo productos con stock > 0 y el filtro lista todos los sin costo, porque el bloqueo los alcanza a todos; dejarlo dicho en un comentario junto al link.
- [ ] **Step 4:** mismos tests → PASS.
- [ ] **Step 5:** Commit: `feat(inventario): filtro de productos sin costo`.

### Task 9: El conteo previo al deploy, y la documentación

**Files:**
- Create: `scripts/contar-sin-costo.sql`
- Modify: `docs/contexto/proximos-pasos.md`, `docs/contexto/riesgos-y-decisiones-abiertas.md`, `docs/schema.md`, `docs/pantallas.md`, `docs/runbook-stacks.md` (sólo si es donde se listan las consultas operativas)
- Test: `test/inventario.test.ts`

- [ ] **Step 1: Test que falla:** `it('contar-sin-costo.sql cuenta por tenant')`: lee el archivo, lo corre como owner contra la base efímera con dos tenants (uno con 2 productos activos sin costo, 1 con costo, 1 servicio y 1 producto sin costo dado de baja; otro sin productos sin costo) y espera una fila `{ subdominio, sin_costo: 2, con_stock: <los que tienen stock > 0> }` para el primero y ninguna para el segundo.
- [ ] **Step 2:** `npx vitest run test/inventario.test.ts` → FAIL (no existe el archivo).
- [ ] **Step 3:** Escribir la consulta: un `SELECT` de sólo lectura, sin `SET` ni escrituras, por tenant, de `PRODUCTO` con `desactivado_en IS NULL` y sin movimiento con `costo_unitario IS NOT NULL`, con las columnas `subdominio`, `sin_costo`, `con_stock`. Encabezado con cómo correrla contra prod (lo corre el dueño, no el implementador).
- [ ] **Step 4:** mismo test → PASS.
- [ ] **Step 5: Documentación.**
  - `proximos-pasos.md`: la entrada del ciclo (el pedido, las cinco decisiones, lo que quedó afuera, y que la verificación manual va después del merge porque `arandano-dev` monta `/root/arandano`). Tachar la salida pendiente del ciclo de permisos ("que el dueño complete el costo después").
  - `riesgos-y-decisiones-abiertas.md`: el costo ya no es "puerta de una sola dirección"; sigue siendo uno por artículo.
  - `docs/schema.md` y `docs/pantallas.md`: el motivo `COSTO`, la ficha, el filtro, el bloqueo del mostrador.
  - En el spec `2026-08-28-categoria-en-la-ficha-design.md`, una línea en *La deuda del costo* apuntando a este ciclo.
- [ ] **Step 6:** `npm test` completo → PASS. `npx tsc --noEmit` → limpio. Commit: `docs: el ciclo del costo tardío, y el conteo previo al deploy`.
- [ ] **Step 7: Alto.** Review de la rama entera y merge. Antes de deployar: el dueño corre `scripts/contar-sin-costo.sql` contra prod y decide con ese número (avisar a cada local, o cargar costos antes). Después del deploy, en el canario: ingresar sin costo, ver el bloqueo en `/vender`, cargar el costo desde la ficha, vender.
