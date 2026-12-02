# Suscripción del plan con Mercado Pago — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que cada local pague su plan mensual a Arándano con una suscripción de Mercado Pago, con trial de 5 días, 10 días de gracia, suspensión automática y subas de precio anunciadas con 30 días.

**Architecture:** El acceso del local es una fecha (`tenants.acceso_hasta`) que los cobros aprobados extienden; el estado efectivo (`normal | gracia | suspendido_por_pago | suspendido`) se deriva de esa fecha en la resolución de tenant, sin jobs. Mercado Pago se habla por HTTP directo desde un único archivo detrás de `PuertoMercadoPago`; el webhook único del ápex resuelve el local por el id de la suscripción con una función `SECURITY DEFINER`.

**Tech Stack:** Next.js 16 App Router, TypeScript, Prisma 7 + Postgres con RLS, vitest con Postgres efímero, `tsx` para los comandos operativos, systemd timers en el host.

**Spec:** `docs/superpowers/specs/2026-12-02-suscripcion-mercado-pago-design.md` — leerlo antes de cualquier task. Las decisiones se citan por número (*decisión N*).

## Global Constraints

- Gracia: **10 días**. Trial: **5 días**. Aviso de suba: **30 días**. Extensión provisoria tras autorizar: **48 h**. `end_date` cuando hay `start_date`: **+10 años**. Todas como constantes exportadas de `lib/suscripcion/acceso.ts`, nunca literales sueltos.
- Precios iniciales (ARS, IVA incluido): Básico **24900**, Negocio **44900**, Profesional **79900**. Premium no existe en las tablas.
- Todo cambio de schema es **aditivo** (expand/contract). `resolver_tenant(text)` no se toca: se agrega una función nueva y la vieja se dropea en un deploy posterior.
- Sólo `lib/suscripcion/mercadopago.ts` conoce `api.mercadopago.com`. No se instala el SDK `mercadopago`.
- Webhook: todo rechazo es **404 genérico**; nunca se usa el cuerpo de la notificación como dato, siempre se vuelve a pedir el recurso a Mercado Pago.
- Estados de Mercado Pago: aceptar `canceled` y `cancelled` como el mismo.
- Copy de UI en castellano rioplatense, siguiendo `docs/sistema-de-diseno.md` y componentes de `components/ui/` (shadcn).
- Tests: un solo vitest a la vez (el Postgres efímero tiene nombre fijo). Branch en worktree aparte (`docs/contexto/entorno-y-deploy.md`, *El ciclo de una feature*).
- Commits terminan con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Un dueño que autoriza dos `init_point`** (uno abandonado y uno nuevo): nunca dos débitos vivos. Task 7 lo prueba con la cancelación previa y su falla.
2. **Notificaciones repetidas o desordenadas** (el cobro llega antes que el `authorized` de la suscripción, o el mismo cobro dos veces): `acceso_hasta` nunca retrocede y el cobro se registra una vez. Task 6.
3. **Empleado de un local suspendido por pago que llama un server action directo** (sin pasar por la pantalla): tiene que rebotar. Task 4, en `exigirSesion`.
4. **Mercado Pago caído al suscribir, cambiar de plan o aplicar una suba**: la base no cambia y se reintenta (al día siguiente en el caso del timer). Tasks 7 y 9.
5. **Una suscripción que Arándano no creó** (otra integración en la misma cuenta personal de Mercado Pago, que el dueño usa para otras cosas): se ignora con 200, sin error ni tenant. Task 6.

---

### Task 1: El acceso como función pura

**Files:**
- Create: `lib/suscripcion/acceso.ts`
- Test: `lib/suscripcion/acceso.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const DIAS_DE_GRACIA = 10
  export const DIAS_DE_TRIAL = 5
  export const DIAS_DE_AVISO_DE_PRECIO = 30
  export const HORAS_DE_ACCESO_PROVISORIO = 48
  export const ANIOS_DE_HORIZONTE = 10
  export type Acceso = 'normal' | 'gracia' | 'suspendido_por_pago' | 'suspendido'
  export type EstadoTenant = 'TRIAL' | 'ACTIVO' | 'SUSPENDIDO'
  export function accesoEfectivo(t: { estado: EstadoTenant; accesoHasta: Date | null }, ahora: Date): Acceso
  export function finDeGracia(accesoHasta: Date): Date
  /** Nunca retrocede: max(actual, propuesto). null (exento) se queda null. */
  export function extenderAcceso(actual: Date | null, propuesto: Date): Date | null
  /** next_payment_date si viene; si no, fechaDebito + 1 mes calendario. */
  export function accesoTrasCobro(e: { fechaDebito: Date; proximoDebito: Date | null }): Date
  ```

- [ ] **Step 1: Tests** en `acceso.test.ts`, con `const T0 = new Date('2026-12-10T12:00:00Z')`:
  - `estado: 'SUSPENDIDO'` → `'suspendido'` con cualquier `accesoHasta`, incluso `null` y futuro.
  - `accesoHasta: null` → `'normal'`.
  - `ahora` 1 ms antes de `accesoHasta` → `'normal'`; exactamente `accesoHasta` → `'gracia'`; `accesoHasta + 10 días − 1 ms` → `'gracia'`; `accesoHasta + 10 días` → `'suspendido_por_pago'`.
  - `extenderAcceso(T0, T0 − 1 día)` → `T0`; `extenderAcceso(T0, T0 + 1 día)` → `T0 + 1 día`; `extenderAcceso(null, T0)` → `null`.
  - `accesoTrasCobro({ fechaDebito: 2026-01-31, proximoDebito: null })` → `2026-02-28` (fin de mes, no 3 de marzo); con `proximoDebito` dado, lo devuelve tal cual.
- [ ] **Step 2:** `npx vitest run lib/suscripcion/acceso.test.ts` → FAIL (módulo inexistente).
- [ ] **Step 3:** Implementar. Sin dependencias; aritmética de fechas en UTC.
- [ ] **Step 4:** Mismo comando → PASS.
- [ ] **Step 5:** Commit `feat(suscripcion): el acceso del local como función pura`.

---

### Task 2: La firma del webhook

**Files:**
- Create: `lib/suscripcion/firma.ts`
- Test: `lib/suscripcion/firma.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function firmaMercadoPagoValida(e: {
    xSignature: string | null
    xRequestId: string | null
    dataId: string | null
    secreto: string
    ahora: Date
    toleranciaSegundos?: number // default 600
  }): boolean
  ```

Algoritmo (spec, *Lo que se verificó*): parsear `ts=…,v1=…` del header (orden libre, espacios tolerados); manifiesto `id:<dataId en minúsculas>;request-id:<xRequestId>;ts:<ts>;`, omitiendo el segmento cuyo valor falte; HMAC-SHA256 hex con `secreto`; comparar con `timingSafeEqual` (largo distinto → `false`, sin tirar). `ts` en **segundos**; si tiene 13 dígitos, interpretarlo como milisegundos (la doc es ambigua).

- [ ] **Step 1: Tests.** Un helper del test firma con `createHmac` para armar casos:
  - Header válido → `true`.
  - Mismo header con `v1` alterado en un carácter → `false`.
  - `dataId: 'ABC123'` firmado como `'abc123'` → `true`.
  - Sin `xRequestId`, firmado con manifiesto `id:…;ts:…;` → `true`.
  - `xSignature: null`, `'basura'`, `'ts=1'` (sin v1) → `false`.
  - `ts` de hace 601 s → `false`; de hace 599 s → `true`.
  - `secreto` distinto → `false`.
- [ ] **Step 2:** `npx vitest run lib/suscripcion/firma.test.ts` → FAIL.
- [ ] **Step 3:** Implementar con `node:crypto`.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(suscripcion): verificación de x-signature`.

---

### Task 3: Schema, migración, funciones y privilegios

**Files:**
- Modify: `prisma/schema.prisma` (modelo `Tenant`; modelos y enums nuevos)
- Create: `prisma/migrations/20261202120000_suscripcion/migration.sql`
- Modify: `scripts/setup-db-roles.sh` (grants por nombre, revokes)
- Modify: `lib/tenant/prisma.ts` (`MODELOS_CON_TENANT` suma `Suscripcion`, `CobroDeSuscripcion`)
- Modify: `test/rls-cobertura.test.ts` (`SIN_TENANT_ID` suma las dos tablas globales con su razón)
- Test: `test/suscripcion-schema.test.ts`

**Interfaces:**
- Produces (Prisma, `@@map` en snake_case plural como el resto):
  - `enum ClavePlan { BASICO NEGOCIO PROFESIONAL }` → `clave_plan`
  - `model PlanComercial` → `planes_comerciales`: `id`, `clave ClavePlan @unique`, `nombre`, `orden Int`, `activo Boolean @default(true)`.
  - `model PrecioDePlan` → `precios_de_plan`: `id`, `planId`, `monto Decimal(12,2)`, `anunciadoEn`, `vigenteDesde`, `cargaInicial Boolean @default(false)`.
  - `Tenant` suma `accesoHasta DateTime? @map("acceso_hasta") @db.Timestamptz(3)` y `planId String?` (FK a `PlanComercial`).
  - `model Suscripcion` → `suscripciones`: `id`, `tenantId`, `planId`, `mpPreapprovalId String @unique`, `estadoMp String`, `montoEnMp Decimal(12,2)`, `payerEmail`, `creadaEn`, `canceladaEn DateTime?`.
  - `model CobroDeSuscripcion` → `cobros_de_suscripcion`: `id`, `tenantId`, `suscripcionId`, `planId`, `mpAuthorizedPaymentId String @unique`, `mpPaymentId String?`, `monto Decimal(12,2)`, `estado String`, `fechaDebito`, `creadoEn`.
  - Funciones SQL (todas `STABLE SECURITY DEFINER SET search_path = public, pg_temp`, con `REVOKE ALL … FROM PUBLIC`, igual que `resolver_tenant`):
    - `resolver_tenant_acceso(p_subdominio text) RETURNS TABLE (id uuid, nombre text, estado estado_tenant, acceso_hasta timestamptz, plan_id uuid)`
    - `tenant_de_preapproval(p_preapproval_id text) RETURNS uuid` — busca en `suscripciones` **sin filtrar canceladas**.
    - `hay_locales_con_cobro() RETURNS boolean` — `EXISTS (SELECT 1 FROM tenants WHERE acceso_hasta IS NOT NULL AND estado <> 'SUSPENDIDO')`.

SQL a mano en la migración, además de lo que genera Prisma:
- `CHECK (carga_inicial OR vigente_desde >= anunciado_en + interval '30 days')` en `precios_de_plan`, y `UNIQUE (plan_id) WHERE carga_inicial`.
- `CREATE UNIQUE INDEX … ON suscripciones (tenant_id) WHERE cancelada_en IS NULL`.
- RLS + policy `tenant_aislamiento` en `suscripciones` y `cobros_de_suscripcion`, copiando el bloque de `20261201120000_configuracion_fiscal`.
- Seed: los tres planes (`orden` 1–3) y un `precios_de_plan` por plan con `carga_inicial = true`, `anunciado_en = vigente_desde = '2026-12-01T00:00:00Z'` y los montos de *Global Constraints*.
- **No** se toca `acceso_hasta` de nadie: nace `NULL` = exento (decisión 10).

En `setup-db-roles.sh`: dentro del bloque `DO` existente, un `GRANT EXECUTE` por nombre para cada una de las tres funciones, con `to_regprocedure` como `resolver_tenant`. Después del `GRANT … ON ALL TABLES`, con el patrón de `leads`: `REVOKE INSERT, UPDATE, DELETE ON planes_comerciales, precios_de_plan FROM arandano_app` y `REVOKE UPDATE, DELETE ON cobros_de_suscripcion FROM arandano_app` (tabla-libro).

- [ ] **Step 1: Tests** en `test/suscripcion-schema.test.ts` (patrón de `test/rls.test.ts`: `urlOwner()`/`urlApp()`, `crearTenant`):
  - Como owner, insertar un `precios_de_plan` no inicial con `vigente_desde = anunciado_en + 29 días` → error de CHECK; con 30 días → ok.
  - Dos `suscripciones` con `cancelada_en IS NULL` para el mismo tenant → violación de unicidad; si la primera tiene `cancelada_en`, la segunda entra.
  - Como app: `SELECT` de `precios_de_plan` → 3 filas; `INSERT` → `permission denied`; `UPDATE cobros_de_suscripcion` → `permission denied`.
  - `tenant_de_preapproval('pa-1')` devuelve el tenant para una suscripción cancelada; `'inexistente'` → `NULL`.
  - `has_function_privilege('arandano_app', 'tenant_de_preapproval(text)', 'EXECUTE')` → true; para `PUBLIC` (vía un rol nuevo sin grants) → false.
  - `hay_locales_con_cobro()` → false con todos `NULL`; true tras `UPDATE tenants SET acceso_hasta = now()` en uno.
  - `resolver_tenant_acceso` devuelve `acceso_hasta` y `plan_id`.
- [ ] **Step 2:** `npx vitest run test/suscripcion-schema.test.ts` → FAIL.
- [ ] **Step 3:** Escribir schema y migración (`npx prisma migrate dev --create-only --name suscripcion`, renombrar la carpeta a `20261202120000_suscripcion`, sumar el SQL a mano). Actualizar `setup-db-roles.sh`, `MODELOS_CON_TENANT` y `SIN_TENANT_ID` (razones: "catálogo global de planes de Arándano; la app sólo lee, escribe el owner con `npm run planes:precio`").
- [ ] **Step 4:** El test nuevo → PASS; y `npx vitest run test/rls-cobertura.test.ts test/setup-db-roles.test.ts test/schema.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(suscripcion): tablas de planes, suscripciones y cobros`.

---

### Task 4: Resolución de tenant y guardas con el acceso efectivo

**Files:**
- Modify: `lib/tenant/resolver.ts`, `lib/auth/sesion.ts`, `app/login/page.tsx:21`, `app/page.tsx:111`, `app/api/auth/[...all]/route.ts:22`, `app/manifest.ts:39`, `app/icono/[tamano]/route.tsx:35`, `app/api/whatsapp/webhook/route.ts` (línea del `SUSPENDIDO`)
- Test: `lib/auth/sesion-acceso.test.ts`; ajustar `lib/tenant/desde-request.test.ts`, `test/manifest.test.ts`, `test/icono.test.ts`, `app/api/whatsapp/webhook/route.test.ts`, `test/resolver-tenant.test.ts`

**Interfaces:**
- Consumes: `accesoEfectivo`, `Acceso` (Task 1); `resolver_tenant_acceso` (Task 3).
- Produces:
  ```ts
  // lib/tenant/resolver.ts
  export type TenantResuelto = {
    id: string; nombre: string; estado: 'TRIAL' | 'ACTIVO' | 'SUSPENDIDO'
    accesoHasta: Date | null; planId: string | null; acceso: Acceso
  }
  // lib/auth/sesion.ts
  export async function exigirDuenioParaSuscripcion(): Promise<Sesion>
  ```

Reglas (decisión 11):

| Lugar | `suspendido` (manual) | `suspendido_por_pago` |
|---|---|---|
| `sesionActual` | `null` (como hoy) | devuelve la sesión |
| `exigirSesion` (layouts y actions) | → `/login` (como hoy) | DUENO → `redirect('/suscripcion')`; EMPLEADO → `forbidden()` |
| `exigirDuenioParaSuscripcion` | `forbidden()` | deja pasar si es DUENO; EMPLEADO → `forbidden()` |
| login page y `/api/auth` | 403 (como hoy) | deja entrar |
| `app/page.tsx` | `forbidden()` | sigue a `exigirSesion` |
| manifest, ícono, webhook de WhatsApp | 404 | 404 |

Para todo lo que no sea esta tabla, `gracia` se comporta como `normal`.

- [ ] **Step 1: Tests** en `lib/auth/sesion-acceso.test.ts`, mockeando `tenantDelRequest` y `authParaTenant` como `lib/tenant/desde-request.test.ts`:
  - por pago + EMPLEADO: `exigirSesion()` llama `forbidden`.
  - por pago + DUENO: `exigirSesion()` llama `redirect('/suscripcion')`; `exigirDuenioParaSuscripcion()` devuelve la sesión.
  - manual + DUENO: `exigirDuenioParaSuscripcion()` llama `forbidden` (sin sesión, `sesionActual` da null → la función decide forbidden en vez de `/login`, porque el login también rebota).
  - gracia + EMPLEADO: `exigirSesion()` devuelve la sesión.
  - En `test/manifest.test.ts` y `test/icono.test.ts`: un caso `suspendido_por_pago` → 404.
  - En `test/resolver-tenant.test.ts`: `resolverTenant` devuelve `accesoHasta` como `Date` y `acceso` calculado.
- [ ] **Step 2:** Correr esos archivos → FAIL.
- [ ] **Step 3:** `resolverTenant` consulta `resolver_tenant_acceso` y calcula `acceso` con `new Date()`. Cada guarda de la lista mira `tenant.acceso`, no `tenant.estado`. Actualizar los mocks de `TenantResuelto` en los tests existentes (TypeScript los señala todos).
- [ ] **Step 4:** `npx vitest run lib/auth lib/tenant test/manifest.test.ts test/icono.test.ts test/resolver-tenant.test.ts test/rutas-con-guard.test.ts app/api` → PASS; `npx tsc --noEmit` → limpio.
- [ ] **Step 5:** Commit `feat(suscripcion): las guardas miran el acceso efectivo`.

---

### Task 5: El puerto de Mercado Pago y su implementación HTTP

**Files:**
- Create: `lib/suscripcion/puerto.ts`, `lib/suscripcion/mercadopago.ts`, `lib/suscripcion/configuracion.ts`
- Test: `lib/suscripcion/mercadopago.test.ts`, `test/limite-de-mercadopago.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // puerto.ts — no importa nada
  export type EstadoSuscripcionMp = 'pending' | 'authorized' | 'paused' | 'canceled'
  export type SuscripcionMp = {
    id: string; estado: EstadoSuscripcionMp; monto: number
    externalReference: string | null; proximoDebito: Date | null; initPoint: string | null
  }
  export type CobroMp = {
    id: string; preapprovalId: string; monto: number; fechaDebito: Date
    pagoId: string | null; pagoEstado: string | null // 'approved' es el único que acredita
  }
  export class ErrorDeMercadoPago extends Error { constructor(readonly status: number | null, mensaje: string) }
  export type PuertoMercadoPago = {
    crearSuscripcion(e: {
      motivo: string; monto: number; payerEmail: string; externalReference: string
      backUrl: string; inicio: Date | null // null = cobrar ya; con fecha, va start_date + end_date a ANIOS_DE_HORIZONTE
    }): Promise<SuscripcionMp>
    leerSuscripcion(id: string): Promise<SuscripcionMp>
    leerCobro(id: string): Promise<CobroMp>
    cambiarMonto(id: string, monto: number): Promise<void>
    cancelar(id: string): Promise<void>
  }
  // configuracion.ts
  export function configuracionMercadoPago(): { accessToken: string; webhookSecret: string } | null
  // mercadopago.ts
  export function puertoMercadoPago(accessToken: string, f?: typeof fetch): PuertoMercadoPago
  ```

Endpoints: `POST /preapproval` (`status: 'pending'`, `auto_recurring: { frequency: 1, frequency_type: 'months', transaction_amount, currency_id: 'ARS', start_date?, end_date? }`), `GET /preapproval/{id}`, `GET /authorized_payments/{id}`, `PUT /preapproval/{id}` con `auto_recurring.{transaction_amount, currency_id}` o con `status: 'canceled'`. `Authorization: Bearer`, `X-Idempotency-Key` aleatorio en los POST. Normaliza `cancelled` → `canceled`. Toda respuesta no 2xx o error de red → `ErrorDeMercadoPago`. `configuracionMercadoPago` devuelve `null` si falta alguna de `MP_ACCESS_TOKEN` o `MP_WEBHOOK_SECRET`.

- [ ] **Step 1: Tests.** En `mercadopago.test.ts`, con un `fetch` falso que graba requests:
  - `crearSuscripcion({ inicio: null, … })` manda `POST https://api.mercadopago.com/preapproval` con `status: 'pending'`, `transaction_amount: 79900`, `currency_id: 'ARS'`, `external_reference`, `payer_email`, `back_url`, y **sin** `start_date`.
  - Con `inicio = 2027-01-05T00:00:00Z` manda `start_date` igual y `end_date = 2037-01-05T00:00:00Z`.
  - `leerSuscripcion` con `status: 'cancelled'` → `estado: 'canceled'`.
  - `leerCobro` mapea `preapproval_id`, `debit_date`, `payment.status`.
  - Un 500 → rechaza con `ErrorDeMercadoPago` y `status: 500`; un `fetch` que tira → `ErrorDeMercadoPago` con `status: null`.
  - `test/limite-de-mercadopago.test.ts`, calcado de `test/limite-de-facturas.test.ts`: ningún archivo de `app lib components scripts modules hooks` salvo `lib/suscripcion/mercadopago.ts` contiene `api.mercadopago.com`; `package.json` no tiene la dependencia `mercadopago`.
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(suscripcion): puerto de Mercado Pago por HTTP directo`.

---

### Task 6: El webhook

**Files:**
- Create: `lib/suscripcion/notificacion.ts`, `app/api/mercadopago/route.ts`
- Test: `lib/suscripcion/notificacion.test.ts`, `app/api/mercadopago/route.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 2, 3, 5; `enTransaccionDeTenant` (`lib/tenant/transaccion.ts`); `pool` (`lib/db.ts`) para `tenant_de_preapproval`.
- Produces:
  ```ts
  export type ResultadoNotificacion = 'procesada' | 'ignorada'
  export async function procesarNotificacion(
    n: { tipo: string; dataId: string }, puerto: PuertoMercadoPago, ahora: Date,
  ): Promise<ResultadoNotificacion>
  ```

Comportamiento (spec, *El webhook*):
- `subscription_preapproval`: `leerSuscripcion`; resolver tenant con `tenant_de_preapproval(id)`; si no hay → `'ignorada'`. En transacción de tenant: actualizar `estado_mp` (y `cancelada_en` si pasó a `canceled`). Si pasó a `authorized` y la suscripción no tiene cobros: `acceso_hasta = extenderAcceso(actual, ahora + 48 h)`.
- `subscription_authorized_payment`: `leerCobro`; tenant por `cobro.preapprovalId`; si no hay → `'ignorada'`. Si `pagoEstado !== 'approved'` → `'procesada'` sin escribir. Si es approved, en una transacción de tenant: `INSERT` del cobro (si choca la unicidad de `mp_authorized_payment_id`, no hace nada más y devuelve `'procesada'`); leer la suscripción en Mercado Pago para el `proximoDebito`; `acceso_hasta = extenderAcceso(actual, accesoTrasCobro(...))`; si `estado = 'TRIAL'` → `'ACTIVO'`; `tenants.plan_id` = el de la suscripción.
- Cualquier otro tipo → `'ignorada'`.

La ruta: sólo en el ápex (`tenantDelRequest().tipo === 'apex'`, si no 404). Sin configuración → 404. Lee el cuerpo crudo, toma `data.id` del **query string** (`?data.id=…&type=…`; si no está, del cuerpo), verifica la firma y llama a `procesarNotificacion`. Si `ErrorDeMercadoPago` → **500**, para que Mercado Pago reintente. Si no → 200. `export const dynamic = 'force-dynamic'`.

- [ ] **Step 1: Tests** en `notificacion.test.ts`, contra la base efímera con un doble del puerto:
  - Cobro approved de un tenant en TRIAL: inserta una fila, `acceso_hasta` = `proximoDebito` del doble, estado `ACTIVO`.
  - El mismo cobro dos veces → una sola fila, y `acceso_hasta` no cambia la segunda vez.
  - Cobro `rejected` → sin fila, sin cambios.
  - Cobro con `proximoDebito` **anterior** al `acceso_hasta` actual → `acceso_hasta` no retrocede.
  - Preapproval `authorized` sin cobros, con `acceso_hasta` vencido hace 12 días → `ahora + 48 h`. Con cobros previos → sin cambio.
  - Preapproval que no está en `suscripciones` → `'ignorada'`, sin escrituras (Review Focus 5).
  - Cobro de una suscripción **cancelada** en Arándano → se acredita igual.
  - En `route.test.ts`: firma inválida → 404; en un subdominio → 404; sin `MP_WEBHOOK_SECRET` → 404; el doble tira `ErrorDeMercadoPago` → 500; tipo desconocido con firma válida → 200.
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3:** Implementar. La transacción con `enTransaccionDeTenant(tenantId, …)`.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(suscripcion): webhook de Mercado Pago`.

---

### Task 7: Suscribirse, cambiar de plan y darse de baja

**Files:**
- Create: `lib/suscripcion/administrar.ts`, `lib/suscripcion/precios.ts`
- Test: `lib/suscripcion/administrar.test.ts`, `lib/suscripcion/precios.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 3, 5.
- Produces:
  ```ts
  // precios.ts
  export type PrecioPlan = { planId: string; clave: 'BASICO' | 'NEGOCIO' | 'PROFESIONAL'; nombre: string
    vigente: number; proximo: { monto: number; desde: Date } | null }
  export async function preciosDePlanes(ahora: Date): Promise<PrecioPlan[]> // ordenados por `orden`, sólo activos
  // administrar.ts
  export type ErrorDeSuscripcion = 'MP_NO_CONFIGURADO' | 'MP_FALLO' | 'SIN_SUSCRIPCION' | 'MAIL_INVALIDO'
  export type Resultado<T> = { ok: true; valor: T } | { ok: false; error: ErrorDeSuscripcion }
  export async function suscribir(e: { tenantId: string; subdominio: string; clave: ClavePlan; payerEmail: string; ahora: Date },
    puerto: PuertoMercadoPago): Promise<Resultado<{ initPoint: string }>>
  export async function cambiarPlan(e: { tenantId: string; clave: ClavePlan; ahora: Date }, puerto: PuertoMercadoPago): Promise<Resultado<void>>
  export async function darDeBaja(e: { tenantId: string }, puerto: PuertoMercadoPago): Promise<Resultado<void>>
  ```

`suscribir`:
1. Si hay una `Suscripcion` sin `cancelada_en`: `puerto.cancelar` y marcarla cancelada. Si `cancelar` falla → `MP_FALLO` **sin crear nada** (Review Focus 1).
2. `inicio` (decisión 6): si `estado = 'ACTIVO'` y `acceso_hasta > ahora` → `acceso_hasta`; si no → `null`.
3. `crearSuscripcion` con `motivo: 'Arándano <nombre>'`, el precio vigente del plan, `externalReference` = id nuevo de `Suscripcion` (uuid generado antes), `backUrl` = `${origenDelRequest(subdominio)}/suscripcion`.
4. Insertar `Suscripcion` (`estado_mp: 'pending'`, `monto_en_mp`) y `tenants.plan_id`.

`cambiarPlan`: sobre la suscripción no cancelada, `cambiarMonto` con el vigente del plan nuevo, y recién después actualizar `plan_id`, `monto_en_mp` y `tenants.plan_id`. `darDeBaja`: `cancelar` y después `cancelada_en`. En los dos, si Mercado Pago falla, la base no cambia.

- [ ] **Step 1: Tests**, contra la base efímera con doble:
  - `precios.test.ts`: con una suba cargada a +30 días, `vigente` es el viejo y `proximo` la suba; a +31 días, `vigente` es la suba y `proximo` es `null`.
  - Tenant en TRIAL → el doble recibe `inicio: null`. Tenant `ACTIVO` con `acceso_hasta` en 20 días → `inicio` = esa fecha.
  - Con una `pending` previa: el doble recibe `cancelar(previa)` **antes** que `crearSuscripcion`, y queda una sola no cancelada.
  - `cancelar` del doble tira → `MP_FALLO`, el doble nunca recibió `crearSuscripcion`, la previa sigue sin cancelar.
  - `cambiarPlan` con el doble fallando → `plan_id` sin cambio.
  - `darDeBaja` sin suscripción → `SIN_SUSCRIPCION`.
  - `payerEmail` sin arroba → `MAIL_INVALIDO`, sin llamar al doble.
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(suscripcion): suscribir, cambiar de plan y baja`.

---

### Task 8: La pantalla `/suscripcion` y los avisos

**Files:**
- Create: `app/suscripcion/page.tsx`, `app/suscripcion/acciones.ts`, `app/suscripcion/layout.tsx`, `components/suscripcion/aviso-de-cobro.tsx`, `lib/suscripcion/avisos.ts`
- Modify: `app/(app)/layout.tsx` (renderiza los avisos arriba de `children` dentro de `SidebarInset`), `components/shell/sidebar-arandano.tsx` (ítem "Suscripción", sólo DUENO), `test/rutas-con-guard.test.ts` (`FUERA_DEL_GRUPO` suma `app/suscripcion/page.tsx`: *"tiene que abrir para un dueño suspendido por falta de pago, y el layout de (app) lo redirige acá: adentro del grupo sería un bucle; llama a exigirDuenioParaSuscripcion()"*), `docs/pantallas.md`
- Test: `lib/suscripcion/avisos.test.ts`, `app/suscripcion/acciones.test.ts`

**Interfaces:**
- Consumes: Tasks 4, 5, 7.
- Produces:
  ```ts
  export type Aviso =
    | { tipo: 'trial'; hasta: Date }        // sólo DUENO; decisión mía, ver abajo
    | { tipo: 'gracia'; suspendeEl: Date }  // DUENO y EMPLEADO, con copy distinto
    | { tipo: 'suba'; plan: string; monto: number; desde: Date } // sólo DUENO
  export function avisosDeCobro(e: { rol: RolUsuario; tenant: TenantResuelto; precios: PrecioPlan[]; ahora: Date }): Aviso[]
  ```

Copy:
- gracia, dueño: *"Tu pago no entró. Si no se regulariza, el local se suspende el {fecha}."* + botón "Ir a suscripción".
- gracia, empleado: *"Hay un problema con el pago del local. Avisale al dueño."*
- suba: *"Desde el {fecha}, tu plan {Plan} pasa a {$ monto} por mes."*
- trial: *"Te quedan {n} días de prueba."* + "Elegir plan". **(Llamada propia de este plan.)** El spec no lo pide, pero sin él un dueño en trial no tiene cómo enterarse de que existe `/suscripcion` antes de que le venza.

La pantalla (`exigirDuenioParaSuscripcion`, fechas y plata con `lib/formato/mostrar`):
- **Exento** (`accesoHasta === null`): *"Este local no tiene cobro."* Y nada más. Es lo que asserta el smoke.
- **Sin configuración de Mercado Pago**: *"El cobro todavía no está disponible."*
- Estado actual (trial hasta / activo y próximo débito / en gracia hasta / suspendido) y plan actual.
- Sin suscripción viva: los tres planes con su `vigente` (y `proximo` si hay), un campo "Mail de tu cuenta de Mercado Pago" precargado con `sesion.usuario.email` y la aclaración *"Tiene que ser el mail de la cuenta con la que vas a pagar."*
- Con suscripción `authorized`: cambiar de plan y "Dar de baja", con un `AlertDialog` que dice que es irreversible y hasta qué fecha sigue activo.
- Al volver de Mercado Pago, lee la suscripción con `puerto.leerSuscripcion` y, si está `authorized`, muestra *"Listo. El primer cobro entra en unos minutos."*

Las acciones (`'use server'`) llaman a `exigirDuenioParaSuscripcion()` primero y después a las funciones de Task 7. `suscribir` hace `redirect(initPoint)`.

- [ ] **Step 1: Tests.**
  - `avisos.test.ts`: EMPLEADO en trial → `[]`; DUENO en gracia → un aviso `gracia` con `suspendeEl = accesoHasta + 10 días`; exento con suba anunciada en su plan → `[]`; DUENO de Negocio con suba anunciada en Profesional → `[]`.
  - `acciones.test.ts`: un EMPLEADO que invoca `suscribir` → `forbidden`. Un DUENO de un tenant suspendido por pago → pasa a `suscribir` de Task 7.
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3:** Implementar la pantalla, las acciones, los avisos y el ítem de la barra lateral. Agregar `/suscripcion` a `docs/pantallas.md`.
- [ ] **Step 4:** `npx vitest run lib/suscripcion app/suscripcion test/rutas-con-guard.test.ts test/pantallas.test.ts test/sistema-de-diseno.test.ts` → PASS; `npx tsc --noEmit` y `npm run lint` → limpios.
- [ ] **Step 5:** Commit `feat(suscripcion): pantalla de suscripción y avisos de cobro`.

---

### Task 9: Precios en la landing, subas y su aplicación diaria

**Files:**
- Create: `scripts/precio-de-plan.mts`, `scripts/aplicar-precios.mts`
- Modify: `app/sitio/datos.ts` (los planes con precio dejan de tener `precio` literal; se cruzan por `clave`), `app/sitio/secciones.tsx` (recibe los precios por prop), la página del ápex que la renderiza, `package.json` (`"planes:precio": "tsx scripts/precio-de-plan.mts"`, `"planes:aplicar-precios": "tsx scripts/aplicar-precios.mts"`), `scripts/setup-host.sh` (timer `arandano-aplicar-precios` 09:00 UTC, con ping a `ARANDANO_DMS_PRECIOS_URL` igual que `backup.sh`)
- Test: `scripts/precio-de-plan.binario.test.ts`, `scripts/aplicar-precios.test.ts`, ajustar `app/sitio/secciones.test.tsx` y `app/sitio/datos.test.ts`

**Interfaces:**
- Consumes: `preciosDePlanes` (Task 7), `puertoMercadoPago` (Task 5).
- Produces:
  ```ts
  // aplicar-precios.mts exporta, para el test:
  export async function aplicarPrecios(e: { cliente: pg.Client; puerto: PuertoMercadoPago; ahora: Date }):
    Promise<{ aplicadas: number; fallidas: number }>
  ```

- `planes:precio -- --plan=PROFESIONAL --monto=89900`: corre como owner (`MIGRATE_DATABASE_URL`, como `crear-tenant.mts`). Inserta con `vigente_desde = now() + 30 días` e imprime la fecha. Sale con código ≠ 0 ante un plan desconocido o un monto no positivo. El CHECK de la base es la segunda capa.
- `aplicarPrecios`: también como owner, que ve todos los tenants. Para cada `suscripciones` con `cancelada_en IS NULL AND estado_mp = 'authorized'` cuyo `monto_en_mp` difiere del vigente de su plan: `cambiarMonto` y después `UPDATE monto_en_mp`. Una falla no corta el resto. El binario sale con ≠ 0 si `fallidas > 0`, para que el dead man's switch no pinge.
- La unidad systemd corre el comando con la imagen `arandano-migrate` del SHA en producción. El `.env` de prod se pasa con `--env-file`, porque hacen falta `MIGRATE_DATABASE_URL` y `MP_ACCESS_TOKEN`. El builder copia la forma del `docker run` del alta del canario en `deploy.sh`.

- [ ] **Step 1: Tests.**
  - Binario de `planes:precio` contra la base efímera (patrón de `scripts/crear-tenant.test.ts`): ok → fila con `vigente_desde` a 30 días ±1 min; `--plan=PREMIUM` → código ≠ 0 y sin fila.
  - `aplicarPrecios` con doble: una suscripción con monto viejo y suba ya vigente → `cambiarMonto(id, 89900)` y `monto_en_mp` actualizado; una ya al día → sin llamada; una `pending` → sin llamada; si el doble falla en la primera, la segunda igual se aplica y vuelve `{ aplicadas: 1, fallidas: 1 }`.
  - `secciones.test.tsx`: la sección Precios muestra `$ 79.900` cuando recibe ese vigente, y Premium sigue diciendo "A medida".
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3:** Implementar los scripts, el timer y la landing leyendo de la base.
- [ ] **Step 4:** → PASS, más `app/sitio` completo.
- [ ] **Step 5:** Commit `feat(suscripcion): precios desde la base, subas anunciadas y su aplicación diaria`.

---

### Task 10: Alta en trial, canarios exentos, healthcheck, smoke y configuración

**Files:**
- Modify: `scripts/crear-tenant.mts`, `scripts/deploy.sh` (las dos altas del canario suman `--exento`), `lib/health/checks.ts` (check `cobro` en `checks`), `scripts/smoke.sh` (caso `/suscripcion`), `docker/compose.prod.yml`, `docker/compose.dev.yml`
- Test: `scripts/crear-tenant.test.ts`, `test/health-cobro.test.ts`

**Interfaces:**
- Consumes: `configuracionMercadoPago` (Task 5), `hay_locales_con_cobro` (Task 3).

Qué hace cada cambio:
- **`crear-tenant.mts`**: `--exento` (flag sin valor; `parsearArgumentos` lo acepta como excepción al `clave=valor`). Sin él, el `INSERT` lleva `acceso_hasta = now() + interval '5 days'`; con él, `NULL`.
- **Check `cobro`**: si `configuracionMercadoPago() === null` y `SELECT hay_locales_con_cobro()` da true, tira *"hay locales que pagan y Mercado Pago no está configurado: cargar MP_ACCESS_TOKEN y MP_WEBHOOK_SECRET"*. En cualquier otro caso pasa.
- **Smoke**: con la sesión del canario de stage, `GET /suscripcion` → 200 y el cuerpo contiene `Este local no tiene cobro`.
- **Compose**: prod y dev pasan `MP_ACCESS_TOKEN: ${MP_ACCESS_TOKEN:-}` y `MP_WEBHOOK_SECRET: ${MP_WEBHOOK_SECRET:-}`. Stage no.

- [ ] **Step 1: Tests.**
  - `crear-tenant.test.ts`: sin `--exento`, `acceso_hasta` a 5 días ±1 min; con `--exento`, `NULL`; `--exento=si` → argumento inválido.
  - `test/health-cobro.test.ts`: sin variables y todos exentos → pasa; sin variables y un tenant con `acceso_hasta` → tira; con variables y un tenant con `acceso_hasta` → pasa.
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** → PASS; `bash -n scripts/deploy.sh scripts/smoke.sh`; `npm test` completo → PASS.
- [ ] **Step 5:** Commit `feat(suscripcion): alta en trial, canarios exentos y check de cobro`.

---

### Task 11: Verificación contra las cuentas de prueba (con el dueño) y documentación

Este task es **manual y bloqueante para el merge**. Los cuatro puntos de *Lo primero que hay que verificar* del spec quedaron para acá y no para el principio. Sólo tocan `lib/suscripcion/mercadopago.ts` y `notificacion.ts`, y toda la lógica de arriba se probó contra el doble del puerto. Si el punto 1 falla, se frena y se vuelve al dueño, porque la decisión 3 deja de ser automática.

**Files:**
- Modify: `docs/runbook-stacks.md` (sección "Cobro con Mercado Pago"), `docs/contexto/proximos-pasos.md` (entrada del ciclo y el pendiente de dropear `resolver_tenant(text)`), `docs/contexto/riesgos-y-decisiones-abiertas.md` (la cuenta personal que cobra y su costo de migración)

- [ ] **Step 1:** El dueño crea, con el MCP de Mercado Pago o a mano en el panel, una aplicación de Suscripciones en una cuenta vendedora de prueba y una cuenta compradora. Carga `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET` de prueba en `.env.dev`. Se expone dev con `tailscale funnel` y se configura el webhook (*Planes y suscripciones*) en `<url del funnel>/api/mercadopago`.
- [ ] **Step 2:** Con un tenant de dev en trial, suscribirse pagando con la compradora y anotar:
  - qué webhooks llegan y en qué orden;
  - qué trae `data.id`;
  - que `x-signature` valida;
  - a cuánto tiempo llega el primer cobro;
  - que `acceso_hasta` y `estado` quedan como pide Task 6.
- [ ] **Step 3:** `cambiarMonto` sobre esa suscripción `authorized`. Verificar en el panel de la compradora que no pide volver a autorizar. **Si lo pide, frenar acá.**
- [ ] **Step 4:** Pagar con un mail distinto del `payer_email` y anotar el error que ve el pagador. Si es confuso, ajustar la aclaración de la pantalla de Task 8.
- [ ] **Step 5:** Apagar el funnel. Escribir el runbook:
  - aplicación productiva en la cuenta personal del dueño;
  - webhook en `https://arandano.app/api/mercadopago`, evento *Planes y suscripciones*;
  - variables en `/srv/arandano/prod/.env`;
  - copiar `docker/compose.prod.yml` a `/srv/arandano/prod` (el gate compara);
  - `setup-host.sh` para el timer, y `ARANDANO_DMS_PRECIOS_URL`.
- [ ] **Step 6:** Escribir la entrada del ciclo en `proximos-pasos.md`, con lo medido en los pasos 2 a 4. Commit `docs(suscripcion): verificación contra Mercado Pago y runbook`.
