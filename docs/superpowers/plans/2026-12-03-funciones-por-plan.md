# Funciones por plan — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que cada local vea y use lo que incluye su plan (más sus excepciones), con la lista en la base y cambiable sin deploy.

**Architecture:** un catálogo de funciones en la base (`funciones`), los valores de cada plan como filas con vigencia (`funciones_de_plan`, mismo patrón que `precios_de_plan`) y excepciones por local (`excepciones_de_funcion`). Un módulo `lib/planes/` resuelve "¿este local tiene X? / ¿cuánto X?" en un solo viaje a la base, y cada pantalla y acción pregunta ahí. La página de precios se deriva del mismo catálogo.

**Tech Stack:** Next.js 16 App Router, Prisma 7 (cliente en `./generated/prisma`), Postgres con RLS (`arandano_owner` / `arandano_app`), vitest contra Postgres efímero (un solo vitest a la vez), tsx para scripts.

**Spec:** `docs/superpowers/specs/2026-12-03-funciones-por-plan-design.md` — leerlo entero antes de empezar; las decisiones 1–12 son vinculantes.

## Global Constraints

- Migración **aditiva** (expand/contract); nada se borra ni se renombra.
- Las tablas de catálogo y de valores son globales: `arandano_app` sólo lee (`REVOKE INSERT, UPDATE, DELETE` en `scripts/setup-db-roles.sh`, como `planes_comerciales`). Las excepciones también: **un local no puede escribirse su propia excepción**; la app sólo lee las suyas (RLS por `tenant_id`).
- Las filas de `funciones_de_plan` **no se editan ni se borran**; un cambio es una fila nueva con `vigente_desde`.
- **Un recorte** (valor menor que el vigente; para un interruptor, sí → no; `NULL` = ilimitado cuenta como el mayor) exige `vigente_desde >= anunciado_en + 30 días`, salvo `carga_inicial`. Dar algo puede regir desde ya. Lo hace cumplir la base (trigger), no sólo el comando.
- Orden de resolución (decisión 3): exento (`acceso_hasta IS NULL`) → todo, ilimitado; excepción vigente → gana; plan del local (`tenants.plan_id`, se conserva tras la baja) → su fila vigente; sin plan y no exento → **PROFESIONAL**.
- **Falla cerrado**: si falta la fila de una función para un plan, un interruptor da "no" y una cantidad da 0. Nunca un `undefined` leído como "sí".
- El bloqueo vale en el servidor (acciones, webhook), no sólo en la UI.
- Lo bloqueado se ve, no se esconde: "Disponible en <plan más barato que la incluye>" con link a `/suscripcion`.
- Por encima del límite: lo existente sigue andando; se bloquea crear/reactivar (usuarios) y crear cosas nuevas (interruptores). Lo hecho se sigue viendo.
- Usuarios: cuentan todos los activos, **dueño incluido**; los desactivados no.
- Bot apagado: no responde ni manda; **los entrantes se siguen guardando**; las conversaciones se siguen viendo.
- ARCA apagado: no emite; la configuración se ve pero no se puede iniciar ni cambiar.
- `BOT_HABILITADO_EN` y `FACTURACION_APAGADA` siguen como están: la función se suma, no los reemplaza.
- Comentarios y textos en castellano rioplatense, con el porqué, como el resto del repo.
- Commits terminan con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

### Catálogo y valores iniciales (exactos)

| clave | tipo | rótulo en precios | orden | BASICO | NEGOCIO | PROFESIONAL |
|---|---|---|---|---|---|---|
| `usuarios` | CANTIDAD | `{n} usuarios` | 10 | 3 | 5 | 15 |
| `ventas_stock_caja` | INTERRUPTOR | `Ventas, stock y caja` | 20 | sí | sí | sí |
| `catalogo_publico` | INTERRUPTOR | `Catálogo público` | 30 | sí | sí | sí |
| `bot` | INTERRUPTOR | `Bot de WhatsApp` | 40 | no | sí | sí |
| `reportes` | INTERRUPTOR | `Reportes` | 50 | no | sí | sí |
| `arca` | INTERRUPTOR | `Facturación ARCA` | 60 | no | no | sí |

Todas como `carga_inicial = true`. Representación: `valor integer NULL`; interruptor 0/1, cantidad ≥ 0, `NULL` = ilimitado (sólo cantidades).

## Review Focus

1. **Falta la fila de una función para un plan** → falla cerrado (no / 0), y un test de base asegura que la carga inicial cubre plan × función completo. (Task 1, Task 2)
2. **Dos altas de usuario simultáneas con el local en 4 de 5** → entra una sola; el conteo y el insert van en la misma transacción con el tenant bloqueado. (Task 4)
3. **Recorte con fecha futura** → no rige antes de la fecha y el dueño ve el aviso; una suba de límite rige en el acto. (Task 1, Task 2, Task 6)
4. **Local exento** (MundoPCell, Waffles Pro, canario de stage) → nunca bloqueado, y no paga la consulta. El barrido de `scripts/smoke.sh` sigue en 200. (Task 2, Task 5)
5. **Bot apagado con mensajes entrando** → se guardan y no se responde. (Task 5)

---

### Task 1: Catálogo, valores y excepciones en la base

**Files:**
- Create: `prisma/migrations/20261203120000_funciones_por_plan/migration.sql`
- Modify: `prisma/schema.prisma` (modelos `Funcion`, `FuncionDePlan`, `ExcepcionDeFuncion`; enum `TipoFuncion { INTERRUPTOR CANTIDAD }`; relaciones en `PlanComercial` y `Tenant`)
- Modify: `scripts/setup-db-roles.sh` (REVOKE de escritura para `arandano_app` en las tres tablas; SELECT sí)
- Test: `prisma/funciones-por-plan.test.ts` (o donde viven los tests de migraciones; seguir el patrón de los de `20261202120000_suscripcion`)

**Interfaces:**
- Produces: tablas `funciones (clave text PK, tipo tipo_funcion, rotulo text, orden int)`, `funciones_de_plan (id, plan_id FK, funcion FK → funciones.clave, valor int NULL, anunciado_en, vigente_desde, carga_inicial bool)`, `excepciones_de_funcion (id, tenant_id FK CASCADE, funcion FK, valor int NULL, creada_en, quitada_en NULL)` con único parcial `(tenant_id, funcion) WHERE quitada_en IS NULL`. RLS de tenant en `excepciones_de_funcion` (SELECT). Trigger `validar_valor_de_funcion` en las dos tablas de valores; trigger de aviso de recorte en `funciones_de_plan`; único parcial de una sola carga inicial por (plan, función).

- [ ] **Step 1: tests que fallan**
  - `la carga inicial cubre cada plan × cada función con los valores de la tabla` (compara contra la tabla de Global Constraints).
  - `una función inexistente se rechaza` (FK: insertar `funcion = 'arka'` falla).
  - `un interruptor sólo acepta 0 o 1, y no NULL`; `una cantidad acepta ≥ 0 o NULL, no negativos`.
  - `un recorte con menos de 30 días de aviso se rechaza; con 30 entra` (NEGOCIO usuarios 5 → 3).
  - `subir un límite o prender una función puede regir desde ya` (NEGOCIO usuarios 5 → 8, `vigente_desde = anunciado_en`).
  - `NULL (ilimitado) → número es un recorte` y `número → NULL no lo es`.
  - `una segunda carga inicial para el mismo plan y función se rechaza`.
  - `arandano_app no puede escribir en ninguna de las tres tablas` y `sólo lee las excepciones de su tenant`.
- [ ] **Step 2:** correr y verificar que fallan (`npx vitest run prisma/funciones-por-plan.test.ts`).
- [ ] **Step 3:** schema + migración (DDL, triggers, RLS, seed) + `setup-db-roles.sh`. El trigger de recorte compara con la fila vigente en `NEW.vigente_desde` del mismo plan y función.
- [ ] **Step 4:** `npx prisma generate`, migrar dev (`MIGRATE_DATABASE_URL` con `@100.64.81.63:5433`), `scripts/setup-db-roles.sh --con-createdb`, tests en verde.
- [ ] **Step 5:** commit `feat(planes): catálogo de funciones por plan en la base`.

### Task 2: Resolver las funciones de un local

**Files:**
- Create: `lib/planes/funciones.ts`, `lib/planes/funciones.test.ts`
- Create: `lib/planes/del-request.ts` (envoltorio con `cache()` de React para el request actual)

**Interfaces:**
- Consumes: tablas de Task 1; `TenantResuelto` de `lib/tenant/resolver.ts`.
- Produces:
  ```ts
  export const INTERRUPTORES = ['ventas_stock_caja', 'catalogo_publico', 'bot', 'reportes', 'arca'] as const
  export const CANTIDADES = ['usuarios'] as const
  export type Interruptor = (typeof INTERRUPTORES)[number]
  export type Cantidad = (typeof CANTIDADES)[number]
  export type FuncionesDelLocal = {
    tiene(f: Interruptor): boolean
    limite(f: Cantidad): number | null          // null = ilimitado
    disponibleEn(f: Interruptor): string | null // nombre del plan activo más barato que la tiene
    recortes: { funcion: Interruptor | Cantidad; rotulo: string; valor: number | null; desde: Date }[]
  }
  export async function funcionesDelLocal(tenant: Pick<TenantResuelto, 'id' | 'accesoHasta' | 'planId'>, ahora: Date): Promise<FuncionesDelLocal>
  export function resolver(entrada: { exento: boolean; valoresDelPlan: Map<string, number | null>; excepciones: Map<string, number | null> }): Pick<FuncionesDelLocal, 'tiene' | 'limite'>  // pura
  ```
  `del-request.ts`: `export const funcionesDelRequest: (tenant, ahora?) => Promise<FuncionesDelLocal>` memorizado por request.

- [ ] **Step 1: tests que fallan** (la pura y la que va a la base):
  - `exento: tiene todo e ilimitado, sin consultar la base` (espiar `prismaParaTenant`/`pool`: cero llamadas).
  - `la excepción le gana al plan, para arriba y para abajo` (NEGOCIO + `usuarios 20` → 20; PROFESIONAL + `arca 0` → false).
  - `una excepción quitada no cuenta`.
  - `sin plan y no exento usa PROFESIONAL` (trial).
  - `falta la fila de una función: interruptor false, cantidad 0`.
  - `un recorte con fecha futura no rige hoy y aparece en recortes; rige desde su fecha`.
  - `disponibleEn('arca')` en un BASICO es `'Profesional'`; `disponibleEn('bot')` es `'Negocio'`.
  - `un solo viaje a la base por llamada` (contar queries).
  - `un test de paridad: INTERRUPTORES ∪ CANTIDADES es exactamente lo que hay en la tabla funciones` (así una función nueva sin migración, o al revés, falla en CI).
- [ ] **Step 2:** verificar que fallan.
- [ ] **Step 3:** implementar. La consulta trae, en una sola query por `prismaParaTenant(tenant.id)`, las filas vigentes del plan efectivo (las de `vigente_desde <= ahora` más recientes por función), los recortes futuros y las excepciones activas.
- [ ] **Step 4:** tests en verde.
- [ ] **Step 5:** commit `feat(planes): resolver qué funciones tiene un local`.

### Task 3: Comandos `planes:funcion` y `planes:excepcion`

**Files:**
- Create: `scripts/funcion-de-plan.mts`, `scripts/funcion-de-plan.test.ts`, `scripts/excepcion-de-funcion.mts`, `scripts/excepcion-de-funcion.test.ts`
- Modify: `package.json` (`"planes:funcion": "tsx scripts/funcion-de-plan.mts"`, `"planes:excepcion": "tsx scripts/excepcion-de-funcion.mts"`)

**Interfaces:**
- Consumes: tablas de Task 1. Corren como owner con `MIGRATE_DATABASE_URL`, igual que `scripts/precio-de-plan.mts` (copiar su forma: `parsearArgumentos` exportada y testeada, main que valida variables).
- Produces (CLI):
  - `planes:funcion <BASICO|NEGOCIO|PROFESIONAL> <función> <valor> [--desde AAAA-MM-DD] [--aplicar]`
  - `planes:excepcion <subdominio> <función> <valor> [--aplicar]` y `planes:excepcion <subdominio> <función> --quitar [--aplicar]`
  - `<valor>`: `si` / `no` para interruptores; entero ≥ 0 o `ilimitado` para cantidades.
  - Sin `--aplicar` no escribe: imprime qué cambiaría y **cuántos locales afecta** (los que tienen ese plan efectivo y no son exentos ni tienen excepción para esa función). Con `--aplicar` escribe.

- [ ] **Step 1: tests que fallan:** parseo (función desconocida, `si` en una cantidad, `-1`, `ilimitado` en un interruptor → error que nombra el problema); un recorte sin `--desde` o con menos de 30 días → error que dice la fecha mínima; sin `--aplicar` no escribe nada; con `--aplicar` inserta la fila; `--quitar` marca `quitada_en`; excepción para un subdominio inexistente → error.
- [ ] **Step 2:** verificar que fallan. **Step 3:** implementar. **Step 4:** verde.
- [ ] **Step 5:** commit `feat(planes): comandos para cambiar funciones y excepciones`.

### Task 4: Límite de usuarios

**Files:**
- Modify: `lib/usuarios/administrar.ts` (`crearEmpleado`, `reactivar`), `lib/usuarios/errores.ts` (código nuevo `LIMITE_DEL_PLAN`), `app/(app)/usuarios/acciones.ts`, `app/(app)/usuarios/page.tsx` (contador "4 de 5 usuarios" y el aviso cuando está en el límite)
- Test: `lib/usuarios/administrar.test.ts`, `app/(app)/usuarios/page.test.tsx`

**Interfaces:**
- Consumes: `funcionesDelRequest` (Task 2).
- Produces: `EntradaCrearEmpleado` y la entrada de `reactivar` ganan `limiteDeUsuarios: number | null`. Las acciones lo pasan desde `funcionesDelRequest(...).limite('usuarios')`.

- [ ] **Step 1: tests que fallan:**
  - `con 5 activos de 5 (dueño incluido), crear el sexto falla con LIMITE_DEL_PLAN y no inserta`.
  - `los desactivados no cuentan`.
  - `reactivar con el local en el límite falla igual que crear`.
  - `null (ilimitado) no limita`.
  - `por encima del límite (10 de 5) nadie pierde el acceso: los 10 siguen activos`.
  - `dos altas simultáneas con 4 de 5: entra una sola` (conteo + insert en la misma transacción, `SELECT … FOR UPDATE` sobre la fila del tenant).
  - La página muestra `4 de 5 usuarios`, y en el límite el mensaje con "Disponible en <plan>" que lleva a `/suscripcion` (si hay un plan con más; si no, sólo el límite).
  - Mensaje de `LIMITE_DEL_PLAN`: `Tu plan permite {n} usuarios. Para sumar más, cambiá de plan.`
- [ ] **Step 2–4:** fallan → implementar → verde.
- [ ] **Step 5:** commit `feat(planes): límite de usuarios por plan`.

### Task 5: Bot, ARCA y reportes; navegación y bloqueo

**Files:**
- Create: `components/bloqueo-de-plan.tsx` (+ test): el aviso "Disponible en <plan>" con link a `/suscripcion`, dentro del sistema de diseño (`docs/sistema-de-diseno.md`).
- Modify: `components/navegacion.tsx` (campo `funcion?: Interruptor` en los ítems: `/bot` → `bot`, `/dashboard` → `reportes`, `/facturacion` → `arca`; un ítem bloqueado se dibuja con candado y sigue llevando a su página, que muestra el bloqueo) y quien la alimenta (`components/shell/sidebar-arandano.tsx` / `app/(app)/layout.tsx`).
- Modify: `app/api/whatsapp/webhook/route.ts` y `lib/bot/procesar.ts`: sin `bot`, el entrante se guarda igual y no se genera ni se manda respuesta.
- Modify: `app/(app)/bot/page.tsx` y `acciones.ts`: sin `bot`, la página muestra `BloqueoDePlan` y las conversaciones en sólo lectura; las acciones que cambian algo (`generarEnlaceDeConexion`, `confirmarNumeroDelLocal`, `guardarInformacionDelLocal`, `cambiarModoDelBot`, `agregar/quitarNumeroDePruebaDelLocal`) rechazan. `desconectarNumero` sigue permitido (sacar algo nunca se bloquea).
- Modify: `app/(app)/facturacion/page.tsx` y `acciones.ts`: sin `arca`, configuración visible y `BloqueoDePlan`; `guardar`, `yaDelegue`, `verificar` rechazan. Agregar en `lib/facturacion/puerto.ts` un comentario: la emisión, cuando exista, pregunta `tiene('arca')`.
- Modify: `app/(app)/dashboard/page.tsx`: sin `reportes`, `BloqueoDePlan` en lugar de los paneles.
- Tests junto a cada archivo.

**Interfaces:**
- Consumes: `funcionesDelRequest`, `FuncionesDelLocal.disponibleEn` (Task 2).
- Produces: `export function BloqueoDePlan(props: { plan: string | null; que: string }): JSX.Element`.

- [ ] **Step 1: tests que fallan:** por cada una de las tres funciones, con y sin la función: el ítem de navegación (candado sí/no), la página (bloqueo vs contenido), y cada acción que cambia algo rechaza en el servidor. Webhook: `sin bot, el mensaje entrante queda guardado y no se llama al agente ni a Kapso`. Exento: todo visible y sin candado.
- [ ] **Step 2–4:** fallan → implementar → verde. Correr también `scripts/smoke.sh` contra dev o confirmar que el canario de stage es exento (lo es: `acceso_hasta` NULL), así el barrido sigue en 200.
- [ ] **Step 5:** commit `feat(planes): bot, ARCA y reportes según el plan`.

### Task 6: Aviso de recorte al dueño

**Files:**
- Modify: `lib/suscripcion/avisos.ts` (variante `{ tipo: 'recorte'; rotulo: string; valor: number | null; desde: Date }`), quien llama a `avisosDeCobro` y el componente que dibuja los avisos.
- Test: `lib/suscripcion/avisos.test.ts` y el del componente.

**Interfaces:**
- Consumes: `FuncionesDelLocal.recortes` (Task 2), pasado a `avisosDeCobro` como `recortes`.

- [ ] **Step 1: tests que fallan:** `un recorte futuro del plan del local avisa sólo al DUENO`; `un exento no ve recortes`; `una excepción del local para esa función tapa el aviso` (el recorte no lo alcanza); copy: interruptor → `Desde el {fecha}, tu plan deja de incluir {rotulo}.`; cantidad → `Desde el {fecha}, tu plan pasa a {n} {rotulo sin número}.` (para `usuarios`: `pasa a 3 usuarios`).
- [ ] **Step 2–4:** fallan → implementar → verde.
- [ ] **Step 5:** commit `feat(planes): avisar al dueño de un recorte de su plan`.

### Task 7: La página de precios sale de la base

**Files:**
- Modify: `app/sitio/datos.ts` (`Plan.incluye` deja de escribirse a mano para BASICO/NEGOCIO/PROFESIONAL; quedan a mano `nombre`, `clave`, `periodo`, `detalle`, `accion`, `destacado`, la tarjeta Premium entera), `app/sitio/secciones.tsx` (`Planes` recibe también lo que incluye cada plan), la página que hoy lee `precios_de_plan`.
- Create: `lib/planes/para-precios.ts` (+ test).
- Test: los de `app/sitio`.

**Interfaces:**
- Produces: `export async function incluyeDePlanes(ahora: Date): Promise<Partial<Record<ClavePlan, string[]>>>`. La escalera es acumulativa: cada plan lista sus cantidades, después `Todo lo del <plan anterior>` (desde el segundo), después los interruptores que el anterior no tenía; orden por `funciones.orden`.

- [ ] **Step 1: tests que fallan** con los valores iniciales:
  - BASICO → `['3 usuarios', 'Ventas, stock y caja', 'Catálogo público']`
  - NEGOCIO → `['5 usuarios', 'Todo lo del Básico', 'Bot de WhatsApp', 'Reportes']`
  - PROFESIONAL → `['15 usuarios', 'Todo lo del Negocio', 'Facturación ARCA']`
  - un recorte futuro no cambia la página antes de su fecha; `ilimitado` se escribe `Usuarios ilimitados`.
  - la página ya no dice `sucursal`, `Seguimiento de ventas frías` ni `Pedido de reseñas`.
- [ ] **Step 2–4:** fallan → implementar → verde. Actualizar el comentario de `PLANES` en `datos.ts` (qué se movió y por qué).
- [ ] **Step 5:** commit `feat(planes): la página de precios lista lo que da la base`.

### Task 8: Documentación

**Files:**
- Modify: `docs/runbook-stacks.md` (sección nueva: cómo cambiar una función, un límite o una excepción; el aviso de 30 días de los recortes; cómo agregar una función nueva — migración que inserta en `funciones` y sus filas, más el código que la bloquea, más la constante en `lib/planes/funciones.ts`)
- Modify: `docs/contexto/proximos-pasos.md` (entrada del ciclo con decisiones y lo descartado; pendiente 3 resuelto; agregar "precio a medida" como pendiente propio)
- Modify: `docs/schema.md` si lista tablas.

- [ ] **Step 1:** escribir. **Step 2:** `npm run lint`, `npx tsc --noEmit`, suite completa (`npx vitest run`). **Step 3:** commit `docs(planes): runbook y contexto de funciones por plan`.
