# Facturación ARCA, plan 1 de 3: configuración fiscal y delegación — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el dueño de un local cargue sus datos fiscales, vea los pasos para delegar la facturación a Arándano y verifique contra ARCA que la delegación funciona. Todavía no se emite ningún comprobante.

**Architecture:** Un módulo `lib/facturacion/` con un único archivo (`arca.ts`) que importa `facturas`; el resto habla con un puerto propio (`PuertoArca`) que los tests reemplazan por un doble. La configuración fiscal es una fila por tenant con RLS; el store de `facturas` es una tabla global sin `tenant_id`. La facturación falla cerrada: sin las cuatro variables `ARCA_*` está apagada.

**Tech Stack:** Next.js App Router, TypeScript, Prisma 7 + PostgreSQL con RLS, vitest, `facturas` 0.28.0.

**Spec:** `docs/superpowers/specs/2026-11-29-facturacion-arca-design.md`. Este plan cubre sus decisiones 1, 5, 12, 13, 14, 16 y 17 y *Lo primero que hay que verificar*. Las decisiones 2, 3, 4, 6, 7, 8, 9 y 10 (emisión desde el cobro) son el plan 2; la 11 (nota de crédito) es el plan 3. No se arranca el siguiente sin éste cerrado.

## Global Constraints

- Todo `import` de `facturas` vive en `lib/facturacion/arca.ts`. Ningún otro archivo del repo lo importa; un test lo comprueba.
- Antes de usar cualquier método de `facturas`, verificarlo contra `node_modules/facturas/dist/index.d.ts` y leer `node_modules/facturas/docs/llms.txt` (ver `AGENTS.md`). La API cambia entre versiones menores.
- Dev y stage sólo aceptan `ARCA_ENVIRONMENT=test`. Nunca `production` fuera del stack `prod`.
- La clave privada no se loguea, no se imprime y no se commitea. Los logs de `facturas` quedan en `warn`.
- El CUIT del local sale siempre de la configuración fiscal del tenant de la sesión, nunca de un dato del navegador.
- Sólo el dueño (`exigirDuenio`) configura y verifica.
- Migraciones sólo aditivas. Timestamp posterior a `20261130120000_motivo_costo`.
- Un solo `vitest` a la vez en toda la máquina: la base efímera tiene nombre y puerto fijos.
- El worktree se crea con `superpowers:using-git-worktrees` y se reapunta al `main` local antes de empezar (nace de `origin/main`, que puede estar atrás).
- Ningún test del gate (`npm test`) habla con ARCA.
- Este plan no agrega variables `ARCA_*` a `docker/compose.prod.yml` ni a `/srv/arandano/prod/.env`: en producción la facturación queda apagada.

## Review Focus

1. **CUIT tipeado con guiones, espacios o un dígito mal** → se guarda normalizado a 11 dígitos, o se rechaza con un mensaje que dice que el CUIT no es válido. (Task 2)
2. **ARCA caído o lento al verificar** → el estado no cambia y el mensaje dice que ARCA no responde; no le dice al local que no delegó. (Task 5)
3. **Variables `ARCA_*` incompletas** (tres de cuatro, o vacías) → la pantalla abre y dice que la facturación no está disponible; no hay 500. (Tasks 3 y 6)
4. **Un segundo local carga un CUIT que ya usa otro** → mensaje claro, no un error de índice único crudo, y sin revelar de qué local es. (Task 4)
5. **Editar el CUIT o el punto de venta de una configuración verificada** → vuelve a "sin verificar". Editar sólo la alícuota no la toca. (Task 4)

---

### Task 0: Ensayo de representación en homologación (con el dueño)

No produce código. Decide si la representación tiene prueba real en este ciclo.

- [ ] **Step 1:** Pedirle al dueño que, en WSASS → *Crear autorización a servicio*, autorice `facturasTest` para `wsfe` con **otro CUIT representado**, y que informe ese CUIT.
- [ ] **Step 2:** Desde `/root/arandano`, con las variables de `.env.dev`, correr un script descartable (fuera del repo) que haga `createArcaClient()` y `lastAuthorized({ salesPoint: 1, voucherType: 11 }, { representedTaxId: <ese CUIT> })`.
  Esperado: un número (0 si nunca emitió). Un error de autenticación significa que WSASS no aceptó la representación.
- [ ] **Step 3:** Anotar el resultado en la sección *Lo primero que hay que verificar* del spec: fecha, CUIT representado (sólo los últimos 4 dígitos), y qué devolvió. Si falló, avisarle al dueño que la representación queda cubierta sólo por dobles y esperar su decisión antes de seguir con el plan 2. **Este plan no se bloquea por un resultado negativo.**

### Task 1: Dejar `facturas` instalado en la rama

**Files:**
- Modify: `package.json`, `package-lock.json`, `skills-lock.json`, `.gitignore`, `.env.example`
- Create: `AGENTS.md`, `.claude/skills/facturas/SKILL.md`
- Test: `test/limite-de-facturas.test.ts`

Los cambios de la instalación del 2026-11-29 están sin commitear en `/root/arandano`. Si el dueño ya los commiteó en `main`, este task sólo agrega el test y `.env.example`. Si no, se reproducen en el worktree: `npm install facturas@0.28.0`, y se copian `AGENTS.md`, la skill y las tres líneas `arca-*.key|csr|crt` de `.gitignore` desde el workspace principal.

- [ ] **Step 1: Test que falla** — `test/limite-de-facturas.test.ts`: recorre `app/`, `lib/`, `components/`, `scripts/` y `modules/` (si existe) y asserta que el único archivo que contiene `from 'facturas'` o `from "facturas"` es `lib/facturacion/arca.ts`, y que `facturas` figura en `dependencies` de `package.json` con versión exacta `0.28.0` (sin `^`: la API cambia entre menores).
- [ ] **Step 2:** `npx vitest run test/limite-de-facturas.test.ts` → FAIL (la versión lleva `^`).
- [ ] **Step 3:** Fijar `"facturas": "0.28.0"` y `npm install`. Agregar a `.env.example` las cuatro variables `ARCA_TAX_ID`, `ARCA_ENVIRONMENT`, `ARCA_CERTIFICATE_PEM`, `ARCA_PRIVATE_KEY_PEM` **vacías**, con un comentario: vacías = facturación apagada; en dev sólo `test`; los PEM van entre comillas dobles, multilínea.
- [ ] **Step 4:** el test pasa; `npx tsc --noEmit` sin errores.
- [ ] **Step 5:** Commit `chore(facturacion): instalar facturas 0.28.0 y fijar su límite de imports`.

### Task 2: CUIT y errores (puro, sin base)

**Files:**
- Create: `lib/facturacion/errores.ts`, `lib/facturacion/cuit.ts`
- Test: `lib/facturacion/cuit.test.ts`

**Interfaces — Produces:**

```ts
// lib/facturacion/errores.ts — no importa nada (mismo criterio que lib/cotizacion/errores.ts)
export type CodigoErrorFiscal =
  | 'CUIT_INVALIDO' | 'CUIT_EN_USO' | 'PUNTO_DE_VENTA_INVALIDO' | 'ALICUOTA_INVALIDA'
  | 'FAMILIA_NO_SOPORTADA' | 'SIN_CONFIGURAR' | 'FACTURACION_APAGADA'
  | 'DELEGACION_FALTA' | 'ARCA_NO_RESPONDE'
export class ErrorFiscal extends Error { constructor(readonly codigo: CodigoErrorFiscal, mensaje: string) }

// lib/facturacion/cuit.ts
export function normalizarCuit(texto: string): string   // 11 dígitos, o lanza ErrorFiscal('CUIT_INVALIDO')
export function mostrarCuit(cuit: string): string        // '20-12345678-6'
```

- [ ] **Step 1: Tests que fallan**

```ts
expect(normalizarCuit('20-12345678-6')).toBe('20123456786')
expect(normalizarCuit(' 20 12345678 6 ')).toBe('20123456786')
expect(() => normalizarCuit('20123456785')).toThrow(/CUIT/)      // dígito verificador mal
expect(() => normalizarCuit('2012345678')).toThrow(/CUIT/)       // 10 dígitos
expect(() => normalizarCuit('')).toThrow(/CUIT/)
expect(mostrarCuit('20123456786')).toBe('20-12345678-6')
```

`20123456786` es el CUIT de muestra de la documentación de `facturas`; no usar CUIT reales en tests.

- [ ] **Step 2:** FAIL. **Step 3:** implementar; el dígito verificador es módulo 11 con pesos `5,4,3,2,7,6,5,4,3,2`. **Step 4:** PASS. **Step 5:** Commit.

### Task 3: Entorno de ARCA, fallando cerrado (puro)

**Files:**
- Create: `lib/facturacion/entorno.ts`
- Test: `lib/facturacion/entorno.test.ts`

**Interfaces — Produces:**

```ts
export type EntornoArca =
  | { habilitada: false; motivo: string }
  | { habilitada: true; cuitDeArandano: string; ambiente: 'test' | 'production';
      certificadoPem: string; clavePrivadaPem: string }
/** Lee de un objeto y no de process.env directo, para poder testearla. */
export function entornoArca(env: Record<string, string | undefined>): EntornoArca
```

Reglas: falta o está vacía cualquiera de las cuatro `ARCA_*` → `habilitada: false`. `ARCA_ENVIRONMENT` distinto de `test`/`production` → `habilitada: false`. `ARCA_ENVIRONMENT=production` con `ARANDANO_STACK !== 'prod'` → **lanza** `ErrorFiscal('FACTURACION_APAGADA')` (es un error de configuración que no puede pasar en silencio). `ARCA_TAX_ID` pasa por `normalizarCuit`.

- [ ] **Step 1: Tests que fallan** — en las dos direcciones:

```ts
const base = { ARCA_TAX_ID: '20123456786', ARCA_ENVIRONMENT: 'test',
  ARCA_CERTIFICATE_PEM: 'c', ARCA_PRIVATE_KEY_PEM: 'k', ARANDANO_STACK: 'dev' }
expect(entornoArca(base).habilitada).toBe(true)
for (const k of ['ARCA_TAX_ID','ARCA_ENVIRONMENT','ARCA_CERTIFICATE_PEM','ARCA_PRIVATE_KEY_PEM'])
  expect(entornoArca({ ...base, [k]: '' }).habilitada).toBe(false)
expect(entornoArca({}).habilitada).toBe(false)
expect(entornoArca({ ...base, ARCA_ENVIRONMENT: 'prod' }).habilitada).toBe(false)
for (const stack of ['dev', 'stage', 'ensayo', undefined])
  expect(() => entornoArca({ ...base, ARCA_ENVIRONMENT: 'production', ARANDANO_STACK: stack })).toThrow()
expect(entornoArca({ ...base, ARCA_ENVIRONMENT: 'production', ARANDANO_STACK: 'prod' }).habilitada).toBe(true)
expect(entornoArca({ ...base, ARANDANO_STACK: 'prod' }).habilitada).toBe(true)   // prod contra test: permitido
// el motivo y el mensaje de error nunca contienen el PEM
```

- [ ] **Step 2–5:** FAIL → implementar → PASS → Commit.

### Task 4: Schema y configuración fiscal del tenant

**Files:**
- Modify: `prisma/schema.prisma`, `lib/tenant/prisma.ts` (sumar `'ConfiguracionFiscal'` a `MODELOS_CON_TENANT`), `docs/schema.md`
- Create: `prisma/migrations/20261201120000_configuracion_fiscal/migration.sql`, `lib/facturacion/configuracion.ts`
- Test: `test/facturacion-configuracion.test.ts`

**Schema** (nombres fijos; comentarios con el porqué, como el resto del schema):

```prisma
enum CondicionFiscal { MONOTRIBUTO RESPONSABLE_INSCRIPTO EXENTO NO_ALCANZADO }
enum EstadoFiscal    { SIN_VERIFICAR VERIFICADA }

model ConfiguracionFiscal {          // @@map("configuraciones_fiscales")
  id                String          @id @default(uuid(7)) @db.Uuid
  tenantId          String          @unique @map("tenant_id") @db.Uuid
  cuit              String          @unique            // 11 dígitos; único GLOBAL (spec, decisión 5)
  condicion         CondicionFiscal
  puntoDeVenta      Int             @map("punto_de_venta")
  alicuotaPorDefecto Decimal?       @map("alicuota_por_defecto") @db.Decimal(4, 2)  // sólo RI; 21 al configurar
  estado            EstadoFiscal    @default(SIN_VERIFICAR)
  delegacionAvisadaEn DateTime?     @map("delegacion_avisada_en") @db.Timestamptz(3) // "Ya delegué"
  verificadaEn      DateTime?       @map("verificada_en") @db.Timestamptz(3)
  ultimoError       String?         @map("ultimo_error")   // el mensaje de la última verificación fallida
  creadoEn / actualizadoEn          // como en Cliente
}

model ArcaStore {                    // @@map("arca_store") — el store de `facturas`
  key       String   @id
  value     String
  updatedAt DateTime @default(now()) @map("updated_at") @db.Timestamptz(6)
}
```

La migración habilita RLS y crea la policy `tenant_aislamiento` en `configuraciones_fiscales`, copiando la forma de `20261018160000_arqueo_de_caja/migration.sql:79-82`. `arca_store` **no lleva RLS ni `tenant_id`** (spec, decisión 13) y **no** se le revoca nada en `scripts/setup-db-roles.sh`: `facturas` necesita `INSERT`, `UPDATE` y `DELETE`. Si existe un test que exige RLS en toda tabla, `arca_store` entra como excepción nombrada con el motivo.

Un `CHECK` en la migración: `cuit ~ '^[0-9]{11}$'`, `punto_de_venta BETWEEN 1 AND 99999`, `alicuota_por_defecto IN (0, 2.5, 5, 10.5, 21, 27)`.

El índice único de `cuit` es global, y RLS impide que un tenant *vea* la fila de otro, así que la colisión llega como violación de índice (`P2002`): se traduce a `ErrorFiscal('CUIT_EN_USO')`.

**Interfaces — Produces** (`lib/facturacion/configuracion.ts`):

```ts
export type ConfiguracionFiscalDelLocal = {
  cuit: string; condicion: CondicionFiscal; puntoDeVenta: number
  alicuotaPorDefecto: string | null
  estado: 'SIN_VERIFICAR' | 'VERIFICADA'
  delegacionAvisadaEn: Date | null; verificadaEn: Date | null; ultimoError: string | null
}
export async function configuracionFiscal(tenantId: string): Promise<ConfiguracionFiscalDelLocal | null>
export async function guardarConfiguracionFiscal(e: {
  tenantId: string; cuit: string; condicion: CondicionFiscal; puntoDeVenta: string
  alicuotaPorDefecto?: string        // obligatoria y sólo aceptada si condicion = RESPONSABLE_INSCRIPTO
  soloFacturaOrdinaria?: boolean     // RI: false → ErrorFiscal('FAMILIA_NO_SOPORTADA') y no se guarda
}): Promise<ConfiguracionFiscalDelLocal>
export async function avisarDelegacion(tenantId: string): Promise<void>   // setea delegacionAvisadaEn = now()
```

`guardarConfiguracionFiscal` es un upsert. Si cambian `cuit` o `puntoDeVenta` respecto de lo guardado: `estado = SIN_VERIFICAR`, y `verificadaEn`, `delegacionAvisadaEn` y `ultimoError` vuelven a `null`. Si cambia sólo `condicion` o la alícuota, el estado se conserva.

- [ ] **Step 1: Tests que fallan** (`test/facturacion-configuracion.test.ts`, con el arranque de `test/clientes.test.ts`: `urlApp()`, imports dinámicos, dos tenants de `test/datos.ts`):
  - guardar con `'20-12345678-6'` deja `cuit: '20123456786'`, `estado: 'SIN_VERIFICAR'`.
  - `puntoDeVenta` `'0'`, `'abc'`, `'100000'` → `PUNTO_DE_VENTA_INVALIDO`.
  - RI sin alícuota → `ALICUOTA_INVALIDA`; RI con `'21'` guarda `'21'`; monotributo con alícuota → se ignora y queda `null`.
  - RI con `soloFacturaOrdinaria: false` → `FAMILIA_NO_SOPORTADA` y `configuracionFiscal()` sigue en `null`.
  - el otro tenant guarda el mismo CUIT → `CUIT_EN_USO`, y el mensaje no contiene el nombre ni el subdominio del primero.
  - **Review Focus 5:** marcar la fila `VERIFICADA` por SQL con el cliente `owner`; guardar cambiando sólo la alícuota → sigue `VERIFICADA`; guardar cambiando el punto de venta → `SIN_VERIFICAR` y `verificadaEn: null`.
  - aislamiento: `configuracionFiscal(otroTenantId)` no devuelve la del primero.
  - `avisarDelegacion` sin configuración → `SIN_CONFIGURAR`.
- [ ] **Step 2:** FAIL. **Step 3:** schema + `npx prisma migrate dev --name configuracion_fiscal` contra `arandano-dev`, revisar el SQL generado y agregarle RLS y los `CHECK`; implementar. **Step 4:** PASS, y `scripts/generar-erd.sh` si `docs/schema.md` se deriva de ahí. **Step 5:** Commit.

### Task 5: El puerto de ARCA y la verificación

**Files:**
- Create: `lib/facturacion/puerto.ts`, `lib/facturacion/arca.ts`, `lib/facturacion/verificar.ts`
- Test: `test/facturacion-verificar.test.ts`, `lib/facturacion/arca.integracion.test.ts`

**Interfaces:**
- Consumes: `entornoArca` (Task 3), `configuracionFiscal` (Task 4), `pool` de `lib/db.ts`.
- Produces:

```ts
// lib/facturacion/puerto.ts — sin imports de `facturas`
export type FallaDeArca = 'NO_AUTORIZADO' | 'NO_RESPONDE' | 'OTRA'
export class ErrorDeArca extends Error { constructor(readonly falla: FallaDeArca, mensaje: string) }
export type PuertoArca = {
  /** Sólo lee. Lanza ErrorDeArca. */
  ultimoAutorizado(e: { cuitRepresentado: string; puntoDeVenta: number; tipoDeComprobante: number }): Promise<number>
}

// lib/facturacion/arca.ts — el ÚNICO archivo que importa `facturas`
export function puertoArca(): PuertoArca | null    // null si entornoArca(process.env).habilitada === false

// lib/facturacion/verificar.ts
export async function facturacionDisponible(): Promise<boolean>          // hay puerto
export async function verificarDelegacion(e: { tenantId: string; arca?: PuertoArca | null }):
  Promise<{ estado: 'VERIFICADA' } | { estado: 'SIN_VERIFICAR'; codigo: 'DELEGACION_FALTA' | 'ARCA_NO_RESPONDE'; mensaje: string }>
```

`arca.ts`: un cliente por proceso (memoizado en `globalThis`, como el pool de `lib/db.ts`), creado con `createArcaClient({ taxId, environment, certificatePem, privateKeyPem, store: createPostgresStore({ query: (t, p) => pool.query(t, p), table: 'arca_store' }), logger: { level: 'warn' } })`. `ultimoAutorizado` llama a `lastAuthorized({ salesPoint, voucherType }, { representedTaxId, abortSignal: AbortSignal.timeout(20_000) })`. Traducción de errores: `ArcaAuthenticationError` → `NO_AUTORIZADO`; `ArcaTransportError`, `ArcaInvalidSoapResponseError`, abort/timeout → `NO_RESPONDE`; el resto → `OTRA`. Los `ArcaServiceError` de WSFE que indiquen CUIT no autorizado a representar o punto de venta inexistente van a `NO_AUTORIZADO`: los códigos exactos se toman del resultado del Task 0 y de `node_modules/facturas/docs/reference/errors.md`, y se anotan en un comentario.

`tipoDeComprobante` para verificar: `6` (Factura B) si `RESPONSABLE_INSCRIPTO`, `11` (Factura C) para el resto.

`verificarDelegacion`: sin configuración → lanza `SIN_CONFIGURAR`; `arca === null` → lanza `FACTURACION_APAGADA`. Éxito → `estado = VERIFICADA`, `verificadaEn = now()`, `ultimoError = null`. `NO_AUTORIZADO` u `OTRA` → `estado = SIN_VERIFICAR`, `ultimoError = mensaje`, código `DELEGACION_FALTA`. `NO_RESPONDE` → **no toca la fila**, código `ARCA_NO_RESPONDE`.

Mensajes (texto fijo):
- `DELEGACION_FALTA`, sin `delegacionAvisadaEn`: *"ARCA todavía no nos deja facturar por tu CUIT. Falta que delegues el servicio Facturación Electrónica a Arándano desde el Administrador de Relaciones."*
- `DELEGACION_FALTA`, con `delegacionAvisadaEn`: *"Ya recibimos tu aviso. Falta que Arándano acepte la delegación de su lado; te avisamos cuando esté. Si pasaron más de 48 horas, escribinos."*
- `ARCA_NO_RESPONDE`: *"ARCA no está respondiendo. No es un problema de tu configuración: probá de nuevo en unos minutos."*

- [ ] **Step 1: Tests que fallan** (`test/facturacion-verificar.test.ts`, con un doble de `PuertoArca`):
  - doble que devuelve `0` → `VERIFICADA`, `verificadaEn` seteado; el doble recibió el CUIT **de la configuración del tenant**, `puntoDeVenta` guardado y `tipoDeComprobante: 11` (monotributo) / `6` (RI).
  - doble que lanza `NO_AUTORIZADO` sobre una fila `VERIFICADA` → vuelve a `SIN_VERIFICAR` (delegación revocada) con el primer mensaje; tras `avisarDelegacion`, el segundo.
  - **Review Focus 2:** doble que lanza `NO_RESPONDE` sobre una fila `VERIFICADA` → sigue `VERIFICADA`, código `ARCA_NO_RESPONDE`.
  - `arca: null` → `FACTURACION_APAGADA`; tenant sin configuración → `SIN_CONFIGURAR`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS, y `test/limite-de-facturas.test.ts` sigue verde.
- [ ] **Step 5: Test de integración, apagado por defecto** — `lib/facturacion/arca.integracion.test.ts` con `describe.skipIf(process.env.ARCA_INTEGRACION !== '1')`: `puertoArca()!.ultimoAutorizado({ cuitRepresentado: process.env.ARCA_TAX_ID!, puntoDeVenta: 1, tipoDeComprobante: 11 })` devuelve un número ≥ 1 (ya se emitió la `00001-00000001`). Si el Task 0 salió bien, un segundo caso con el CUIT representado del ensayo, leído de `ARCA_CUIT_REPRESENTADO_DE_PRUEBA`. Correrlo a mano una vez: `ARCA_INTEGRACION=1 node --env-file=.env.dev node_modules/.bin/vitest run lib/facturacion/arca.integracion.test.ts` — con `DATABASE_URL` apuntando a la base de dev, que ya tiene `arca_store`.
- [ ] **Step 6:** Commit.

### Task 6: La pantalla `/facturacion`

**Files:**
- Create: `app/(app)/facturacion/page.tsx`, `acciones.ts`, `formulario.tsx`, `estado-inicial.ts`, y sus tests `page.test.tsx`, `acciones.test.ts`, `formulario.test.tsx`
- Modify: `components/navegacion.tsx` (ítem `{ href: '/facturacion', texto: 'Facturación', icono: ReceiptText, soloDueno: true }`, después de Usuarios), `docs/pantallas.md` (entrada nueva entre los marcadores `pantallas:inicio/fin`; `test/pantallas.test.ts` la exige)

El ítem de navegación sólo se muestra si `facturacionDisponible()` es `true`: en producción la facturación queda apagada al cerrar este plan, y un ítem de menú que lleva a "todavía no está disponible" es ruido para todos los locales. La ruta sigue existiendo y abre igual por URL (el barrido de `scripts/smoke.sh` la visita). Test: con la facturación apagada el menú no contiene `/facturacion`; encendida, sí, y sólo para el dueño.

**Interfaces — Consumes:** todo lo de Tasks 4 y 5; `exigirDuenio` de `lib/auth/sesion.ts`; el patrón de `app/(app)/usuarios/` (page de servidor + `'use server'` con estado, valor inicial en archivo aparte porque un `'use server'` sólo exporta funciones async).

**Server actions** (`acciones.ts`), las tres con `exigirDuenio()` y el `tenantId` de la sesión:

```ts
export type EstadoFiscalDePantalla = { error: string | null; aviso: string | null }
export async function guardar(_e: EstadoFiscalDePantalla, datos: FormData): Promise<EstadoFiscalDePantalla>
export async function yaDelegue(_e: EstadoFiscalDePantalla, datos: FormData): Promise<EstadoFiscalDePantalla>
export async function verificar(_e: EstadoFiscalDePantalla, datos: FormData): Promise<EstadoFiscalDePantalla>
```

**Qué muestra la página**, de arriba abajo:

1. Si `facturacionDisponible()` es `false`: un único aviso, *"La facturación electrónica todavía no está disponible en Arándano."*, y nada más (ni formulario ni pasos).
2. Chip de estado: *Sin configurar* / *Sin verificar* / *Verificada* (con la fecha).
3. Formulario: CUIT, condición fiscal (cuatro opciones, sin default: se pregunta, no se infiere), punto de venta. Sólo con "Responsable inscripto": alícuota por defecto (select con `0, 2.5, 5, 10.5, 21, 27`, default 21) y la pregunta *"¿Emitís Factura A común?"* con *Sí* / *No, emito Factura M o A con leyenda*; el *No* muestra *"Todavía no soportamos Factura M ni A con leyenda."* y no deja guardar.
4. Con configuración guardada y sin verificar: los pasos de la delegación, con el CUIT de Arándano (`mostrarCuit`) y un botón para copiarlo:
   1. Entrá a ARCA con tu clave fiscal y abrí **Administrador de Relaciones**.
   2. **Nueva Relación** → buscá el servicio **Facturación Electrónica**, dentro de **Webservices**.
   3. En **Representante**, cargá el CUIT de Arándano: `<CUIT>`.
   4. Confirmá. ARCA te va a avisar que Arándano también tiene que hacer su parte: es normal.
   5. Volvé acá y tocá **Ya delegué**.

   Debajo: nota de que el punto de venta tiene que estar dado de alta en ARCA como *Web Services* (*"Factura Electrónica – Monotributo – Web Services"* o *"RECE para aplicativo y Web Services"*), no como *Comprobantes en línea*. Botones **Ya delegué** y **Verificar**. `ultimoError`, si hay.
5. En el stack `dev`, bajo los pasos: *"En homologación no se delega: la autorización se crea en WSASS con este CUIT como representado."* (`process.env.ARANDANO_STACK === 'dev'`).

El diseño sigue `docs/sistema-de-diseno.md`; el builder lo resuelve con los componentes de `components/ui` que ya usa `/usuarios`.

- [ ] **Step 1: Tests que fallan**
  - `page.test.tsx`: **Review Focus 3** — con `facturacionDisponible` mockeado en `false`, renderiza el aviso y ningún `input`. Con `true` y sin configuración, renderiza el formulario y **no** los pasos. Con configuración `SIN_VERIFICAR`, renderiza los cinco pasos y el CUIT de Arándano formateado.
  - `acciones.test.ts`: las tres actions llaman a `exigirDuenio`; `guardar` usa el `tenantId` de la sesión aunque el `FormData` traiga un campo `tenantId` ajeno; un `ErrorFiscal` se devuelve como `{ error: mensaje }` y cualquier otro error se relanza.
  - `formulario.test.tsx`: la alícuota y la pregunta de Factura A sólo aparecen con "Responsable inscripto"; con *No* el botón Guardar queda deshabilitado.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS, más `npx vitest run test/pantallas.test.ts test/limite-cliente-servidor.test.ts` (el formulario es `'use client'` y no puede arrastrar `lib/db`).
- [ ] **Step 5:** Commit.

### Task 7: La lista de locales que esperan a Arándano

**Files:**
- Create: `scripts/delegaciones.mts`, `scripts/delegaciones.binario.test.ts`
- Modify: `package.json` (script `"delegaciones": "tsx scripts/delegaciones.mts"`)

Lista, cruzando tenants, las configuraciones con `delegacionAvisadaEn` no nulo y `estado = SIN_VERIFICAR`: subdominio, nombre del local, CUIT formateado, cuándo avisó. Ordenadas por la más vieja primero. Sin filas: *"Ningún local espera la delegación."* Cierra con el recordatorio del paso de Arándano: *"Administrador de Relaciones → aceptar la designación → autorizar el computador fiscal para Facturación Electrónica."*

Lee cruzando tenants igual que `scripts/leads.mts` (mismo rol y misma conexión); `scripts/leads.binario.test.ts` y `test/leads-privilegios.test.ts` son el modelo del test.

- [ ] **Step 1:** test que falla: dos tenants, uno avisó y está sin verificar, el otro está verificado → la salida nombra sólo al primero. **Step 2–4:** FAIL → implementar → PASS. **Step 5:** Commit.

### Task 8: Documentar la decisión

**Files:**
- Modify: `CLAUDE.md` (fila "Facturación ARCA" del stack), `docs/contexto/opciones-descartadas.md`, `docs/contexto/riesgos-y-decisiones-abiertas.md`, `docs/contexto/proximos-pasos.md`, `docs/runbook-stacks.md`

- [ ] **Step 1:** `CLAUDE.md`: la fila pasa a **`facturas`**, aislado en `lib/facturacion/arca.ts` detrás de `PuertoArca`. Motivo: emite con un solo certificado representando el CUIT de cada local, trae store de idempotencia sobre Postgres, y quedó probado en homologación el 2026-11-29. Es la única edición de `CLAUDE.md`: cambia una decisión de arquitectura.
- [ ] **Step 2:** `opciones-descartadas.md`: `afip.js`, y "un certificado por local", cada una con su disparador para reconsiderarla (`facturas` abandonado o rompiendo en producción; un cliente Premium que exija certificado propio).
- [ ] **Step 3:** `riesgos-y-decisiones-abiertas.md`: reemplazar el riesgo de `afip.js` por los de este diseño — `facturas` está antes de la 1.0 (versión fijada); el certificado único es un punto único de falla y vence el 2028-11-28 el de homologación; el alta de cada local necesita un paso manual de Arándano; sigue abierto con qué CUIT opera Arándano en producción.
- [ ] **Step 4:** `runbook-stacks.md`: cómo se regenera el certificado de homologación (`npx facturas init --cuit … --env test --no-paste`), dónde viven las variables, y `npm run delegaciones`.
- [ ] **Step 5:** `proximos-pasos.md`: la entrada del ciclo, con lo que quedó para los planes 2 y 3.
- [ ] **Step 6:** `npm test` completo y `npx tsc --noEmit`. Commit.

---

## Después de este plan

- **Verificación manual** (después del merge, porque `arandano-dev` monta `/root/arandano`): recrear el contenedor de dev para que lea las `ARCA_*`, entrar como dueño al tenant de dev, cargar el CUIT `23394072419` como monotributo con punto de venta 1, y **Verificar** → *Verificada*.
- **Deploy:** es un MINOR (pantalla nueva). En producción la pantalla muestra "todavía no está disponible", que es lo esperado.
- **Plan 2:** emisión desde el cobro. **Plan 3:** nota de crédito al anular.
