# Registro público con prueba de 7 días — diseño

> 2026-12-19. Decisiones marcadas *(dueño)* las tomó el dueño del producto en la
> conversación; las marcadas *(llamada propia)* son de quien escribe y están
> para revisar.

## Intención

Que cualquiera pueda dar de alta su negocio desde `arandano.app`, sin hablar
con nadie, y probar la app **7 días sin pagar** *(dueño)*. Quien ya está
decidido puede **arrancar pagando un plan** en el mismo alta *(dueño)*.

Hasta hoy el alta es manual (`npm run tenant:crear`) y el registro está
apagado a propósito: `/sign-up/email` en `RUTAS_HTTP_DESHABILITADAS`
(`lib/auth/opciones.ts`), con `app/api/auth/registro-publico.test.ts`
afirmándolo. El ciclo de cobro (spec `2026-12-02-suscripcion-mercado-pago`) se
hizo para tener el cobro listo **antes** de abrir el registro y lo dejó fuera
de alcance. Este ciclo es ése.

## Lo que ya existe y se reusa

- **Trial y cobro.** Un local con `acceso_hasta` no nulo y sin plan está en
  prueba; al vencer tiene 10 días de gracia y después queda suspendido por
  pago, entrando sólo el dueño a `/suscripcion` (`lib/suscripcion/acceso.ts`).
  Desde el trial, suscribirse cobra en el momento.
- **La prueba da lo de Profesional** (spec `2026-12-03-funciones-por-plan`,
  regla 3.4).
- **Knock + Resend**, configurados fuera del repo y probados en Development
  (canal `resend`, from `avisos@arandano.app`). Todavía no hay código de Knock
  en el repo: este ciclo es su primer uso.
- **El freno por IP** de la landing (`lib/leads/limite.ts`) y el honeypot de
  `app/sitio/acciones.ts`.
- **`validarSubdominio`** y `SUBDOMINIOS_RESERVADOS` (`lib/tenant/subdominio.ts`).

## Objetivos

1. Alta autoservicio en una pantalla del ápex, `arandano.app/registro`.
2. Mail confirmado antes de que el negocio exista.
3. Prueba de **7 días** (hoy 5) *(dueño)*.
4. Opción de elegir plan y pagar enseguida *(dueño)*.
5. La landing lleva al registro como acción principal.

## No objetivos

- Datos demo y presets de rubro: el negocio nace vacío. Los presets son su
  propio ciclo.
- Recupero de contraseña. Ahora hay proveedor de mail y es el paso natural
  siguiente, pero es su propio ciclo (reabre `/request-password-reset` y
  `/reset-password`, hoy deshabilitados).
- Mails de "tu prueba vence en N días". Mismo motivo.
- Campanita in-app de Knock.
- Configurar ARCA en el alta: sigue siendo un paso posterior y no autoservicio
  (`docs/pantallas.md`, *El alta no es autoservicio*).

## Anti-objetivos (sería un fracaso aunque funcione)

- **Que el registro deje negocios creados sin mail confirmado**, o subdominios
  tomados por mails falsos.
- **Reabrir el registro de Better Auth.** `/sign-up/email` sigue deshabilitado
  y su test sigue en verde.
- **Que la app gane privilegio general sobre `tenants`**: el único camino de la
  app para crear un negocio es una función acotada (abajo).
- **Que el formulario sirva para enumerar mails** ("ese mail ya tiene cuenta").
- **Que un error de Knock deje a alguien sin saber qué pasó.**
- **Un formulario largo.** Seis campos es el techo; la landing ya pasó de cinco
  campos a uno por fricción.

## Enfoques considerados

1. **Registro pendiente que se convierte en negocio al confirmar** — elegido
   *(dueño)*. El formulario guarda una fila en una tabla sin `tenant_id` con
   datos, hash de la clave, plan elegido y hash de un token que vence; el link
   del mail llama a una función de Postgres `SECURITY DEFINER` que crea negocio,
   dueño, credencial y módulos en una transacción. No queda nada creado sin
   confirmar; el registro de Better Auth sigue cerrado. Costo: crear un tenant
   deja de ser sólo una operación de operador, y esa función es la pieza más
   sensible del ciclo.
2. **Crear el negocio al registrarse en estado "sin confirmar".** Más simple,
   pero deja negocios basura y subdominios tomados, y pide un job de limpieza
   (no hay pg-boss).
3. **Registro propio de Better Auth con verificación.** Descartado: un usuario
   no existe sin tenant, y obliga a reabrir `/sign-up/email`.

## El flujo

```
arandano.app/registro
  ├─ formulario → registrarPendiente()  → mail "Confirmá tu negocio" (Knock)
  │                                      → pantalla "Revisá tu mail"
  └─ link del mail: arandano.app/registro/confirmar?token=…
        → confirmar_registro(hash)  → crea tenant + dueño + credencial + módulos
        → redirect a https://<sub>.arandano.app/login?email=<mail>
              (si eligió plan: después del login va a /suscripcion?plan=<id>)
```

### La pantalla de registro

```
Probá Arándano 7 días gratis
Nombre del negocio   [Celulares Flor        ]
Tu dirección         [celularesflor].arandano.app   ← sugerido del nombre, editable
Rubro                (•) Celulares / servicio técnico  ( ) Otro comercio
Tu nombre            [Flor Gómez            ]
Mail                 [flor@...              ]
Contraseña           [••••••••              ]
Plan                 (•) Probar 7 días gratis
                     ( ) Empezar con Negocio / Profesional / Básico   ← con precio
                     [ Crear mi negocio ]
```

- El plan llega preseleccionado si se entra desde una card de Planes de la
  landing (`/registro?plan=<id>`) *(llamada propia)*.
- **El subdominio se sugiere del nombre** (minúsculas, sin acentos ni espacios)
  y se valida en vivo contra `validarSubdominio` y contra
  `subdominio_disponible()` *(llamada propia)*.
- **Rubro → módulos** *(llamada propia, confirmada en la conversación)*:
  "Celulares / servicio técnico" activa `ORDENES_DE_TRABAJO`; "Otro comercio",
  ninguno (núcleo solo). Es la semilla de los presets: una tabla en código, no
  un `if`.
- Contraseña: mismo mínimo que Better Auth (`minPasswordLength` de
  `OPCIONES_BASE`), con mostrar/ocultar como `/login`.
- Honeypot como el de la landing.
- Sólo en el ápex. En un host de tenant, `/registro` da 404.
- Diseño: sale de Juice con la paleta violeta de la landing (memoria del
  proyecto: *Diseñar con Juice primero*), y tiene que leerse en un celular,
  que es por donde llega la mayoría.

### Después de mandar

Siempre la misma respuesta: **"Te mandamos un mail a flor@… para confirmar.
Vence en 24 horas."**, con "¿No te llegó? Reenviar". Reenviar manda **sólo el
mail** a `reenviar_confirmacion(email)`, que hace lo mismo que el alta sin
tocar los datos: si hay un pendiente vivo para ese mail, **rota el token**
(el link anterior deja de servir) y la app manda el mail con el nuevo; si el
mail ya es dueño, manda el mail de "ya tenés un negocio"; si no hay nada, no
hace nada. La pantalla responde igual en los tres casos y cuenta contra el
freno *(llamada propia, de la revisión)*. Lo mismo hace el "Probá de nuevo"
cuando Knock falla. La respuesta no cambia según si el mail ya
tiene un negocio: en ese caso el mail que sale es otro ("Ya tenés un negocio en
x.arandano.app — entrá desde ahí"), y la pantalla no lo delata.

### El mail

Workflow de Knock `confirmar-registro`, sólo canal `resend`. Destinatario
inline (`{ id: 'registro:<idPendiente>', email }`), sin identificar un usuario
de Knock permanente: todavía no es usuario de nada. Datos: nombre del negocio,
dirección, link. **Knock guarda ese destinatario como usuario, con su mail**,
y no se lo borra al purgar *(llamada propia, de la revisión)*: es el registro
de un mail transaccional que la persona pidió, igual que el log de Resend, y
borrarlo agrega una llamada más que puede fallar a cambio de nada que el
producto use. Se reconsidera si alguien pide la baja de sus datos. Un segundo workflow `registro-ya-tenes-negocio` para el caso
de mail existente *(llamada propia: dos workflows y no uno con condicional,
para que cada plantilla se lea sola)*.

### Al confirmar

`/registro/confirmar?token=…` (página del ápex) **no confirma al abrirse**:
muestra el negocio que se va a crear y un botón "Confirmar y crear mi negocio".
El POST hashea el token y llama a `confirmar_registro` *(llamada propia, de la
revisión)*: los escáneres de links del correo (Outlook Safe Links, gateways
corporativos) abren el GET antes que la persona, y si el GET confirmara, la
persona llegaría a un link ya usado. Casos:

| Resultado | Pantalla |
|---|---|
| ok | redirect al login del subdominio con el mail precargado |
| token vencido o inexistente | "El link venció. Volvé a registrarte." + botón |
| ya confirmado (segundo click) | redirect al login del subdominio igual |
| subdominio tomado entre medio | "Alguien tomó *x* mientras tanto": un solo campo para elegir otro, que vuelve a llamar a `confirmar_registro` con el mismo token y el subdominio nuevo y confirma en el acto — el token ya prueba que el mail es suyo |

**Por qué al login y no entrando ya logueado** *(llamada propia)*: las cookies
son host-only (`crossSubDomainCookies: false`), así que la sesión tendría que
nacer en el subdominio con un ticket de un solo uso — superficie nueva de
creación de sesión por fuera de Better Auth. La clave la acaba de tipear; el
costo es tipearla una vez más. Se reconsidera si la conversión del alta muestra
que se pierde gente ahí.

**El que eligió plan**: el login lleva un `siguiente=/suscripcion?plan=<id>`,
y `/suscripcion` preselecciona ese plan. `siguiente` sólo acepta esa ruta (lista
cerrada: sin open redirect). **El negocio nace en prueba igual** *(llamada
propia)*: si abandona el checkout de Mercado Pago, tiene sus 7 días como
cualquiera; si paga, la regla existente cobra en el momento y los días de
prueba no se acreditan.

## Datos

### Tabla `registros_pendientes` (migración aditiva)

Tiene una columna `tenant_id` (la marca de qué local nació del token, abajo),
así que `test/rls-cobertura.test.ts` le exige RLS como a toda tabla con esa
columna: lleva la policy `tenant_aislamiento` de siempre y **no** entra en
`SIN_TENANT_ID`. Es una capa extra, no la defensa: las funciones corren como
el owner, que no está sujeto a sus propias policies, y lo que de verdad la
protege es el `REVOKE ALL` de `scripts/setup-db-roles.sh`.
**La app no tiene ningún privilegio directo sobre ella**: ni `INSERT` ni
`SELECT`. Todo pasa por funciones.

| Columna | Tipo | Nota |
|---|---|---|
| `id` | uuid | |
| `token_hash` | text unique | sha256 del token; el token nunca se guarda |
| `nombre_negocio` | text | |
| `subdominio` | text | ya validado |
| `modulos` | modulo[] | resuelto desde el rubro en la app |
| `duenio_nombre` | text | |
| `email` | text | en minúsculas (ver el comentario de `crear-tenant.mts`) |
| `password_hash` | text | con `ctx.password.hash` de Better Auth, como `scripts/definir-clave.mts` — no `hashPassword` suelto, que divergiría si algún día se configura otro hasher |
| `plan_id` | uuid null → `planes_comerciales` | null = probar gratis |
| `creado_en`, `vence_en` | timestamptz | `vence_en = creado_en + 24 h` |

Más dos columnas para después de confirmar: `confirmado_en timestamptz null`
y `tenant_id uuid null` (sin FK a propósito: no es dato del tenant, es la
marca de que este token ya se usó).

Un mail tiene a lo sumo **un** pendiente vivo: registrarse de nuevo con el
mismo mail reemplaza la fila (último gana) *(llamada propia)*. **Al confirmar
la fila no se borra: se vacía** — `email`, `duenio_nombre`, `nombre_negocio` y
`password_hash` pasan a NULL, y quedan `token_hash`, `subdominio`,
`confirmado_en` y `tenant_id` hasta `vence_en` *(llamada propia, de la
revisión)*. Es lo que permite que un segundo click lleve al login correcto
sin guardar datos personales. Los vencidos hace más de 7 días (confirmados o
no) se borran dentro de `registrar_pendiente` — sin job.

### Funciones (`SECURITY DEFINER`, dueño `arandano_owner`, `search_path` fijo)

`EXECUTE` otorgado por nombre en `setup-db-roles.sh`, como `resolver_tenant`.

- `subdominio_disponible(sub text) → boolean`: no existe en `tenants`. (Los
  pendientes **no** reservan: el primero que confirma gana.)
- `registrar_pendiente(...) → (id uuid, ya_tiene_negocio boolean)`: purga
  vencidos, reemplaza el pendiente del mismo mail, inserta. `ya_tiene_negocio`
  = el mail es `DUENO` de algún tenant; en ese caso **no** inserta y la app
  manda el otro mail.
- `reenviar_confirmacion(email text) → (accion, id)`: `accion` es
  `rotado` (con el token nuevo, que la app genera y pasa hasheado:
  `reenviar_confirmacion(email, token_hash_nuevo)`), `ya_tiene_negocio` o
  `nada`.
- `confirmar_registro(token_hash text, subdominio_nuevo text null) → (resultado, subdominio, email, plan_id)`:
  en una transacción, con `SELECT … FOR UPDATE` sobre el pendiente: valida
  vigencia, crea `tenants` (`estado TRIAL`, `acceso_hasta = now() + 7 días`),
  `users` (`DUENO`, `email_verificado = true`), `accounts`
  (`provider_id 'credential'`, `account_id` = id del usuario, `password` = el
  hash) y `tenant_modules`, y vacía el pendiente (arriba). Con `subdominio_nuevo`,
  lo valida y lo usa en lugar del guardado. Un `unique_violation` sobre el
  subdominio devuelve `subdominio_tomado` y deja el pendiente intacto. Un
  token con `confirmado_en` devuelve `ya_confirmado` con el subdominio de la
  fila.

Los días de prueba viajan como parámetro desde `DIAS_DE_TRIAL`, igual que en
`crear-tenant.mts`: una sola fuente.

**Por qué el mail confirmado no abre otra prueba**: `registrar_pendiente`
rechaza un mail que ya es dueño. Alguien con dos negocios de verdad pide el
segundo por WhatsApp; es raro, y abrirlo es abrir pruebas infinitas con el
mismo mail.

## Código

- `lib/registro/` — `rubros.ts` (rubro → módulos), `sugerir-subdominio.ts`,
  `registrar.ts` (orquesta: valida, hashea, llama la función, manda el mail),
  `confirmar.ts`.
- `lib/avisos/knock.ts` — puerto `PuertoAvisos` con `enviar(workflow,
  destinatario, datos)` y su implementación por HTTP o `@knocklabs/node`
  *(al builder)*; un fake en tests. El nombre es genérico porque es el
  primer uso y no el último.
- `app/registro/page.tsx`, `formulario.tsx`, `acciones.ts`,
  `confirmar/page.tsx`.
- Landing: el CTA principal ("Probar 7 días gratis") y las cards de Planes
  ("Empezar con este plan") van a `/registro`; el formulario de contacto queda
  como secundario ("¿Preferís que te contactemos?").
- `/login`: acepta `?email=` (precarga) y `?siguiente=` (lista cerrada).
- `/suscripcion`: acepta `?plan=` (preselección).
- `DIAS_DE_TRIAL = 7`, y todo texto que diga "5 días" (landing, docs).

## Freno y abuso

- Freno por IP con el mismo mecanismo que `lib/leads/limite.ts`, cubo propio:
  **5 registros por hora por IP** *(llamada propia)*, revertido si el mail no
  sale. Reenviar cuenta.
- **Riesgo residual aceptado: el tiempo de respuesta de reenviar** *(llamada
  propia, de la revisión de la Task 4)*. Con un mail desconocido no hay nada que
  mandar, así que responde sin la ida y vuelta a Knock y es más rápido que con
  un mail que tiene pendiente o negocio. La respuesta es idéntica (también
  cuando Knock falla: reenviar responde ok siempre), pero el tiempo no. No se
  disimula: sondear un mail conocido le manda un mail real a su dueño, así que
  la sonda no es silenciosa, y el freno de 5 por hora la acota.
- Honeypot.
- Un mail = una prueba (arriba).
- El bot, que es lo caro, no corre en un local recién creado hasta que conecta
  un número por Kapso, y tiene su tope mensual: el riesgo de costo de un alta
  falsa es bajo. Se mira con la primera semana de registros.

## Errores

- **Knock falla**: el pendiente queda guardado, la pantalla dice "No pudimos
  mandarte el mail. Probá de nuevo en un rato" con el botón de reintentar, se
  revierte el freno, y se loguea con `log.error` (sólo id del pendiente, nunca
  mail ni nombre — regla de observabilidad).
- La función devuelve resultados, no excepciones, para los casos esperados;
  una excepción es un 500 de verdad.

## Configuración y deploy

- `KNOCK_API_KEY` en `docker/compose.prod.yml` (desde `.env`) y en
  `/srv/arandano/prod/.env`; el gate compara el compose.
- Los workflows `confirmar-registro` y `registro-ya-tenes-negocio` tienen que
  estar **commiteados en Production de Knock** antes del deploy. **Bloqueante
  del dueño**: la sk de prod la tiene él.
- Migración aditiva; `setup-db-roles.sh` otorga los `EXECUTE` después.
- Ventana de deploy: el registro es una ruta nueva (inerte hasta que la landing
  apunte), pero el cambio de la landing y de `/login` toca código en uso.

## Tests (los mínimos que atan las decisiones)

- `confirmar_registro`: crea las cuatro cosas; token vencido; doble click;
  subdominio tomado (no borra el pendiente); el dueño puede loguearse con la
  clave del formulario (`/api/auth/sign-in/email` real).
- `arandano_app` no puede `SELECT`/`INSERT` en `registros_pendientes` ni en
  `tenants` directo.
- `registrar_pendiente`: mismo mail reemplaza; mail de dueño existente no
  inserta; purga.
- Acción: la respuesta es idéntica con mail nuevo y mail existente; freno; el
  honeypot; Knock que falla revierte el freno.
- `/registro` da 404 en un host de tenant.
- `siguiente` fuera de la lista se ignora.
- `registro-publico.test.ts` sigue en verde.
- `DIAS_DE_TRIAL` es 7 y `crear-tenant` lo usa.
- Smoke: `/registro` responde en el ápex de stage.

## Lo que queda al builder

- Cliente de Knock: SDK o HTTP directo (el repo prefiere HTTP directo cuando el
  SDK no suma, como con Mercado Pago).
- Cómo se resuelve el ápex vs. tenant para `/registro` (seguir lo que hace
  `app/page.tsx`).
- Copy final de mails y pantallas.
