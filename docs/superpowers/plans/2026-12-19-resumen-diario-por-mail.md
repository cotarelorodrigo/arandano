# Resumen diario de ventas por mail — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cada noche a las 21:00 ART, cada dueño activo de cada local recibe un mail de Knock con lo cobrado ese día (pesos, dólares, cantidad de ventas) y un link a `/ventas` de ese día.

**Architecture:** Un timer de systemd en el host corre `scripts/resumen-diario.mts` en la imagen de prod. El script calcula el día con `metricasDelPeriodo` (el mismo cálculo que el tablero, con el rol de la app y RLS) y dispara el workflow `resumen-diario` de Knock por HTTP directo, a través de un puerto único `lib/notificaciones/knock.ts`. Knock arma el mail y lo manda por el canal `resend`.

**Tech Stack:** TypeScript, Prisma, Postgres (RLS), vitest, tsx, bash + systemd, Knock (API REST + CLI `@knocklabs/cli`).

**Spec:** `docs/superpowers/specs/2026-12-19-resumen-diario-por-mail-design.md`

## Global Constraints

- Workflow de Knock: clave `resumen-diario`; un solo paso de email por el canal `resend`. Endpoint de disparo: `POST https://api.knock.app/v1/workflows/resumen-diario/trigger`, `Authorization: Bearer $KNOCK_API_KEY`, header `Idempotency-Key`.
- Destinatarios: usuarios con `rol = 'DUENO'` y `desactivado_en IS NULL` del tenant, inline en el trigger como `{ id: User.id, email, name: nombre }`; `tenant: tenantId`.
- A Knock viajan sólo: fecha, totales, cantidad, url y nombre/mail del dueño. Nada de clientes del local, y el log (`lib/observabilidad/log.ts`) lleva ids, nunca mails ni nombres.
- Idempotencia: `resumen-diario:<tenantId>:<dia>`; con `--a`, `resumen-diario:<tenantId>:<dia>:prueba`.
- Día: `YYYY-MM-DD` de Buenos Aires = `diaEnArgentina(ahora − 6 h)`; sin `--dia`, si en Buenos Aires son ≥ 06:00 y < 21:00, el día no cerró: no se manda nada (log + salida 0).
- Días con 0 ventas cobradas no mandan mail, salvo `--aunque-sea-cero`.
- Asunto aprobado: `Tus ventas del {{ data.fecha }}`. Cuerpo: `fecha`, `ars`, `usd` (omitido si está vacío), `{{ data.ventas }} ventas` (`1 venta` en singular), link `Ver el día en Arándano →` a `data.url`.
- `fecha` = `viernes 25/12` (día de la semana en minúscula + `DD/MM`). `ars` = `formatearPesosRedondos` con `$ ` adelante (`$ 1.284.500`). `usd` = `US$ ` + entero con separador de miles (`US$ 320`), o `''` si es cero.
- `url` = `https://<subdominio>.arandano.app/ventas?desde=<dia>&hasta=<dia>`.
- Timer: `OnCalendar=*-*-* 00:00:00 UTC`, `Persistent=true`, `RandomizedDelaySec=300`, `TimeoutStartSec=900`; dead man's switch `ARANDANO_DMS_RESUMEN_URL` en `/etc/arandano/backup.env`.
- Sin `KNOCK_API_KEY` el `.sh` y el `.mts` fallan con error explícito (nunca salida 0 callada).
- `KNOCK_API_KEY` de prod vive sólo en `/srv/arandano/prod/.env` (no en `docker/compose.prod.yml`). `KNOCK_SERVICE_TOKEN` vive sólo en `.env.dev`; desde dev se publica sólo en `development`.

## Review Focus

1. **Corrida atrasada (`Persistent=true`) a las 02:00 ART** → reporta el día anterior, no "hoy". Test en Task 1.
2. **Un local con todas las ventas en dólares** → `ars` es `$ 0`, `usd` aparece; no se saltea por "cero pesos". Test en Task 3.
3. **Venta anulada en el día** → no suma ni cuenta, igual que el tablero. Test en Task 3.
4. **Local suspendido (manual o por pago) o sin dueños activos** → no dispara ni falla. Test en Task 5.
5. **Knock responde 5xx o tarda** para un local → ése cuenta como fallido, los demás salen, el script termina con código 1. Tests en Tasks 2 y 5.

---

### Task 1: Fechas del resumen

**Files:**
- Modify: `lib/formato/fechas.ts`
- Test: `lib/formato/fechas.test.ts`

**Interfaces:**
- Produces: `diaDeLaSemanaYFecha(iso: string): string` → `'viernes 25/12'`; `diaCerrado(ahora: Date): string | null` → el `YYYY-MM-DD` del día que cerró, o `null` si en Buenos Aires son ≥ 06:00 y < 21:00.

- [ ] **Step 1: Tests que fallan**

```ts
describe('diaDeLaSemanaYFecha', () => {
  it('viernes 25/12', () => expect(diaDeLaSemanaYFecha('2026-12-25')).toBe('viernes 25/12'))
  it('lunes 21/12', () => expect(diaDeLaSemanaYFecha('2026-12-21')).toBe('lunes 21/12'))
  it('sábado 02/01, con tilde y cero a la izquierda', () =>
    expect(diaDeLaSemanaYFecha('2027-01-02')).toBe('sábado 02/01'))
})
describe('diaCerrado', () => {
  it('a las 00:00 UTC (21:00 ART) es el día de Buenos Aires', () =>
    expect(diaCerrado(new Date('2026-12-26T00:00:00Z'))).toBe('2026-12-25'))
  it('una corrida atrasada a las 02:00 ART sigue siendo el día anterior', () =>
    expect(diaCerrado(new Date('2026-12-26T05:00:00Z'))).toBe('2026-12-25'))
  it('a las 05:59 ART todavía es el día anterior', () =>
    expect(diaCerrado(new Date('2026-12-26T08:59:00Z'))).toBe('2026-12-25'))
  it('de 06:00 a 20:59 ART el día no cerró', () => {
    expect(diaCerrado(new Date('2026-12-26T09:00:00Z'))).toBeNull()
    expect(diaCerrado(new Date('2026-12-26T23:59:00Z'))).toBeNull()
  })
})
```

- [ ] **Step 2:** `npx vitest run lib/formato/fechas.test.ts` → FAIL (no exportadas).
- [ ] **Step 3: Implementar.** `diaDeLaSemanaYFecha` con `Intl.DateTimeFormat('es-AR', { weekday: 'long', timeZone: 'America/Argentina/Buenos_Aires' })` sobre `inicioDelDia(iso)` + `DD/MM` del propio ISO. `diaCerrado`: hora de Buenos Aires de `ahora` (Intl, `hourCycle: 'h23'`); si 6 ≤ h < 21 → `null`; si no, `diaEnArgentina(new Date(ahora.getTime() − 6 h))`. Comentario con el porqué (Persistent=true, spec "El script y el timer").
- [ ] **Step 4:** el mismo comando → PASS.
- [ ] **Step 5: Commit** `feat(formato): día de la semana y día cerrado para el resumen diario`

---

### Task 2: Puerto de Knock

**Files:**
- Create: `lib/notificaciones/knock.ts`
- Test: `lib/notificaciones/knock.test.ts`
- Modify: `CLAUDE.md` (fila nueva en *Stack tecnológico elegido*: **Notificaciones** → **Knock**, HTTP directo detrás de `lib/notificaciones/knock.ts`, canal de email `resend`; motivo: workflows, canales y preferencias sin construirlos, in-app + email desde un solo lugar), `.env.example` (`KNOCK_API_KEY=` con comentario: development en `.env.dev`, production sólo en `/srv/arandano/prod/.env`)

**Interfaces:**
- Produces:
  ```ts
  export type Destinatario = { id: string; email: string; name: string }
  export type Disparo = { workflow: string; destinatarios: Destinatario[]; tenant: string; data: Record<string, string | number>; idempotencia: string }
  export async function dispararWorkflow(d: Disparo, o: { apiKey: string; fetch?: typeof fetch; timeoutMs?: number }): Promise<void>
  ```
  Tira `Error` en respuesta no 2xx (con el status, sin el cuerpo de `data`) y en timeout (default `10_000`).

- [ ] **Step 1: Tests que fallan** (con un `fetch` falso que registra la llamada):
  - `manda POST a https://api.knock.app/v1/workflows/resumen-diario/trigger con Bearer, Idempotency-Key y body { recipients, tenant, data }` — asertar URL, método, los dos headers y `JSON.parse(body)` exacto.
  - `una respuesta 500 tira un error que nombra el status` — `rejects.toThrow(/500/)`.
  - `un fetch que no contesta tira por timeout` — `timeoutMs: 20`, `rejects.toThrow()`.
  - `el mensaje de error no incluye mails de los destinatarios` — con 500, el mensaje no contiene `@`.
- [ ] **Step 2:** `npx vitest run lib/notificaciones/knock.test.ts` → FAIL.
- [ ] **Step 3: Implementar** con `fetch` + `AbortSignal.timeout(timeoutMs)`; comentario de cabecera con el criterio (único archivo que conoce Knock, sin SDK, como `lib/leads/notificar.ts` y la Cloud API de Meta). Sin lectura de `process.env` acá: la clave la pasa quien llama.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat(notificaciones): puerto de Knock por HTTP directo`

---

### Task 3: El resumen de un local

**Files:**
- Create: `lib/notificaciones/resumen-diario.ts`
- Test: `test/resumen-diario.test.ts` (base efímera, patrón de `test/ventas.test.ts`: `urlOwner`/`urlApp`, `crearTenant`, `crearUsuario`, imports dinámicos después de setear `DATABASE_URL`)

**Interfaces:**
- Consumes: `metricasDelPeriodo` (`lib/dashboard/metricas.ts`), `prismaParaTenant` (`lib/tenant/prisma.ts`), `diaDeLaSemanaYFecha` (Task 1), `formatearPesosRedondos` (`lib/formato/mostrar.ts`), `dispararWorkflow`/`Disparo` (Task 2).
- Produces:
  ```ts
  export type Resumen = { dia: string; ars: Prisma.Decimal; usd: Prisma.Decimal; ventas: number }
  export async function resumenDelDia(prisma: ReturnType<typeof prismaParaTenant>, dia: string): Promise<Resumen>
  export function datosDelMail(r: Resumen, subdominio: string): { fecha: string; ars: string; usd: string; ventas: number; url: string }
  export function claveDeIdempotencia(tenantId: string, dia: string, prueba: boolean): string
  export type Resultado = 'enviado' | 'sin_ventas' | 'sin_duenos'
  export async function enviarResumen(
    t: { id: string; subdominio: string },
    dia: string,
    o: { apiKey: string; a?: string; aunqueSeaCero?: boolean; disparar?: typeof dispararWorkflow },
  ): Promise<Resultado>
  ```
  `enviarResumen` lee los dueños activos con `prismaParaTenant(t.id)`; con `o.a`, el único destinatario es `{ id: 'prueba:' + o.a, email: o.a, name: o.a }` y la clave lleva `:prueba`. El workflow es la constante exportada `WORKFLOW_RESUMEN = 'resumen-diario'`.

- [ ] **Step 1: Tests que fallan**
  - `resumenDelDia da lo mismo que metricasDelPeriodo para ese día` — dos ventas en pesos y una en dólares el día `D`; `ars`/`usd`/`ventas` iguales a `cobrado.ars`/`cobrado.usd`/`cobradas` de `metricasDelPeriodo(prisma, { desde: D, hasta: D })`.
  - `una venta anulada no suma ni cuenta` — anular una; `ventas` baja en 1 y `ars` en su monto.
  - `una venta del día anterior no entra` — venta a las 23:30 ART de `D−1` fuera del resumen de `D`.
  - `datosDelMail` — `{ dia: '2026-12-25', ars: 1284500, usd: 320, ventas: 23 }`, subdominio `flor` → `{ fecha: 'viernes 25/12', ars: '$ 1.284.500', usd: 'US$ 320', ventas: 23, url: 'https://flor.arandano.app/ventas?desde=2026-12-25&hasta=2026-12-25' }`.
  - `todo en dólares: ars '$ 0' y usd presente`; `usd cero → ''`.
  - `claveDeIdempotencia('t', '2026-12-25', false) === 'resumen-diario:t:2026-12-25'` y con `true` termina en `:prueba`.
  - `enviarResumen sin ventas no dispara` → `'sin_ventas'`, `disparar` no llamado; con `aunqueSeaCero` sí dispara.
  - `enviarResumen manda a los DUENO activos y no al EMPLEADO ni al desactivado` — destinatarios exactos.
  - `sin dueños activos → 'sin_duenos'` sin disparar.
  - `con a: un solo destinatario y clave :prueba`.
- [ ] **Step 2:** `npx vitest run test/resumen-diario.test.ts` → FAIL.
- [ ] **Step 3: Implementar.** `usd` con `Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 })`. Cero = `ars.isZero() && usd.isZero()` (no `ventas === 0`: una venta de monto cero existe pero no es noticia — dejarlo comentado).
- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat(notificaciones): resumen diario de un local`

---

### Task 4: El workflow en Knock, versionado

**Files:**
- Create: `knock/workflows/resumen-diario/workflow.json` (+ `knock/workflows/resumen-diario/email_1/html_body.html` si la CLI lo separa)
- Create: `knock/README.md` (cómo se sube: `KNOCK_SERVICE_TOKEN` de `.env.dev`, sólo `--environment=development`; la promoción a production es paso manual del rollout)
- Test: `knock/workflow.test.ts`

**Interfaces:**
- Consumes: `datosDelMail` (Task 3).

- [ ] **Step 1: Bajar el formato real.** `npx -y @knocklabs/cli workflow pull prueba --environment=development --service-token "$KNOCK_SERVICE_TOKEN" --knock-dir "$CLAUDE_JOB_DIR/tmp/knock"` (el workflow `prueba` ya existe) y copiar su estructura; confirmar flags con `--help`. No commitear `prueba`.
- [ ] **Step 2: Test que falla** — `las variables data.* del template son exactamente las claves de datosDelMail`: leer `workflow.json` (y el html si está aparte), extraer `/data\.(\w+)/g` del asunto y el cuerpo, comparar como conjunto con `Object.keys(datosDelMail(resumenDeEjemplo, 'x'))`. Y `el paso de email usa el canal resend`.
- [ ] **Step 3:** `npx vitest run knock/workflow.test.ts` → FAIL.
- [ ] **Step 4: Escribir el workflow**: asunto `Tus ventas del {{ data.fecha }}`; cuerpo HTML sobrio sin imágenes dentro del layout `default`: la fecha, `{{ data.ars }}` y `{% if data.usd != "" %}{{ data.usd }}{% endif %}`, `{{ data.ventas }} {% if data.ventas == 1 %}venta{% else %}ventas{% endif %}`, y el link `Ver el día en Arándano →`.
- [ ] **Step 5:** → PASS.
- [ ] **Step 6: Subir a development y probar**: `workflow push resumen-diario --environment=development --commit` con el service token; trigger de prueba con `dispararWorkflow` (o curl) a una casilla real con datos de ejemplo; verificar con `GET /v1/users/<id>/messages` que el paso de email quedó `sent`. Pedirle al dueño que confirme el mail.
- [ ] **Step 7: Commit** `feat(knock): workflow resumen-diario versionado`

---

### Task 5: El script

**Files:**
- Create: `scripts/resumen-diario.mts`
- Test: `scripts/resumen-diario.test.ts`

**Interfaces:**
- Consumes: `diaCerrado` (Task 1), `enviarResumen` (Task 3), `accesoEfectivo` (`lib/suscripcion/acceso.ts`).
- Produces:
  ```ts
  export type Opciones = { dia?: string; subdominio?: string; a?: string; aunqueSeaCero: boolean }
  export function leerOpciones(argv: string[]): Opciones   // tira con flag desconocido o --dia que no es ES_FECHA
  export async function resumirTodos(e: {
    cliente: pg.Client; ahora: Date; opciones: Opciones;
    enviar: (t: { id: string; subdominio: string }, dia: string) => Promise<Resultado>
  }): Promise<{ dia: string | null; enviados: number; salteados: number; fallidos: number }>
  ```
  Mismo esqueleto que `scripts/reconciliar-cobros.mts`: lista de tenants como owner (`MIGRATE_DATABASE_URL`), cálculo con el rol de la app (`DATABASE_URL`, import dinámico de `lib/db.ts`). Bloque `main` exige `MIGRATE_DATABASE_URL`, `DATABASE_URL` y `KNOCK_API_KEY` (error explícito y `exit(1)` si falta alguna). `process.exitCode = 1` si `fallidos > 0`. Log por tenant con `tenant_id` y resultado, nunca mails.

- [ ] **Step 1: Tests que fallan**
  - `leerOpciones` — `['--dia=2026-12-25','--subdominio=flor','--a=x@y.z','--aunque-sea-cero']` → objeto exacto; `--dia=25/12` y `--otro` tiran.
  - `sin --dia y fuera de hora no manda nada` — `ahora` 15:00 ART → `{ dia: null, enviados: 0 }`, `enviar` no llamado.
  - `a las 00:00 UTC recorre los tenants con el día cerrado` — dos tenants, `enviar` llamado con `'2026-12-25'` para los dos.
  - `--dia manda ese día aunque sea de tarde`.
  - `--subdominio sólo ese tenant`.
  - `saltea SUSPENDIDO y suspendido_por_pago; incluye TRIAL y gracia` — `accesoEfectivo(t, ahora)` ≠ `'suspendido'`/`'suspendido_por_pago'`.
  - `un tenant que tira no frena a los demás` — `enviar` tira para el primero → `fallidos: 1`, el segundo igual enviado.
  - Binario: `sin KNOCK_API_KEY sale con 1 y lo dice` — `execFile('npx', ['tsx','scripts/resumen-diario.mts'], { env sin la clave })`, patrón de `scripts/*.binario.test.ts`.
- [ ] **Step 2:** `npx vitest run scripts/resumen-diario.test.ts` → FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Probar contra dev**: con `.env.dev` cargado, `npx tsx scripts/resumen-diario.mts --subdominio=<tenant de dev con ventas sembradas> --dia=<un día con ventas> --a=<casilla real>`; el mail llega con los números del tablero de dev para ese día.
- [ ] **Step 6: Commit** `feat(scripts): resumen-diario recorre los locales y dispara`

---

### Task 6: El timer y el runbook

**Files:**
- Create: `scripts/resumen-diario.sh` (copia de la estructura de `scripts/aplicar-precios.sh`: `backup-comun.sh`, lock `/var/lock/arandano-resumen-diario.lock`, `sha_de_prod`, `variable_usable "$ARANDANO_PROD_ENV" KNOCK_API_KEY`, `ARANDANO_DMS_RESUMEN_URL`, `correr_en_prod <sha> resumen-diario.mts "$@"` —los flags del `.sh` pasan al `.mts`—, `ping_dms` sólo si salió 0 **y** se corrió sin flags: una corrida a mano no cuenta como la del timer)
- Modify: `scripts/setup-host.sh` (`setup_resumen_timer`, con las unidades de *Global Constraints*; comentario con la hora: 00:00 UTC = 21:00 ART, y por qué `Persistent=true` es seguro gracias a `diaCerrado`)
- Modify: `docs/runbook-stacks.md` (sección del resumen diario: el DMS, la corrida a mano con flags, cómo verlo en el journal)
- Modify: `docs/contexto/proximos-pasos.md` (entrada del ciclo: decisiones, descartes —schedule de Knock con fetch, pg-boss—, el rollout pendiente)
- Test: `scripts/resumen-diario.sh.test.ts` (patrón de `scripts/aplicar-precios.test.ts`)

- [ ] **Step 1: Tests que fallan** — `sin KNOCK_API_KEY en el .env de prod no corre y lo dice`; `sin ARANDANO_DMS_RESUMEN_URL no corre`; `KNOCK_API_KEY entre comillas se rechaza`; `si el .mts falla no pinga el DMS`; `con flags (corrida a mano) no pinga el DMS`. Más en `setup-host`: `el timer de resumen corre a las 00:00 UTC con Persistent=true` (grep sobre el script, como los tests existentes del host si los hay; si no, sobre el texto de la unidad).
- [ ] **Step 2:** → FAIL. **Step 3:** implementar. **Step 4:** → PASS.
- [ ] **Step 5: Gate completo**: `npm test` y `npx tsc --noEmit` en verde (un solo vitest a la vez entre worktrees).
- [ ] **Step 6: Commit** `feat(host): timer del resumen diario, con dead man's switch`

---

## Después del merge (rollout, con el dueño — no lo hace el ejecutor)

En este orden (spec, *Orden del rollout*):

1. `deploy.sh` (el código no hace nada solo: el timer todavía no existe).
2. El dueño carga `KNOCK_API_KEY` de Production en `/srv/arandano/prod/.env` y crea el check de healthchecks para `ARANDANO_DMS_RESUMEN_URL` en `/etc/arandano/backup.env`.
3. Promover `resumen-diario` a production (dashboard de Knock o `knock commit promote`).
4. Corrida a mano: `scripts/resumen-diario.sh --subdominio=<canario> --dia=<ayer> --a=<mail del dueño> --aunque-sea-cero`; el mail llega.
5. `setup-host.sh` instala el timer; a las 21:00 ART siguientes, mirar el journal y los mails de un local real.
