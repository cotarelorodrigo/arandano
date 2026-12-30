# Plan — Registro público con prueba de 7 días

Spec (autoridad): `docs/superpowers/specs/2026-12-19-registro-publico-design.md`.
Rama: `worktree-registro-publico`.

## Global Constraints

- El spec manda. Toda decisión no cubierta va comentada en el código con su porqué (convención del repo: comentarios en español que explican el porqué y el límite).
- **Un solo vitest a la vez**: el Postgres de tests tiene nombre fijo. Correr sólo los archivos de test del task (`npx vitest run <archivos>`), y la suite completa sólo en el último task.
- Tests contra Postgres reales, con los helpers que ya existen (`test/datos.ts`, `test/global-setup.ts`); nada de mocks de la base.
- `/sign-up/email` sigue en `RUTAS_HTTP_DESHABILITADAS` y `app/api/auth/registro-publico.test.ts` sigue verde.
- `arandano_app` no gana ningún privilegio directo sobre `tenants`, `users`, `accounts`, `tenant_modules` ni `registros_pendientes`: crear un negocio pasa SÓLO por las funciones `SECURITY DEFINER` de este ciclo.
- `SECURITY DEFINER` siempre con `SET search_path = public, pg_temp`, `REVOKE EXECUTE … FROM PUBLIC` en la migración y `GRANT EXECUTE` por nombre en `scripts/setup-db-roles.sh` con el patrón `to_regprocedure(...) IS NOT NULL`.
- Migración aditiva (expand/contract): nada se borra ni se renombra.
- Los logs (`log` de `lib/observabilidad/log.ts`) llevan ids, nunca mail, nombre ni token.
- El mail se normaliza a minúsculas antes de guardarlo (ver el comentario en `scripts/crear-tenant.mts`).
- La clave se hashea con `ctx.password.hash` de `auth.$context`, como `scripts/definir-clave.mts`, respetando `minPasswordLength`/`maxPasswordLength`.
- Los días de prueba salen de `DIAS_DE_TRIAL` (`lib/suscripcion/acceso.ts`): una sola fuente, se pasan como parámetro al SQL.
- La respuesta al registrarse y al reenviar es **idéntica** para un mail nuevo, uno con negocio y uno inexistente (anti-enumeración).
- Sin dependencias nuevas salvo que el task lo diga.
- Commits chicos en español, terminando con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Task 1: La prueba dura 7 días

- `DIAS_DE_TRIAL = 7` en `lib/suscripcion/acceso.ts`.
- Buscar con `grep -rn "5 días\|cinco días\|DIAS_DE_TRIAL"` en `app/`, `components/`, `lib/`, `scripts/`, `test/` y en los docs vivos (`docs/pantallas.md`, `docs/contexto/`, el spec `2026-12-03-funciones-por-plan-design.md` sólo si describe el comportamiento vigente); actualizar los textos que se refieren a la duración de la prueba. No tocar entradas históricas de `docs/contexto/proximos-pasos.md` (son historia: se le suma una línea en el Task 9).
- Test: un test que afirme `DIAS_DE_TRIAL === 7`; `scripts/crear-tenant.test.ts` sigue verde.

## Task 2: Tabla y funciones de la base

Migración `prisma/migrations/<timestamp>_registro_publico/migration.sql` (y el modelo Prisma correspondiente `RegistroPendiente` @@map `registros_pendientes`), siguiendo la forma de `prisma/migrations/20260808203015_resolver_tenant/migration.sql`.

Tabla `registros_pendientes` con las columnas del spec (*Datos*): `id uuid`, `token_hash text unique not null`, `nombre_negocio text null`, `subdominio text not null`, `modulos modulo[] not null default '{}'`, `duenio_nombre text null`, `email text null`, `password_hash text null`, `plan_id` null con FK a `planes_comerciales`, `creado_en`, `vence_en`, `confirmado_en null`, `tenant_id uuid null` (sin FK). Índice único parcial: un pendiente sin confirmar por `email`. Sin RLS (no tiene `tenant_id`); entrada en `SIN_TENANT_ID` de `test/rls-cobertura.test.ts` explicando que la protege el privilegio. `REVOKE ALL` para `arandano_app` (verificar que `setup-db-roles.sh` no se lo otorgue por default privileges; si lo hace, revocarlo explícitamente ahí).

Funciones (firma y semántica exactas en el spec, *Funciones*):
- `subdominio_disponible(p_subdominio text) → boolean` — STABLE.
- `registrar_pendiente(p_token_hash, p_nombre_negocio, p_subdominio, p_modulos, p_duenio_nombre, p_email, p_password_hash, p_plan_id) → TABLE(id uuid, ya_tiene_negocio boolean, subdominio_existente text)`: purga filas con `vence_en < now() - 7 días`; si el mail es `DUENO` de algún tenant (comparando en minúsculas) devuelve `(null, true, <subdominio de ese tenant, el más antiguo>)` sin insertar; si no, borra el pendiente sin confirmar del mismo mail e inserta con `vence_en = now() + 24 h`.
- `reenviar_confirmacion(p_email text, p_token_hash_nuevo text) → TABLE(accion text, id uuid, subdominio text)`: `ya_tiene_negocio` (con el subdominio existente) | `rotado` (con el subdominio del pendiente)  — `rotado` pisa `token_hash` del pendiente vivo sin confirmar y renueva `vence_en`; si no hay nada, `nada`.
- `registro_por_token(p_token_hash text) → TABLE(estado text, nombre_negocio text, subdominio text)` — STABLE; `estado` ∈ `pendiente` | `vencido` | `confirmado` | `inexistente`. La usa la página GET de confirmación (Task 7) para mostrar qué se va a crear sin confirmar nada.
- `confirmar_registro(p_token_hash text, p_subdominio_nuevo text, p_dias_trial int) → TABLE(resultado text, subdominio text, email text, plan_id uuid)`: `SELECT … FOR UPDATE`; `inexistente`, `vencido`, `ya_confirmado` (devuelve el subdominio de la fila), `subdominio_tomado` (captura `unique_violation`, deja la fila intacta), `subdominio_invalido` (si `p_subdominio_nuevo` no cumple el formato: replicar en SQL la regex de `validarSubdominio` y la lista de reservados — o validarlo sólo en la app y documentar por qué alcanza; ruling del implementer, comentado), `ok`. En `ok`: inserta `tenants` (`estado 'TRIAL'`, `acceso_hasta = now() + p_dias_trial días`), `users` (`rol 'DUENO'`, `email_verificado true`), `accounts` (`provider_id 'credential'`, `account_id` = id del usuario, `password` = hash; mirar `scripts/definir-clave.mts` y `createAccount` para el formato exacto), `tenant_modules`; después vacía la fila (`email`, `duenio_nombre`, `nombre_negocio`, `password_hash` a NULL) y setea `confirmado_en`, `tenant_id` y el subdominio efectivo.
- Las cinco: `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `REVOKE EXECUTE FROM PUBLIC`; grant en `setup-db-roles.sh`.

Tests (archivo nuevo `test/registro-pendiente.test.ts`, conectando como `arandano_app` para llamar y como owner para inspeccionar):
- privilegio: `arandano_app` no puede `SELECT`/`INSERT`/`UPDATE`/`DELETE` en `registros_pendientes`, ni `INSERT` en `tenants`; sí puede ejecutar las cinco funciones.
- `registro_por_token`: los cuatro estados.
- `registrar_pendiente`: inserta; mismo mail reemplaza; mail de dueño existente devuelve `ya_tiene_negocio` y no inserta; purga vencidos viejos.
- `reenviar_confirmacion`: los tres casos; el token viejo deja de confirmar.
- `confirmar_registro`: `ok` crea las cuatro cosas con `acceso_hasta` ≈ now + `DIAS_DE_TRIAL` y vacía la fila; `vencido`; `inexistente`; segundo llamado `ya_confirmado` con el subdominio; `subdominio_tomado` deja la fila y un reintento con `p_subdominio_nuevo` libre da `ok`.
- `setup-db-roles.test.ts` y `rls-cobertura.test.ts` verdes.

## Task 3: Puerto de avisos (Knock)

- `lib/avisos/puerto.ts`: `PuertoAvisos { enviar(workflow: string, destinatario: { id: string; email: string }, datos: Record<string, string>): Promise<void> }` (tira en error).
- `lib/avisos/knock.ts`: implementación por HTTP directo (`fetch`, sin SDK, como `lib/suscripcion/` con Mercado Pago): `POST https://api.knock.app/v1/workflows/{workflow}/trigger`, `Authorization: Bearer ${KNOCK_API_KEY}`, body `{ recipients: [{ id, email }], data }`; timeout corto (`AbortSignal.timeout`, ~10 s); error claro si falta `KNOCK_API_KEY`; status no-2xx → error sin incluir el body en el mensaje si pudiera traer el mail.
- `lib/avisos/index.ts`: `avisos()` devuelve la implementación real, sustituible en tests (seguir cómo `lib/suscripcion/` inyecta su puerto de Mercado Pago).
- Fake para tests (`test/avisos-falso.ts` o similar) que guarda los envíos.
- Constantes de workflow: `WORKFLOW_CONFIRMAR_REGISTRO = 'confirmar-registro'`, `WORKFLOW_YA_TENES_NEGOCIO = 'registro-ya-tenes-negocio'`.
- Tests: arma bien el request (con `fetch` interceptado), propaga error no-2xx, falta de key.

## Task 4: Lógica del registro (`lib/registro/`)

- `rubros.ts`: `RUBROS = { celulares: { etiqueta: 'Celulares / servicio técnico', modulos: ['ORDENES_DE_TRABAJO'] }, otro: { etiqueta: 'Otro comercio', modulos: [] } }` con comentario de que es la semilla de los presets.
- `sugerir-subdominio.ts`: nombre → minúsculas, sin acentos (NFD), sólo `[a-z0-9-]`, guiones colapsados y recortados, recortado al largo máximo de `validarSubdominio`. Test de tabla.
- `limite.ts`: freno de 5 por hora por IP, cubo propio, mismo mecanismo que `lib/leads/limite.ts` (reusar/extraer lo común si es limpio; si no, hermano con comentario), con revertir.
- `registrar.ts`: `registrar(entrada, { avisos, ahora? })` — valida (nombre, subdominio con `validarSubdominio`, rubro conocido, nombre del dueño, mail con arroba, clave en el rango de Better Auth, plan existente o null), normaliza mail, genera token (32 bytes `crypto.randomBytes`, base64url) y guarda sha256 hex, hashea clave con `ctx.password.hash`, llama `registrar_pendiente`, y manda `confirmar-registro` (datos: `negocio`, `direccion` = `<sub>.<DOMINIO_BASE>`, `link` = `https://<DOMINIO_BASE>/registro/confirmar?token=<token>`) o `registro-ya-tenes-negocio` (datos: `direccion` del negocio existente, que devuelve la función, y `link` a su login). Devuelve `{ ok: true }` igual en los dos casos, o `{ ok: false, error }` sólo para errores de validación o de envío.
- `reenviar.ts`: igual, contra `reenviar_confirmacion`.
- `confirmar.ts`: `confirmar(token, subdominioNuevo?)` → hashea, llama `confirmar_registro` con `DIAS_DE_TRIAL`, devuelve el resultado tipado.
- La URL base: leer cómo el repo arma URLs de tenant (`DOMINIO_BASE`, `lib/auth/origen.ts`) y usar lo mismo; en dev el esquema/puerto pueden diferir.
- Tests (con el fake de avisos, contra la base): registrar manda el mail correcto con link que confirma; mail con negocio manda el otro y la respuesta es idéntica; validaciones; Knock que falla → `ok:false` y freno revertido; **después de confirmar, `auth.api.signInEmail` (o el endpoint) entra con la clave del formulario en ese tenant**.

## Task 5: Diseño de las pantallas (controller, con Juice)

El controller genera con Juice la dirección de `/registro`, "Revisá tu mail" y `/registro/confirmar` (con sus estados), con la paleta violeta de la landing, mobile primero, y guarda el HTML en `docs/diseno/registro/` como referencia del Task 6. No es un task de implementer.

## Task 6: Pantalla de registro (`app/registro/`)

- `page.tsx` sólo en el ápex (resolver como `app/page.tsx` con `tenantDelRequest`; en host de tenant `notFound()`); lee `?plan=` y los planes con `preciosDePlanes`.
- `formulario.tsx` (cliente): los campos del spec, subdominio sugerido del nombre hasta que la persona lo edite, chequeo en vivo de disponibilidad (server action que llama `subdominio_disponible` + `validarSubdominio`, con debounce), rubro con control segmentado, plan (probar gratis / planes con precio), mostrar/ocultar clave como `/login`, honeypot como `app/sitio/acciones.ts`.
- `acciones.ts`: `registrarse` y `reenviar`, con el freno por IP; estado "Revisá tu mail" con el mail tipeado y botón reenviar.
- Componentes shadcn del repo; tokens del sistema de diseño (`test/sistema-de-diseno.test.ts` debe seguir verde); seguir el diseño del Task 5.
- Tests: 404 en host de tenant; render; acción con honeypot; respuesta idéntica; freno.

## Task 7: Confirmación (`app/registro/confirmar/`)

- GET muestra "Vas a crear *Nombre* en *sub*.arandano.app" + botón; NO confirma (comentario: escáneres de links).
- Server action POST: `confirmar`; `ok`/`ya_confirmado` → `redirect` a `https://<sub>.<DOMINIO_BASE>/login?email=<mail>` y, si hay `plan_id`, `&siguiente=/suscripcion?plan=<id>` (en `ya_confirmado` sin mail: sólo al login); `vencido`/`inexistente` → pantalla con link a `/registro`; `subdominio_tomado` → campo único de subdominio que reintenta con el mismo token.
- El GET usa `registro_por_token` (Task 2) para mostrar el nombre y el subdominio; si el estado no es `pendiente`, muestra directamente el caso correspondiente.
- Sólo en el ápex.
- Tests de cada caso.

## Task 8: `/login` y `/suscripcion` aceptan los parámetros

- `/login?email=` precarga el mail (sólo como valor inicial del input).
- `/login?siguiente=`: después de entrar, si el valor es exactamente `/suscripcion` o `/suscripcion?plan=<uuid>` va ahí; cualquier otro valor se ignora y se usa `destinoAlEntrar`. Test con `//evil.com`, `https://…`, `/suscripcion/../x`.
- `/suscripcion?plan=<id>` preselecciona ese plan en `ElegirPlan` si existe.
- Tests.

## Task 9: Landing, deploy y cierre

- Landing (`app/sitio/`): CTA principal "Probar 7 días gratis" → `/registro`; cada card de Planes "Empezar con este plan" → `/registro?plan=<id>`; el formulario de lead pasa a secundario ("¿Preferís que te contactemos?"). Ajustar los tests de la landing.
- `docker/compose.prod.yml`: `KNOCK_API_KEY: ${KNOCK_API_KEY}` en el environment de la app (mirar cómo van `MP_*`); stage/ensayo sin key (el registro ahí falla al mandar, y está bien: lo dice el smoke). Revisar `compose.dev.yml` (la regla: no pisar con vacío lo de `.env.dev`).
- `scripts/smoke.sh`: caso `/registro` responde 200 en el ápex con el formulario.
- Entrada en `docs/contexto/proximos-pasos.md` (qué quedó, decisiones con autor, lo pendiente: workflows en Knock prod, recupero de clave, aviso de fin de prueba).
- Suite completa, `npx tsc --noEmit`, `npm run lint`.
