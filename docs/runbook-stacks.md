# Runbook: los stacks

| Stack | Levantar | Escucha en |
|---|---|---|
| dev | `docker compose -f docker/compose.dev.yml up -d` | `http://100.64.81.63:3000` |
| stage | `IMAGE_TAG=<sha> docker compose -f docker/compose.stage.yml up -d` | `http://100.64.81.63:3001` |
| ensayo | `IMAGE_TAG=<sha> docker compose -f docker/compose.ensayo.yml up -d` | `http://100.64.81.63:3002` |
| prod | `cd /srv/arandano/prod && docker compose up -d` | `https://<ip-pública>` (hoy sólo `https://localhost`, ver más abajo) |

`arandano-ensayo` es descartable, igual que stage: existe únicamente para que
`scripts/deploy.sh --objetivo=ensayo` corra la secuencia completa del gate
—incluida la promoción— sin tocar clientes. Escucha sólo en la IP de
Tailscale, nunca en internet. Ver *Deploy y rollback* más abajo.

## Reglas

- **Cuidado con `down -v` desde el workspace.** Los cuatro compose declaran `name:`, así que `-f` solo ya resuelve el proyecto correcto y `-p` es redundante. El riesgo real es otro: `docker compose -f docker/compose.prod.yml down -v`, tipeado desde `/root/arandano`, apunta a **los volúmenes de producción** — `arandano-prod_pgdata` incluido. Es un archivo de dev que borra datos de clientes. Antes de cualquier `down -v`, mirar **qué compose** dice el `-f`, no desde qué directorio se está corriendo.
- **`arandano-dev` se frena antes de que arranque el BUILD**, no antes de stage. La memoria no cierra de otra forma: prod (3200 MiB) + dev (2304) + el build (2048) + ~1.1 GB de sistema ≈ 8.5 GB sobre una caja de 7.6 GB. Con dev abajo el pico queda en ~7.5 GB, que es el número que documenta el presupuesto. Como el build es el primer paso del deploy y stage viene después, frenar dev al principio también cubre la regla vieja de que dev y stage no corren juntos (sus límites de CPU sumados pasan de un core: dev 0.75 + 0.25, stage 0.5 + 0.25). Se vuelve a levantar `arandano-dev` recién al terminar el deploy. `scripts/deploy.sh` ya hace esta secuencia solo, en su paso 6/18 y en el trap de limpieza — ver *Deploy y rollback* más abajo.
- Producción no se edita: se corre una imagen. Nada de editores en `/srv/arandano/prod/` — ese directorio sólo tiene `docker-compose.yml`, `.env`, el `Caddyfile` y los volúmenes, sin código fuente.
- **El `.env` de cada stack necesita `ARANDANO_SALUD_TOKEN`** (generado con `openssl rand -hex 32`), además de las credenciales de la base: sin él `/api/health` responde sólo el veredicto, el gate no recibe `info.sha` y `deploy.sh` **aborta antes de buildear**. Es requisito duro desde el cutover, no una opción — quien reconstruya `/srv/arandano/prod` o `/srv/arandano/ensayo` tiene que ponerlo en el `.env` nuevo. Rotarlo: ver *Rotar el token del healthcheck* más abajo.
- **El `.env` de cada stack necesita `BETTER_AUTH_SECRET`** (generado con `openssl rand -hex 32`), desde el ciclo de autenticación: es con lo que Better Auth firma las cookies de sesión (`lib/auth/para-tenant.ts`). Distinto por stack, como toda credencial — si dev y prod compartieran el secreto, una cookie fabricada en dev valdría contra los datos de clientes. En dev va en `.env.dev`; en stage va inline en `docker/compose.stage.yml` (Postgres efímero, mismo criterio que sus otras credenciales inline); en ensayo y en prod llega por el `.env` de cada uno, igual que `ARANDANO_SALUD_TOKEN` — quien reconstruya `/srv/arandano/prod` o `/srv/arandano/ensayo` tiene que ponerlo ahí. `scripts/verify-infra.sh env` comprueba que exista en dev y en prod, y que no coincidan, pero esa suite no la corre `deploy.sh` — el requisito duro es el preflight de abajo. `deploy.sh` **aborta antes de buildear** si falta en el `.env` del objetivo (`secreto_auth_presente`, junto a `token_salud` — mismo momento, mismo motivo). Es requisito duro porque, sin este chequeo, nada más del gate lo detecta: el healthcheck mira Postgres, el rol y el tenant, no autenticación, y los smoke tests corren contra `arandano-stage`, que lo lleva inline en su compose y no en un `.env` — un `/srv/arandano/prod/.env` sin la línea hubiera promovido y tageado una release con TODAS las páginas de tenant en 500 (Better Auth tira error al construir cualquier instancia por tenant sin el secreto). Hallazgo de la review de Task 11 sobre el gate que la propia task había armado — la misma clase de trampa que ya describen los *Bloqueantes antes del cutover de DNS* de `CLAUDE.md`.
- **`PUERTO_PUBLICO` es el puerto con el que el navegador llega a cada stack**, y Better Auth lo necesita para armar su `baseURL` (`lib/auth/origen.ts`). Vale `3000` en dev, `3001` en stage y `3002` en ensayo — el mismo puerto que cada uno publica en `ports` — y en **producción queda SIN DEFINIR a propósito**: 443 es implícito en `https://`, y ponerle un default ahí rompería el `baseURL` de prod en silencio. Va directo en el `environment:` de cada `docker/compose.*.yml`, no en ningún `.env` — no es una credencial, es topología del stack.
- Buildear siempre con el presupuesto de recursos puesto (ver la sección de abajo — el comando importa, las banderas "obvias" no hacen nada):

  ```bash
  docker build \
    --cgroup-parent=arandanobuild.slice \
    --resource memory=2g --resource cpu-quota=100000 \
    --target runtime \
    --build-arg GIT_SHA=$(git rev-parse --short HEAD) \
    -t arandano-app:$(git rev-parse --short HEAD) .
  ```

## `arandano-stage`: el Postgres es efímero por diseño

`arandano-stage` corre la imagen ya buildeada — nunca se rebuildea para esto — contra un Postgres propio en `tmpfs`, no contra la base de `arandano-dev`. Dos motivos:

- **Aislamiento**: la base de dev suele tener trabajo en curso; correr el smoke test ahí lo contaminaría (y viceversa).
- **Estado conocido**: cada corrida de stage arranca de una base vacía, que es justo lo que valida que una migración funcione de punta a punta, no que "funcione porque ya estaba parcialmente aplicada".

Se levanta pasando el tag de la imagen a probar — `IMAGE_TAG` es el SHA corto con el que se buildeó (no existe un tag `latest`: `IMAGE_TAG` es obligatorio, `compose.stage.yml` no arranca sin él). Por ejemplo, para probar la misma imagen que hoy corre en prod (`arandano-app:0acc47d`):

```bash
IMAGE_TAG=0acc47d docker compose -f docker/compose.stage.yml up -d
```

Y se tira abajo con `-v`, siempre — dejar el volumen vivo entre corridas contradice el propósito de arrancar de un estado conocido:

```bash
docker compose -f docker/compose.stage.yml -p arandano-stage down -v
```

Como el `tmpfs` vive en RAM, `down -v` no deja nada residual en disco; el estado desaparece apenas el contenedor se detiene.

## El presupuesto de recursos del build: qué anda y qué no

El build es el consumidor más grande del presupuesto (2 GiB y un core entero), corre en **cada deploy**, y compite con clientes reales sobre 2 vCPU. Las banderas que uno esperaría usar para capearlo **no hacen nada sobre esta máquina**, y lo peor es que fallan en silencio:

| Mecanismo | Qué pasa en realidad |
|---|---|
| `nice -n 15 docker build …` | Inerte. `nice` baja la prioridad del **cliente** de la CLI. El trabajo real lo corre BuildKit embebido dentro de `dockerd` (driver `docker`), así que los procesos del build heredan la prioridad de `dockerd`. |
| `docker build --cpuset-cpus=0 --memory=2g …` | Inerte. `docker build` hoy es `docker buildx build`, y su lista de banderas **no tiene** ni `--cpuset-cpus` ni `--memory`. Tampoco las rechaza: `docker build --cpuset-cpus=999 --memory=1 <ctx>` — 999 cores sobre una caja de 2, 1 byte de RAM — sale con **0** y sin un solo warning. |

Lo que sí ata, verificado leyendo el límite **desde adentro** de un build:

- `--resource memory=2g --resource cpu-quota=100000` fija el límite de cada contenedor de `RUN`.
- `--cgroup-parent=arandanobuild.slice` mete el árbol entero del build dentro del slice de systemd que crea `scripts/setup-host.sh`, que es el **techo agregado**: un multi-stage puede correr etapas en paralelo y, sin el slice, cada una se llevaría su propio `--resource` completo.

```
#5 [2/2] RUN echo "memory.max = $(cat /sys/fs/cgroup/memory.max)" && ...
#5 0.264 memory.max = 2147483648
#5 0.265 cpu.max    = 100000 100000
```

**El nombre del slice no lleva guiones a propósito.** systemd lee el guion como jerarquía: `arandano-build.slice` colgaría de `arandano.slice` y su cgroup real viviría en `/sys/fs/cgroup/arandano.slice/arandano-build.slice`, que **no** es la ruta que resuelve `--cgroup-parent=arandano-build.slice`. En ese caso Docker crea un cgroup crudo homónimo en el tope, sin ningún límite, y el build corre libre aparentando estar en el slice. Sin guion las dos rutas son la misma (`/sys/fs/cgroup/arandanobuild.slice`) y no hay ambigüedad posible.

Y por eso el slice va `enable`ado, no sólo `start`ado: si no está activo cuando arranca un build, Docker crea el cgroup igual y el build queda sin capar, sin avisar. `scripts/verify-infra.sh build` comprueba las dos mitades contra un build real, así que un slice caído se detecta en vez de suponerse.

## Buildear la imagen: `GIT_SHA` es obligatorio

La imagen se tagea con el SHA corto de git, y el Dockerfile falla el build si no se lo pasa — a propósito, no es un bug:

```bash
docker build \
  --cgroup-parent=arandanobuild.slice \
  --resource memory=2g --resource cpu-quota=100000 \
  --target runtime \
  --build-arg GIT_SHA=$(git rev-parse --short HEAD) \
  -t arandano-app:$(git rev-parse --short HEAD) .
```

Sin este argumento no hay forma de que `/api/health` reporte qué código está corriendo, y ese dato es el que distingue "la app respondió" de "la app que se esperaba respondió". `deploy.sh` también se niega a arrancar el build si el working tree está sucio (`git status --porcelain`, no `git diff` + `git diff --cached`: esos dos no ven archivos sin trackear, y una migración nunca `git add`eada es justo el caso que hay que frenar acá): buildear con cambios sin commitear tagea la imagen con un SHA que no describe lo que realmente contiene.

**`--target runtime` tampoco es opcional.** `docker build` sin `--target` buildea la **última** etapa del Dockerfile, no la que uno tiene en la cabeza. Cuando la etapa `migrate` quedó al final del archivo, este mismo comando produjo el CLI de Prisma —1,36 GB, con `ENTRYPOINT ["npx","prisma"]`— etiquetado como `arandano-app:<sha>` y listo para promoverse a producción. El Dockerfile ahora deja `runtime` último a propósito, pero las dos defensas van juntas: la de adentro se pierde en cuanto alguien agrega una etapa al final.

La imagen de migración sale del mismo SHA, con la otra etapa:

```bash
docker build \
  --cgroup-parent=arandanobuild.slice \
  --resource memory=2g --resource cpu-quota=100000 \
  --target migrate \
  --build-arg GIT_SHA=$(git rev-parse --short HEAD) \
  -t arandano-migrate:$(git rev-parse --short HEAD) .
```

## Los dos roles de Postgres

La app **no** se conecta con el superusuario del stack. Hay dos roles, y la separación es lo que hace que las policias de RLS signifiquen algo — Postgres las ignora para un superusuario o para un rol con `BYPASSRLS`.

| Rol | Quién lo usa | Para qué |
|---|---|---|
| `arandano_owner` | La imagen `arandano-migrate`, vía `MIGRATE_DATABASE_URL` | Es dueño de las tablas y corre `prisma migrate deploy`. **Sin `CREATEDB` en producción**: `migrate deploy` no usa shadow database, así que sería privilegio regalado. |
| `arandano_app` | La app, vía `DATABASE_URL` | El único sobre el que las policies efectivamente aplican. No es dueño de ninguna tabla y no puede crearlas. |

El superusuario del stack (`POSTGRES_USER`) queda sólo para tareas administrativas: crear los roles y los backups.

`scripts/setup-db-roles.sh` los crea y **es idempotente** — se puede volver a correr sobre una base que ya los tiene, por ejemplo para rotar contraseñas. Contra dev o la base de tests alcanza el default; contra producción hay que pasarle la red, porque ese Postgres no publica ningún puerto al host:

```bash
set -a; . /srv/arandano/prod/.env; set +a
scripts/setup-db-roles.sh \
  --network=arandano-prod_default \
  --url="postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}" \
  --owner-password=... --app-password=...
```

Las contraseñas se generan con `openssl rand -hex`, no con `-base64`: el alfabeto base64 incluye `/` y `+`, que dentro de una URL de conexión rompen el parseo o se malinterpretan en silencio.

Que esto siga en pie lo verifica `scripts/verify-infra.sh roles`, y en producción el check `rol` de `/api/health`, que falla si la app quedó conectada como superusuario, con `BYPASSRLS` o como dueña de las tablas.

### El `EXECUTE` de una función nueva no es automático

Las tablas nuevas heredan privilegios vía `ALTER DEFAULT PRIVILEGES` (arriba),
pero las funciones no: es deliberado. Una función `SECURITY DEFINER` es
exactamente la superficie por la que la app lee lo que RLS le esconde a
propósito — la vía que SALTEA el aislamiento, no una que el aislamiento
proteja —, así que un default privilege que le diera `EXECUTE` a
`arandano_app` haría que toda función futura naciera ejecutable sin que nadie
lo decidiera: fallar abierto justo donde el resto del proyecto falla cerrado.

`scripts/setup-db-roles.sh` sólo hace los `REVOKE` generales; el `GRANT
EXECUTE` va **por nombre**, función por función, en un bloque `DO` al final
del script (hoy sólo `resolver_tenant`). **Quien agregue una función
`SECURITY DEFINER` nueva tiene que sumar su propia línea ahí.** Si no lo
hace, la app recibe `permission denied for function ...`.

Para `resolver_tenant` el gate SÍ lo atrapa antes de llegar a producción: el
paso 8 corre `setup-db-roles.sh` contra stage una segunda vez, después de
migrar, así que el `GRANT` por nombre ya está aplicado ahí; y el paso 9
corre los smoke tests, con `caso_check_tenant` exigiendo que el check
`tenant` del healthcheck esté en `ok` — ese check llama a
`resolver_tenant()` (`lib/health/checks.ts`), así que si el `GRANT` faltara
el gate moriría ahí mismo, en el paso 9 contra stage, mucho antes de tocar
el objetivo real. Lo que el gate **no** cubre es una función nueva que
todavía no esté ejercitada por ningún smoke test propio: para ésa, sin un
caso en `scripts/smoke.sh` que la llame, el primer síntoma de un `GRANT`
olvidado sí es el `permission denied` contra el objetivo real, porque
`setup-db-roles.sh` corre ahí recién en el paso 13 (después de la
migración) y nada anterior la ejercita.

El heredoc con ese SQL va **entre comillas** (`<<'EOF'`, no `<<EOF`). Con
comillas, bash no expande absolutamente nada de su contenido: ni variables,
ni comillas invertidas, ni `$(...)`. Sin ellas, cualquier backtick que
aparezca adentro —incluso dentro de un comentario SQL, no sólo en código— se
ejecuta como comando en el **host**, con los privilegios de este script. Ya
pasó una vez en este ciclo: un comentario que mencionaba `` `prisma migrate
dev` `` entre comillas invertidas hacía que bash intentara correr `prisma`
de verdad cada vez que el script corría.

## `prisma migrate reset` contra dev es una trampa, no un atajo

**No lo corras contra `arandano-dev`.** No es una preferencia de estilo: el
comando falla, y el modo de falla no es "no hace nada" sino **te deja la base sin
historial de migraciones**.

Qué pasa. El reset de Prisma borra el schema `public` objeto por objeto, y
`resolver_tenant()` —la función `SECURITY DEFINER` que resuelve subdominio →
tenant, ver arriba— tiene `estado_tenant` en su firma (`RETURNS TABLE (id uuid,
nombre text, estado estado_tenant)`, migración `20260808203015_resolver_tenant`).
Prisma dropea los tipos pero no las funciones, así que el `DROP TYPE
"estado_tenant"` choca contra esa dependencia y el comando aborta con **P3016**.
El problema es *cuándo* aborta: `_prisma_migrations` ya está borrada para
entonces. La base queda con todas sus tablas y sin ninguna fila que diga qué
migraciones corrieron, y recuperarla cuesta rebaselinear a mano el historial
entero.

La salida conocida, si de verdad hace falta empezar de cero contra dev, es no
delegarle el borrado a Prisma:

```bash
# Contra la base de DEV. Mirá dos veces la URL antes de apretar Enter.
psql "$MIGRATE_DATABASE_URL" -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
npx prisma migrate deploy
scripts/setup-db-roles.sh …   # el schema nuevo nace sin los GRANT
```

`CASCADE` se lleva la función junto con el tipo, que es exactamente lo que
`migrate reset` no sabe hacer.

**Cerrarlo de verdad es su propio ciclo**, y no es obvio cuál es la respuesta
correcta: un `migrate reset` que funcione pide que la función se dropee antes que
el tipo, y el único lugar donde eso se puede declarar es el propio SQL de las
migraciones. Mientras tanto vale la regla de arriba, que es de una línea.

Detectado en el ciclo de corregir cómo se pagó una venta (2026-09-14).

## `scripts/setup-host.sh`: la receta de reproducción de la máquina

Es el script que deja el VPS en el estado que estos stacks asumen: swap, Docker instalado desde el repo oficial, rotación de logs a nivel del daemon, `live-restore` y el slice `arandanobuild.slice` que capea los builds. Es **idempotente** — correrlo dos veces no rompe nada, cada paso chequea su propio estado antes de actuar — porque su razón de ser es poder reconstruir el servidor si se pierde, no sólo documentar cómo se armó una vez.

```bash
sudo scripts/setup-host.sh
```

## Verificar que la infra sigue sana

```bash
./scripts/verify-infra.sh all
```

Corre once suites: host, app, network, limits, build, isolation, env, logs, stress, backup y roles. (Acá decía "54 checks en nueve suites": el número quedó viejo apenas se sumaron suites y checks, y nadie vuelve a contarlos — un total escrito a mano es un dato que miente en silencio. El total real lo imprime el propio script al terminar.) Correrlo después de cada deploy — es lo que detecta que alguien aflojó un límite; acordarse no es un mecanismo.

Cada suite se puede correr sola pasándola por nombre (`./scripts/verify-infra.sh build`), que es lo práctico mientras se trabaja: `all` incluye la suite de estrés, y esa frena el Postgres de producción.

**Atención**: la suite de estrés **frena el Postgres de producción brevemente** para simular una caída y confirmar que dev no lo tumba por contención de recursos. Lo reinicia solo al terminar, y un `trap` cubre una interrupción a mitad de camino (Ctrl+C o `TERM`) para que Postgres no quede parado de forma indefinida. Aun así, quien lo corra tiene que saber que el script toca producción — no es sólo un chequeo de lectura, y no debería sorprender que `arandano-prod-postgres-1` aparezca detenido por unos segundos mientras corre.

**No correr dos instancias a la vez.** Los contenedores de prueba ya llevan nombre único por corrida (`arandano-logspam-$$`, `arandano-memhog-$$`, `arandano-cpuhog-$$`), así que dos corridas simultáneas ya no se pisan entre sí. Lo que sigue sin poder solaparse es la suite de estrés: **frena el Postgres de producción**, y dos corridas encimadas pueden dejar una parando la base justo cuando la otra da por sentado que está arriba.

## Preparar `arandano-ensayo` desde cero

`scripts/deploy.sh --objetivo=ensayo` da por sentadas dos cosas que no
declara en ningún lado, y las dos se cobraron de verdad durante este ciclo:

1. **El stack objetivo ya está levantado.** El paso 10/18 corre `migrate
   status` con `docker run --network arandano-ensayo_default ...`. Si el
   stack no está arriba, esa red todavía no existe, y el gate muere ahí con
   `network arandano-ensayo_default not found` — **después** de haber
   frenado `arandano-dev` (paso 6), buildeado `arandano-app` y
   `arandano-migrate` (paso 7), ensayado la migración completa contra
   stage —roles, `migrate deploy`, alta del canario de stage— (paso 8) y
   corrido los smoke tests (paso 9). Nada de eso se revierte solo.
2. **Ese objetivo ya tiene los roles creados.** El mismo paso 10 se conecta
   como `arandano_owner` para correr `migrate status`, pero ese rol recién lo
   crea el paso 13 — que corre DESPUÉS. Contra un `arandano-ensayo` recién
   levantado, sin roles todavía (su Postgres vive en `tmpfs`, así que un
   `down -v` se los lleva puestos), el paso 10 falla igual, esta vez por
   autenticación en lugar de por red.

Dejarlo listo desde cero, antes de correr el gate:

```bash
IMAGE_TAG=<sha> docker compose -f docker/compose.ensayo.yml up -d

set -a; . /srv/arandano/ensayo/.env; set +a
OWNER_PASSWORD=$(echo "$MIGRATE_DATABASE_URL" | sed -E 's#.*://[^:]+:([^@]+)@.*#\1#')
APP_PASSWORD=$(echo "$DATABASE_URL" | sed -E 's#.*://[^:]+:([^@]+)@.*#\1#')
scripts/setup-db-roles.sh --network=arandano-ensayo_default \
  --url="postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}" \
  --owner-password="$OWNER_PASSWORD" --app-password="$APP_PASSWORD"
```

`/srv/arandano/ensayo/.env` no tiene las contraseñas de `arandano_owner` ni
de `arandano_app` sueltas en variables propias — sólo dentro de
`MIGRATE_DATABASE_URL` y `DATABASE_URL` — así que hay que extraerlas de ahí
en vez de inventarlas. `POSTGRES_USER`/`POSTGRES_PASSWORD`/`POSTGRES_DB` sí
están sueltas: son las del superusuario del stack, que `env_file` le pasa al
contenedor de `postgres`. `setup-db-roles.sh` es idempotente, así que correr
esto contra un `arandano-ensayo` que ya tiene los roles no rompe nada — es
justo lo que hace el paso 13 del propio gate en cada corrida.

## Deploy y rollback

```bash
scripts/deploy.sh                     # patch: fixes, refactors, migraciones aditivas
scripts/deploy.sh --minor             # minor: algo que el cliente ve
scripts/deploy.sh --objetivo=ensayo   # la secuencia completa, sin tocar prod
```

El script frena `arandano-dev` al arrancar (paso 6/18, antes del build — ver
la regla de arriba) y lo vuelve a levantar al terminar, pase lo que pase.
Toma un `flock`: si ya hay un deploy corriendo, **aborta** en vez de
saltearse la corrida — salir con 0 sin haber promovido es cómo alguien cree
que deployó algo que nunca deployó.

Los 18 pasos, en orden: working tree limpio → migraciones nuevas sin SQL
destructivo → `schema.prisma` sincronizado con las migraciones (shadow
database local, mismo patrón que `verify-backup.sh`), el diagrama al día, —
sólo con `--objetivo=prod`— el `Caddyfile` de `/srv/arandano/prod` idéntico al
del repo, y el `docker-compose.yml` del objetivo idéntico a su
`docker/compose.<objetivo>.yml` (los dos objetivos, no sólo prod) → `npm test` →
typecheck y lint → frenar `arandano-dev` → build de `arandano-app` y
`arandano-migrate` tageados con el SHA → levantar `arandano-stage` y ensayar
la migración, dar de alta al canario de stage y —al final del paso 8, después
del alta— definirle contraseña con `definir-clave.mts` (mail
`canario@arandano.app`, clave `efimero-clave-canario`; corre como
`arandano_app`, o sea por RLS, igual que el login real) → smoke tests contra
stage, que en el paso 9 entran por `/api/auth/sign-in/email` con esas mismas
credenciales y, con la cookie que devuelve, abren un `caso_pantalla` por cada
ruta derivada de `app/(app)/**/page.tsx` (más `/`, a mano), asertando 200 y el
nombre del local en el cuerpo — una ruta nueva con segmento dinámico (`[id]`)
hace fallar el gate hasta declararla en `RUTAS_SIN_SMOKE`
(`scripts/lib/rutas-comun.sh`), con su razón escrita → migraciones del repo == migraciones
del objetivo, en las dos direcciones → backup pre-migración → `migrate
deploy` contra el objetivo → `setup-db-roles.sh` contra el objetivo (el
EXECUTE de las funciones se otorga por nombre, y esta corrida post-migración
es la que lo aplica — ver la Task 5c) → alta del tenant canario contra el
objetivo, tolerando que ya exista (Task 6: sin esto, el check de tenant del
healthcheck no tiene a qué canario apuntar la primera vez que se deploya
contra un objetivo nuevo) → promoción de la imagen → healthcheck
con comparación de SHA, y —sólo en `prod`— el `:80` respondiendo `308` → tag
de git (salteado con `--objetivo=ensayo`, que
tampoco pushea nada) → el trap vuelve a levantar `arandano-dev`. El chequeo
de schema (paso 3) corre con el `npx prisma` del propio repo, así que se
queda en el preflight en vez de esperar a que exista una imagen buildeada.

**Las dos afirmaciones sobre el `Caddyfile` (pasos 3 y 16) son la única
cobertura que el gate tiene del proxy.** Hasta el cutover, `URL_SALUD` entraba
por el bloque `:80`, así que un `:80` roto rompía el deploy: la configuración
de Caddy tenía cobertura *accidental*. Al rutear el gate por `localhost:443`
esa cobertura desapareció, y el `Caddyfile` quedó siendo la única parte de la
configuración de producción que se entrega a mano y que el gate ya no veía —
alguien podía volver el `:80` a `reverse_proxy app:3000` y todos los deploys
siguientes reportaban 18/18 en verde mientras producción servía la app en texto
plano. El paso 3 compara el **archivo** (`diff` contra el repo, aborta y no
toca nada) y el paso 16 comprueba el **comportamiento** (el `308`), porque un
`cp` sin `caddy reload` deja el archivo bien y el proxy mal. Van adentro de esos
pasos y no como pasos nuevos para no renumerar dieciocho pasos y sus referencias
cruzadas — mismo criterio que ya tenía el diagrama dentro del paso 3.

**El compose del objetivo se compara por la misma razón, y desde el
2026-09-01.** El `Caddyfile` no era el único archivo de configuración que se
entrega a mano a `/srv/arandano/<objetivo>/`: el `docker-compose.yml` es el
otro. Lo comparaba `verify-infra.sh env` —así que el detector existía— pero ese
script no lo corre nada solo, que es exactamente la nota que este runbook ya
tenía para el `Caddyfile`. Lo encontró el ciclo del bot de WhatsApp: prod corría
**112 líneas contra las 140 del repo**, así que el `BOT_HABILITADO_EN:
wafflespro` declarado en el `environment:` versionado nunca llegó — y como esa
variable falla **abierto** a propósito (`lib/bot/habilitado.ts`), el efecto no
fue que el bot desapareciera sino lo contrario: quedó habilitado en **todos**
los locales, que es justo lo que ese gate de rollout existía para impedir, con
el deploy reportando 18/18 en verde. El `WHATSAPP_CONTACTO` de un ciclo
anterior tampoco había llegado, así que la deriva llevaba semanas. El de
`ensayo` también había driftado, con lo que `--objetivo=ensayo` venía
ensayando contra una configuración distinta de la que prod iba a correr — por
eso la comparación corre para los **dos** objetivos y no sólo para prod.

A diferencia del `Caddyfile`, acá **copiar alcanza**: el compose no se
recarga, lo lee el `docker compose up` del paso 15. No hay una segunda mitad
que se pueda olvidar.

```bash
cp docker/compose.prod.yml /srv/arandano/prod/docker-compose.yml
```

**Cambiar `docker/Caddyfile` obliga a copiarlo a `/srv/arandano/prod`**, en la
misma sesión y no "después": desde que existe el paso 3, un `Caddyfile` del repo
que difiera del de producción **aborta todo deploy de prod**, incluido un
hotfix. La copia es manual a propósito (producción no es un checkout), y el
`reload` es la mitad que se olvida:

```bash
cp docker/Caddyfile /srv/arandano/prod/Caddyfile
( cd /srv/arandano/prod && docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile )
./scripts/verify-infra.sh network   # el 308 y el certificado, ya recargados
./scripts/verify-infra.sh env       # que el archivo copiado sea igual al del repo
```

**El canario es dato de producción load-bearing, no un dato de prueba
descartable.** Desde que el check `tenant` del healthcheck existe (Task 6),
el paso 14 da de alta (o confirma que ya existe) un tenant con subdominio
`canario` contra el objetivo real en cada deploy, y el healthcheck lo
resuelve por ese subdominio exacto en cada request. Borrar esa fila o
renombrar su `subdominio` a mano —desde Prisma Studio, un `UPDATE` suelto,
lo que sea— hace que el check de tenant falle: la app entera pasa a
`degraded`, el healthcheck responde 503, y eso dispara tanto el rollback
automático del PRÓXIMO deploy (que no encuentra el canario y revierte un
código sano) como el uptime check externo. Si algún día hace falta borrar o
renombrar el canario a propósito, hacerlo en el mismo deploy que actualiza
`TENANT_CANARIO_SUBDOMINIO` en los `docker/compose.*.yml` — nunca por
separado.

**El smoke autenticado sí atrapa lo que lo motivó — probado, no asumido
(2026-08-11).** El defecto real del 2026-08-10 fue un `/usuarios` roto en
runtime que `npm test`, `tsc`, `eslint` y `npm run build` dejaron pasar los
cuatro en verde. Para probar que el paso 9 lo frena de verdad, se reintrodujo
a propósito un `throw new Error(...)` como primera línea del componente de
`app/(app)/usuarios/page.tsx`, en una rama descartable (`prueba-del-smoke`,
nunca mergeada), y se corrió `deploy.sh --objetivo=ensayo` contra ese commit.
El gate llegó al paso 9 y frenó ahí, antes de tocar `migrate deploy`, el backup
o la promoción. Los pasos 1 a 8 pasaron todos: `npm test` en verde, typecheck y
lint en verde, y el build compiló sin una advertencia — que es exactamente lo
que hace a esta clase de defecto peligrosa. El paso 9 salió así:

```
  ✓ caso_login_devuelve_sesion
  ✓ pantalla /
  ✗ pantalla /usuarios

14 ok, 1 fallan
```

Un solo renglón rojo, el de la pantalla rota, y con el nombre de la ruta
adentro: no hay que abrir un log para saber qué se rompió. Después del paso 9
el script no corrió ningún paso más — se verificó contando los renglones
`paso 1X/18` en la salida, y son cero.

**Y de paso apareció un gate intermitente, que era peor que el defecto que
buscábamos.** En la mayoría de las corridas de este ensayo el paso 9 salió con
TRES rojos en vez de uno —`caso_login_devuelve_sesion`, `pantalla /` y
`pantalla /usuarios` juntos— y a primera vista parecía que el login se había
roto. No era eso: capturando la respuesta cruda del `curl` a
`/api/auth/sign-in/email` se vio que el login contestaba 200 con un
`Set-Cookie` válido en TODAS las corridas, incluidas las que reportaban el caso
rojo.

La causa era un `SIGPIPE` en la cadena que extraía la cookie. Bajo
`set -o pipefail`, cualquier etapa que corte la lectura antes de tiempo le manda
`SIGPIPE` al escritor de arriba, y la pipeline entera reporta 141 aunque la
última etapa ya haya impreso la cookie correcta — con lo cual el
`|| COOKIE_SESION=""` pisaba un valor bueno con uno vacío. Mordió **dos veces**,
con las dos formas que uno escribiría sin pensar: primero `… | grep | head -1`
(head corta a grep), y después `… | grep -m1 | sed` (grep -m1 corta a `tr`, y a
`curl` detrás). La segunda entró justamente como arreglo de la primera. Medido:
`yes x | tr x y | grep -m1 y` deja `PIPESTATUS` en `141 141 0`.

Lo que lo hacía peligroso no era romper, sino **romper a veces**: es una carrera
contra el tamaño del cuerpo de la respuesta, así que la misma imagen daba verde
en una corrida y rojo en la siguiente. Un gate intermitente da rojo sobre código
sano, y la reacción natural —volver a correrlo hasta que pase— es exactamente
cómo un gate deja de ser un gate.

La extracción vive ahora en `scripts/lib/cookie-sesion.sh`, donde ninguna etapa
corta temprano (nada de `-m1`, `head`, `q` de sed ni `exit` de awk) y el "no
hubo cookie" se decide mirando el contenido y no el código de salida de la
pipeline, que dependía de las opciones de shell de quien llamara.
`scripts/tests/test-cookie-sesion.sh` lo cubre, y el caso que importa es el del
cuerpo de 400 KB: es el único que reproduce la carrera, y con la forma vieja
falla con `esperado: 0, obtenido: 141`.

**Y el abanico que hizo difícil ese diagnóstico ya no puede volver a pasar.** Si
el login no devuelve cookie, el barrido no corre: sale un solo renglón amarillo
—`– N pantallas omitidas: sin sesión (ver caso_login_devuelve_sesion)`— en vez
de un rojo por pantalla que hable de la pantalla equivocada. No afloja el gate,
porque el rojo del login ya dejó el contador de fallas distinto de cero; y el
ruido que evita crecía con cada pantalla nueva, que es lo que lo hacía peor con
el tiempo. La corrección salió de la review de la rama (2026-08-11), junto con
tres fail-open del andamiaje nuevo: el cable trampa de `<Suspense>` miraba sólo
`app/(app)/layout.tsx` y no el resto del grupo, `forbidden.tsx` y
`unauthorized.tsx` faltaban en la lista de boundaries —y no son hipotéticos acá,
`next.config.ts` habilita `experimental.authInterrupts`—, y la derivación de
rutas buscaba sólo `page.tsx`, así que una pantalla escrita como `page.ts` era
una ruta autenticada viva que nadie barría, sin error ni exención que declarar.

**Tres zonas de fallo.** Hasta `migrate deploy` inclusive, una falla aborta y no
hay nada que revertir: producción sigue con su imagen anterior, y si la
migración llegó a correr, el schema nuevo con el código viejo es un estado
compatible por construcción (expand/contract). Desde la promoción, una falla
dispara el rollback automático. La creación del tag es la excepción: si falla,
producción ya está sana y **no** se rollbackea.

**Códigos de salida** — lo primero que conviene mirar a las 11 de la noche,
porque cada uno dice algo distinto sobre qué le pasó a producción (ver
`scripts/deploy.sh --help` para el texto completo):

| Código | Significado | ¿Tocó el objetivo? |
|---|---|---|
| `0` | Deploy ok, sin nada pendiente. | Sí — imagen nueva, sana, tageada. |
| `1` | Abortó en los pasos 1-12, antes de tocar el objetivo. | No — nada que revisar ahí. |
| `2` | Uso inválido (argumentos). | No. |
| `3` | El rollback automático **también** falló. | Indeterminado — el peor caso; el script imprime qué imagen corría, a cuál intentó volver y qué comando correr. Atención manual inmediata. |
| `4` | El objetivo quedó sirviendo la imagen **nueva y sana**, pero el tag de git no se pudo crear o pushear. | Sí, correctamente — sólo el tag queda pendiente, no dispara rollback. |
| `5` | Rollbackeó con éxito. | Sí — terminó sirviendo la imagen **anterior**, sana. |
| `6` | El deploy salió bien, pero la **limpieza de la máquina** falló: `arandano-dev` no volvió a levantar, `arandano-stage` quedó arriba, o las dos. | Sí, correctamente — el objetivo sirve la imagen nueva y sana; lo roto es el entorno de trabajo del servidor. |
| `130` / `143` | Interrumpido por señal (Ctrl-C / `TERM`). Frena donde estaba y corre la limpieza igual. | Depende de qué paso lo agarró — el log dice cuál fue el último. |

`1` y `5` dejan las dos al objetivo intacto, pero son mañanas distintas: "no
pasó nada" contra "se migró, se promovió y se revirtió solo". `4` y `6` son la
otra distinción que importa: en las dos el objetivo está bien y lo que falta es
otra cosa, pero se arreglan distinto — el `4` con un `git push origin <tag>`, el
`6` con un `docker compose -f docker/compose.dev.yml up -d --wait` (o bajando
`arandano-stage`) en el servidor. Por eso son códigos distintos y no uno solo:
un código compartido obliga a leer el log para saber cuál de las dos cosas hacer.

Que `6` exista es un arreglo, no un detalle: hasta la revisión final de la rama
ese caso salía `1`, o sea el código documentado como "abortó sin tocar el
objetivo, nada pasó" — con producción sirviendo código nuevo bajo un tag nuevo,
porque la limpieza corre **después** de la promoción, el healthcheck y el tag.

**`--no-deps` en la promoción y en el rollback no es una optimización, es
obligatorio — no sacarlo.** Sin él, `docker compose up -d --force-recreate
app` recrea también el contenedor de Postgres. La causa **no** es
`--force-recreate`: es que `postgres` y `app` comparten el mismo `env_file:
.env`, así que reescribir `IMAGE_TAG` para promover cambia el entorno
*computado* de postgres, Compose lo ve driftado respecto del contenedor vivo,
y lo recrea al pasar por él como dependencia de `app`. En producción eso
reinicia la base de los clientes en cada deploy sin ninguna necesidad — una
promoción cambia la imagen de la app, no la de la base. El detalle completo,
con las cuatro mediciones que descartan `--force-recreate` como causa, está
en el comentario del paso 15 de `scripts/deploy.sh`.

**Rollback a mano**, para lo que el healthcheck no ve:

```bash
scripts/rollback.sh            # al anteúltimo tag
scripts/rollback.sh --a=<sha>  # a una imagen concreta
```

No toca la base de datos. Nunca. Por eso el gate se niega ante una migración
destructiva: si el schema nuevo no soporta el código viejo, revertir la imagen
no alcanza.

**El hook de pre-commit** frena una migración destructiva antes de que entre al
repo. Se activa con `git config core.hooksPath .githooks`, que ya está en
`scripts/setup-host.sh`. Es una red temprana, no la definitiva — sólo cubre
migraciones destructivas, no los otros chequeos del gate — y `deploy.sh`
vuelve a chequear lo mismo porque `--no-verify` existe.

### Roll-forward después de un rollback: el modo del bot

Si un rollback —automático o a mano— revirtió la imagen mientras corría la que
trae el modo `PRUEBA`/`TODOS`/`APAGADO` de `BotDeWhatsapp`, y en ese lapso un
dueño apagó el bot **con la imagen vieja** (la que sólo conocía `activo`), la
fila queda con `activo = false` y `modo = 'TODOS'` — la vieja escribe
`activo`, no toca `modo`, y ese `modo` le había quedado en `TODOS` de antes.
La imagen nueva lee `modo` y no `activo`, así que al volver a promoverla
(roll-forward) ese bot contestaría de nuevo a todo el mundo, sin que nadie lo
haya pedido.

Antes de rollforwardear, correr contra la base del objetivo, como el rol
dueño (`arandano_owner`):

```sql
UPDATE bots_de_whatsapp SET modo = 'APAGADO' WHERE modo = 'TODOS' AND NOT activo;
```

Esto deja de hacer falta el día que el deploy de contract borre `activo` —
sin esa columna no hay forma de que las dos imágenes se contradigan sobre el
modo del bot.

### Desactivar el service worker

El rollback automático revierte la imagen. **No desinstala el service worker**:
ése ya está en el navegador del dueño y sobrevive a la vuelta atrás. Si hubiera
que sacarlo, no hay rollback — hay un deploy hacia adelante, que pasa el mismo
gate que cualquier otro.

Reemplazar el cuerpo de `public/sw.js` por:

```js
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (evento) => {
  evento.waitUntil(
    caches
      .keys()
      .then((nombres) => nombres.filter((n) => n.startsWith('arandano-')))
      .then((propias) => Promise.all(propias.map((n) => caches.delete(n))))
      .then(() => self.registration.unregister())
      .then(() => self.clients.claim()),
  )
})
```

Cada navegador lo levanta en su visita siguiente, borra sus cachés y se da de
baja solo. Está escrito de antemano a propósito: el momento de escribirlo no es
cuando hace falta.

El SW de emergencia se instala y se desregistra en cada visita, porque
`<RegistrarServiceWorker />` (`app/(app)/layout.tsx`) sigue llamando a
`register('/sw.js')`. El efecto ya es el que se busca —no cachea ni intercepta
nada más—, pero para que el estado converja de verdad a "sin service worker"
hay que sacar también ese componente del layout, en el mismo deploy o en uno
posterior. Dejar el de emergencia puesto sin sacar el registro no es peligroso:
es un ciclo instalar→desregistrar que no hace nada.

### Rotar el token del healthcheck

`ARANDANO_SALUD_TOKEN` habilita el nivel detallado de `/api/health` — los
checks con su detalle y el `sha`. Sin él, el endpoint devuelve sólo el
veredicto, y `deploy.sh` no puede comparar el sha contra la imagen que
promovió.

```bash
source /root/arandano/scripts/lib/deploy-comun.sh
ENV=/srv/arandano/prod/.env

# 0. El guard, y no es opcional: un `sed -i "s/^ARANDANO_SALUD_TOKEN=.*/.../"`
#    sobre un archivo que NO tiene esa línea es un no-op silencioso con salida
#    0. Sin este grep, el paso 1 no cambia nada, el 2 recrea la app con el
#    token VIEJO y el 3 la verifica leyendo el mismo archivo sin cambiar: sale
#    todo bien y el token filtrado sigue vigente. Es el mismo modo de falla
#    contra el que `scripts/rollback.sh` se protege antes de su propio `sed`
#    sobre `IMAGE_TAG`.
grep -q '^ARANDANO_SALUD_TOKEN=' "$ENV" || {
  echo "ERROR: $ENV no tiene una línea ARANDANO_SALUD_TOKEN=; agregarla a mano antes de rotar" >&2
  return 1 2>/dev/null || exit 1
}

# 1. Guardar el valor ANTERIOR y reemplazarlo
ANTES=$(token_salud /srv/arandano/prod)
sed -i "s/^ARANDANO_SALUD_TOKEN=.*/ARANDANO_SALUD_TOKEN=$(openssl rand -hex 32)/" "$ENV"

# 2. Recrear la app para que lo tome (env_file se lee al arrancar)
( cd /srv/arandano/prod && docker compose up -d --no-deps --force-recreate app )

# 3. Comprobar que el token CAMBIÓ y que el nivel detallado sigue respondiendo
#    con el nuevo. Comparar antes/después es lo que distingue "roté" de "leí
#    dos veces el mismo archivo": pedir sólo el detalle responde igual de bien
#    con el token viejo intacto.
DESPUES=$(token_salud /srv/arandano/prod)
[ "$ANTES" != "$DESPUES" ] && echo "ok: el token cambió" || echo "ERROR: el token NO cambió"
CA=$(mktemp -p /var/tmp ca.XXXXXX)
extraer_ca_caddy /srv/arandano/prod "$CA"
consultar_salud https://localhost "$DESPUES" "$CA" | head -c 120
rm -f "$CA"
unset ANTES DESPUES
```

Los valores no se imprimen en ningún paso — se comparan. Y `unset` al final,
para no dejar el token viejo y el nuevo colgados en la shell de quien rotó.

No hace falta tocar el uptime check externo: monitorea con el nivel anónimo, a
propósito, para que rotar este token no lo ponga en rojo. El token de stage
(`efimero-salud`) no se rota: vive en claro en `docker/compose.stage.yml` y en
`scripts/deploy.sh` porque ese stack es efímero y nunca ve datos de clientes.

### Rotar el token de Cloudflare

`CLOUDFLARE_API_TOKEN` es con lo que Caddy resuelve el desafío DNS-01 que emite y
**renueva** el wildcard `*.arandano.app`. Si queda inválido no pasa nada visible
hasta que toque renovar; ahí el certificado del origen vence. Con Cloudflare en
modo SSL "Full (strict)" eso es un 526 para todo cliente; en un modo más laxo
Cloudflare lo tapa y el único que lo ve es el paso 16 de `deploy.sh`, que
empieza a fallar todos los deploys — que fue exactamente cómo se descubrió el
vencimiento del 2026-11-08.

El token se crea en Cloudflare (My Profile → API Tokens) con permiso
**Zone → DNS → Edit** y **acotado a la zona `arandano.app`**: a diferencia del
token de Hetzner que había antes, éste sí se puede limitar a una zona, y tiene
que estarlo. Además lleva **filtro por IP de cliente: sólo `178.156.251.41`**. Es
la IP con la que sale el contenedor de Caddy (medido el 2026-11-10: la red de
`arandano-prod` no tiene IPv6, así que sale por la IPv4 del host aunque el host
tenga IPv6). Si algún día esa red habilita IPv6, o el servidor cambia de IP, el
token deja de funcionar y la renovación falla en silencio: sumar la nueva
dirección al filtro en el mismo cambio.

```bash
ENV=/srv/arandano/prod/.env

# 0. El mismo guard que la rotación del token de salud, por el mismo motivo: un
#    sed sobre un archivo sin esa línea es un no-op silencioso con salida 0, y
#    los pasos siguientes "andarían" con el token viejo.
grep -q '^CLOUDFLARE_API_TOKEN=' "$ENV" || {
  echo "ERROR: $ENV no tiene una línea CLOUDFLARE_API_TOKEN=; agregarla a mano antes de rotar" >&2
  exit 1
}

# 1. Generar el token nuevo en Cloudflare (Zone → DNS → Edit, sólo la zona
#    arandano.app) y reemplazar la línea. No se imprime.
sed -i "s|^CLOUDFLARE_API_TOKEN=.*|CLOUDFLARE_API_TOKEN=EL_NUEVO|" "$ENV"

# 2. Recrear Caddy: env_file se lee al arrancar el contenedor, no en caliente.
( cd /srv/arandano/prod && docker compose up -d --no-deps --force-recreate caddy )

# 3. Forzar una emisión para probar el token de verdad. Recrear el contenedor NO
#    alcanza: con el certificado vigente Caddy no tiene motivo para pedir otro,
#    así que un token roto no se nota hasta la renovación. Hay que borrar el
#    certificado del almacén — es el mismo mecanismo que el cutover necesitó
#    para pasar del emisor de staging al de producción.
( cd /srv/arandano/prod && docker compose exec -T caddy \
    tar -cf - -C /data/caddy certificates > /var/tmp/caddy-certs-previos.tar )
( cd /srv/arandano/prod && docker compose exec -T caddy \
    rm -rf /data/caddy/certificates/acme-v02.api.letsencrypt.org-directory )
( cd /srv/arandano/prod && docker compose restart caddy )

# 4. Verificar contra las CA públicas, que es lo que ve un cliente.
./scripts/verify-infra.sh network
```

**Al leer el log de Caddy, mirá el campo `"level"` y no la palabra `error`**:
Caddy emite líneas `"level":"info"` que *contienen* un campo `error` explicando
por qué crea la cuenta ACME. Filtrar por la palabra da un falso rojo.

Y **borrá el token viejo en Cloudflare**, no sólo del archivo: sacarlo del `.env`
deja de usarlo, no lo invalida.

### Rebuildear la imagen de Caddy

Hace falta cuando sale una versión nueva de Caddy o del módulo de DNS. No la
buildea `deploy.sh`: el proxy no cambia con cada commit de la aplicación, y
tagearlo con el SHA de git diría un SHA que no tiene nada que ver con el proxy.

```bash
# 1. Cambiar readonly CADDY_VERSION en scripts/build-caddy.sh
# 2. Buildear (el script verifica solo que la imagen traiga dns.providers.cloudflare)
./scripts/build-caddy.sh
```

**Actualizá el tag de `image:` en `docker/compose.prod.yml` en el MISMO commit.**
`verify-infra.sh network` compara el tag del compose contra el que produce
`build-caddy.sh`, así que si difieren el deploy aborta — que es lo que se quiere,
pero es una tarde perdida si te enterás en el paso 3 del gate.

**El módulo tiene que ser el del proveedor de los nameservers**, no el de donde
corre el servidor. Si la zona vuelve a mudarse, este archivo, el `Caddyfile`, el
compose y `verify-infra.sh network` cambian juntos y en el mismo momento que los
NS: la mudanza de Hetzner a Cloudflare (2026-11) se hizo sólo del lado del DNS, y
Caddy siguió escribiendo los TXT del desafío en una zona que ya nadie consultaba.

## El diagrama de la base

`docs/schema.md` es **generado**, no escrito. Se regenera con:

```bash
scripts/generar-erd.sh --schema=prisma/schema.prisma --salida=docs/schema.md
```

No editarlo a mano: la próxima regeneración se lleva el cambio puesto. Si hace
falta explicar algo que el diagrama no dice, el lugar es el spec del schema del
núcleo, que es donde está el modelo de aislamiento.

**Sale del DDL que produce `prisma migrate diff`, no del schema.** Por eso los
nombres y los tipos son los de Postgres (`tenant_modules`, `timestamptz(3)`) y
no los de Prisma: el documento describe la base, y se genera de lo que
efectivamente la crea. `migrate diff --from-empty` no necesita ninguna base de
datos y tarda alrededor de un segundo y medio.

Se verifica en dos lugares, así que no puede quedar desactualizado en silencio:
el hook de pre-commit cuando el commit toca el schema o el propio diagrama, y el
paso 3 de `deploy.sh` siempre. Los dos imprimen el diff y el comando para
regenerar. El hook compara el contenido **stageado** contra el stageado — si
comparara el del disco, regenerar y hacer `git add` sólo del schema pasaría el
chequeo.

**Lo que el diagrama no muestra son las policies de RLS.** Viven en el SQL
escrito a mano de las migraciones, no en el schema, así que `migrate diff` no
las emite — y son justamente lo que aísla un tenant de otro.

## Certificado de producción, hoy

Desde el 2026-08-10 el `Caddyfile` de prod tiene **dos** site blocks, y la
distinción importa cada vez que alguien diagnostica un problema de TLS:

- `arandano.app, *.arandano.app` — el que ven los clientes. Certificado wildcard
  de Let's Encrypt, emitido y renovado por DNS-01 contra Cloudflare (hasta
  2026-11, contra Hetzner). Delante está el proxy de Cloudflare: el cliente ve el
  certificado del borde de Cloudflare, y Cloudflare ve éste.
- `localhost:443` — con `tls internal`, o sea la CA **interna** de Caddy. Es por
  donde entra el poll del healthcheck de `deploy.sh` y `rollback.sh`, y se dejó a
  propósito: un gate que dependa del DNS público y de una CA pública se bloquea
  por causas ajenas al código.

**Que `localhost` valide no dice nada sobre el certificado de los clientes.** Son
site blocks distintos con CA distintas. Por eso el gate tiene además los dos
chequeos contra el hostname real con las CA públicas — ver el punto 1 de
*Bloqueantes antes del cutover de DNS* en `CLAUDE.md`.

Para mirar el certificado que recibe un cliente, sin depender del DNS público:

```bash
curl -sI --resolve arandano.app:443:127.0.0.1 https://arandano.app/ | head -1
curl -s -o /dev/null -w 'ssl_verify=%{ssl_verify_result}\n' \
  --resolve canario.arandano.app:443:127.0.0.1 https://canario.arandano.app/
```

Un `ssl_verify=0` sin `-k` ni `--cacert` es lo único equivalente a lo que hace un
navegador.

## Facturación ARCA: el certificado y las delegaciones

Arándano le habla a ARCA con **un solo certificado propio** y representa el CUIT
de cada local (spec `docs/superpowers/specs/2026-11-29-facturacion-arca-design.md`).
La identidad son cuatro variables: `ARCA_TAX_ID`, `ARCA_ENVIRONMENT`,
`ARCA_CERTIFICATE_PEM` y `ARCA_PRIVATE_KEY_PEM`. Sin las cuatro, la facturación
está apagada: el menú no muestra la pestaña y `/facturacion` lo dice.

- **Dev**: viven en `/root/arandano/.env.dev` (ignorado por git), siempre con
  `ARCA_ENVIRONMENT=test`. Los archivos `arca-test.key`, `.csr` y `.crt` de
  `/root/arandano` son el origen de esos valores y también están ignorados.
  Después de cambiar el `.env.dev` hay que recrear el contenedor para que los
  lea.
- **Stage y ensayo**: no tienen las variables, a propósito. Sus secretos van
  inline en un compose versionado y una clave privada no puede ir ahí.
- **Producción**: no tiene las variables todavía. Encenderla necesita un
  certificado de producción, generado con el CUIT con el que Arándano vaya a
  operar, y es un paso aparte de este ciclo.
- `ARCA_ENVIRONMENT=production` fuera del stack `prod` hace que el módulo se
  niegue a arrancar. No es un descuido a corregir relajando el chequeo.

**Regenerar el certificado de homologación** (vence el 2028-11-28): desde
`/root/arandano`, `npx facturas init --cuit <CUIT> --env test --no-paste`
imprime los pasos de WSASS; con el `.crt` guardado, `npx facturas check` prueba
cada capa y nombra la que falla. Después se vuelven a copiar los PEM al
`.env.dev`.

**Un certificado no puede tener dos tickets de acceso vigentes** para el mismo
servicio. La app guarda el suyo en la tabla `arca_store`; cualquier otro proceso
que pida uno con el mismo certificado (el CLI `npx facturas`, un script suelto)
deja a la app sin poder autenticarse unos 10 minutos en homologación y 2 en
producción. En producción no se corre nada contra ARCA por fuera de la app.

**Las delegaciones.** El alta de cada local tiene una mitad que hace Arándano:
`npm run delegaciones` (con `MIGRATE_DATABASE_URL` del stack) lista los locales
que ya delegaron y esperan. Por cada uno, con clave fiscal: Administrador de
Relaciones → aceptar la designación → autorizar el computador fiscal para
Facturación Electrónica. Después el local toca "Verificar".

**Un comprobante que no se resolvió.** Un `comprobantes_fiscales` queda en
`INDETERMINADO` cuando ARCA no nos dejó saber si autorizó (se cortó la red, ARCA
contestó a medias) y en `EN_CONFLICTO` cuando lo que ARCA tiene no coincide con
lo que mandamos. En los dos casos **no se emite otro comprobante para esa venta
hasta saber qué pasó con el primero**: el número pudo haberse consumido, y
emitir de nuevo es el camino a facturar dos veces la misma venta. Sin `ARCA_*`
no hay cómo consultar, y por eso el reintento exige sólo que el puerto exista,
no que el plan tenga `arca`. El procedimiento, en orden y sin saltear pasos:

1. **"Reintentar" desde el detalle de la venta.** Concilia con la MISMA clave
   (el `id` de la fila): le pregunta a la librería y a ARCA con `recover` y
   sólo emite si ARCA confirma que ese número está vacío. Es seguro repetirlo,
   y lo habitual es que lo resuelva solo. Un `INDETERMINADO` que dice "Otra
   factura de este local espera resolverse" está bloqueado por OTRA fila (su
   id queda al final de `detalle_error`, `(comprobante <uuid>)`): se reintenta
   esa primero.
2. **Si sigue `INDETERMINADO` o `EN_CONFLICTO`**, se consulta a mano en ARCA el
   comprobante por **punto de venta y número** (`punto_de_venta` y `numero` de
   la fila), con el CUIT del local —`cuit_emisor` de la fila, no el de
   Arándano—. **No se emite otro** mientras tanto, ni desde la app ni por
   fuera.
3. **Qué se hace depende de lo que contestó la librería en el último
   "Reintentar"** (`recover` con la clave = `id` de la fila; el `lookup.kind`
   queda en el `log` del reintento). No todas las respuestas habilitan tocar la
   fila a mano:
   - **`not_found`** (ARCA confirmó que el número está vacío): **no se toca
     nada.** La librería espera que se repita la emisión con la misma clave, y
     eso es exactamente lo que hace "Reintentar". Cerrar la fila acá dejaría
     una reserva abierta que la app ya no puede conciliar, y las facturas
     siguientes de ese punto de venta volverían `blocked` por ella.
   - **`failed` o `aborted`** (la consulta no terminó): **no se toca nada**;
     se espera y se vuelve a "Reintentar".
   - **`blocked`**: se resuelve primero la fila que bloquea (paso 1); ésta no
     se toca.
   - **`superseded`**: no hace falta intervenir: la app ya la cierra sola como
     `CERRADO_SIN_EMITIR`.
   - **`incomplete`** (ARCA tiene un comprobante en el número reservado, pero
     la consulta no trae los datos para probar que es éste): se reintenta una
     vez más y, si sigue igual, decide una persona con la consulta del paso 2.
     Si el comprobante de ARCA **es el de esta venta** (mismo importe, fecha y
     receptor): `UPDATE` a `estado = 'AUTORIZADO'`, con `numero`, `cae`,
     `cae_vencimiento` y `qr_url` como ARCA los informa (el CHECK
     `comprobantes_fiscales_autorizado_completo` exige los tres primeros). Si
     **no es el de esta venta**, la fila no se cierra a mano: se escala, porque
     la librería no documenta cómo libera una reserva `incomplete`, y adivinarlo
     es el camino a un `blocked` permanente o a un duplicado.
   - **`EN_CONFLICTO`** (la emisión devolvió `conflict`: otro comprobante ocupa
     el número): con la consulta del paso 2 confirmando que el comprobante de
     ese número no es el de esta venta, `UPDATE` a `estado =
     'CERRADO_SIN_EMITIR'`. Recién ahí el local puede volver a facturar, y eso
     crea otra fila con otra clave. El comprobante ajeno se atribuye aparte.
   - Cada corrección es un `UPDATE ... WHERE id = '<id>'` de una sola fila,
     contra la base de prod y con el `pg_dump` previo de siempre. **Nunca un
     `DELETE`.** Si después de un `UPDATE` a mano las facturas nuevas de ese
     punto de venta empiezan a volver `blocked` por esta clave, se para y se
     escala: la salida no es tocar `arca_store` (paso 4).
4. **Nunca se toca `arca_store`.** Ahí vive la reserva de la librería para esa
   clave: borrarla o editarla puede hacer que un reintento emita un segundo
   comprobante por la misma venta, o dejar el punto de venta respondiendo
   `blocked` a toda factura nueva sin nada que lo destrabe.
5. **Caso conocido: una fila `PENDIENTE` para siempre.** Si al reintentar la
   librería rechaza la entrada guardada por un error de input permanente —por
   ejemplo, una versión nueva de `facturas` que endurece una validación—, el
   reintento no cierra la fila a propósito (puede quedar una reserva abierta en
   la librería) y queda `PENDIENTE` indefinidamente, con un `log.error` "la
   librería rechazó el reintento" y su código. Se resuelve con este mismo
   procedimiento. **Deuda, antes de encender producción:** un script de
   conciliación que haga los pasos 2 y 3 sin `psql` a mano
   (`docs/contexto/riesgos-y-decisiones-abiertas.md`).

**`comprobantes_fiscales` es dato fiscal: nunca se borra**, ni a mano ni en un
saneamiento de datos. Borrar una fila deja a un comprobante válido ante ARCA
sin nada de nuestro lado: **se pierde el único rastro del número, el CAE y la
clave de idempotencia**. Un error se corrige con una nota de crédito (plan 3),
no borrando. Ojo con dar de baja un local: la FK
`comprobantes_fiscales.tenant_id` es `ON DELETE CASCADE` (el patrón de todas las
tablas por tenant), así que borrar la fila del tenant se lleva sus
comprobantes. Hoy dar de baja un local no existe como camino en la app; el día
que exista, tiene que exportar y conservar los comprobantes antes de borrar
nada (`docs/contexto/riesgos-y-decisiones-abiertas.md`).

## Tenants y subdominios

Desde el 2026-08-08 la aplicación resuelve el tenant del header `Host` contra
`DOMINIO_BASE`, que cada compose fija: `arandano.app` en prod,
`dev.arandano.app` en dev, `stage.arandano.app` en stage y ensayo.

### La IP pelada dejó de servir la app

`http://100.64.81.63:3000` ahora responde **404**, y es correcto: ese host no
termina en `dev.arandano.app`, así que es un dominio ajeno. No hay —ni va a
haber— un camino de resolución exclusivo de dev; un atajo así se filtra a
producción y ahí es una forma de suplantar tenants.

### Llegar a un tenant desde la terminal

No hace falta DNS:

```bash
curl -H 'Host: canario.dev.arandano.app' http://100.64.81.63:3000/
```

### Llegar a un tenant desde el navegador

Ahí sí hace falta que el nombre resuelva. En el `/etc/hosts` de tu máquina:

```
100.64.81.63  canario.dev.arandano.app
```

Los archivos hosts no tienen wildcards, así que va una línea por subdominio de
prueba. Con dos o tres alcanza. Se evaluó `sslip.io` para tener el wildcard
gratis y se descartó: `100.64.81.63` está en el rango CGNAT, que muchos
resolvers filtran por protección de rebinding, y fallaría de forma intermitente.

**Con eso solo no alcanza: todo `.app` está en la lista HSTS precargada.**
Chrome, Safari y Firefox fuerzan `https://` para cualquier dominio `.app`, sin
excepción ni botón para saltearlo, y dev no sirve TLS: `http://canario.dev.arandano.app:3000`
se reescribe a `https://…` y no conecta. Lo que sí anda (verificado el
2026-12-03): **Firefox con `network.stricttransportsecurity.preloadlist` en
`false`** (`about:config`), entrando con el `http://` y el `:3000` explícitos.
Volver a ponerlo en `true` al terminar. Desde el celular no hay forma (no hay
hosts editable). La máquina tiene que estar en el tailnet.

### Crear un tenant

`MIGRATE_DATABASE_URL` sale de `.env.dev` porque el alta corre como
`arandano_owner`, igual que las migraciones — la aplicación nunca crea tenants.

**Ojo con el host.** `.env.dev` trae `MIGRATE_DATABASE_URL` apuntando a
`@postgres:5432` — el nombre de servicio de Compose, que sólo resuelve DESDE
DENTRO de la red de `arandano-dev`, nunca desde el host. Corriendo esto en el
VPS (fuera de un contenedor), hay que reescribirlo a la IP de Tailscale y el
puerto que dev publica para Postgres, `@100.64.81.63:5433`
(`docker/compose.dev.yml`, servicio `postgres` — no confundir con el `3000`
de la tabla del principio, que es el de la app):

```bash
MIGRATE_DATABASE_URL="$(grep -m1 MIGRATE_DATABASE_URL .env.dev | cut -d= -f2- | sed 's/@postgres:5432/@100.64.81.63:5433/')" \
DOMINIO_BASE=dev.arandano.app \
  npm run tenant:crear -- --subdominio=flor --nombre="Flor Celulares" \
    --modulos=ORDENES_DE_TRABAJO --duenio=flor@ejemplo.com --duenio-nombre="Flor"
```

**Desde el ciclo de cobro, `tenant:crear` crea el local en un trial de 5
días** (`acceso_hasta = ahora + 5 días`): es lo que va a hacer el registro
público, y a los 15 días (5 de trial y 10 de gracia) el local se suspende por falta
de pago. Un local que no tiene que pagar nunca (el canario,
uno propio, una demo que se quiere dejar viva) se da de alta con `--exento`
(`acceso_hasta` queda en `NULL`). Los locales que ya existían antes del ciclo
quedaron exentos por la migración.

El dueño se crea sin contraseña: `tenant:crear` corre como `arandano_owner`,
con `pg` pelado, y no tiene de dónde sacar un hash en el formato correcto que
Better Auth después pueda verificar. Definirla es el paso siguiente.

### Definir la contraseña de un usuario

`npm run usuario:clave` es el que lo hace — corre como la aplicación
(`DATABASE_URL`, o sea `arandano_app`) y pasa por la API de Better Auth, así
que también pasa por RLS. Es además el recupero del dueño: mientras no haya
proveedor de mail, no hay otro camino para resetear una contraseña olvidada
más que correr este mismo comando de nuevo.

```bash
DATABASE_URL="$(grep -m1 ^DATABASE_URL .env.dev | cut -d= -f2- | sed 's/@postgres:5432/@100.64.81.63:5433/')" \
BETTER_AUTH_SECRET="$(grep -m1 BETTER_AUTH_SECRET .env.dev | cut -d= -f2-)" \
DOMINIO_BASE=dev.arandano.app \
  npm run usuario:clave -- --subdominio=flor --email=flor@ejemplo.com
```

Sin `--clave`, genera una al azar y la imprime junto con la URL de login.
**La contraseña se imprime una sola vez y no se guarda en ningún lado** — es
el único momento en que existe en texto plano. Si se pierde, el camino no es
buscarla: es correr el comando de nuevo.

#### En producción (y en ensayo), desde la imagen de migración

El bloque de arriba es el de **dev**, y en producción no sirve: el Postgres de
prod **no publica puertos**, así que desde el host no se le llega, y el
workspace del repo no es lo que corre ahí (`/srv/arandano/prod/` no tiene
código). El único camino es el mismo que ya usa `deploy.sh` para el alta del
canario: correr el comando **adentro de `arandano-migrate:<sha>`**, enganchado
a la red del stack.

```bash
# El SHA que está corriendo, leído del contenedor mismo: la imagen de
# migración se buildea con el mismo tag que la de la app.
SHA=$(docker inspect --format '{{.Config.Image}}' arandano-prod-app-1 | cut -d: -f2)
docker run --rm --network arandano-prod_default \
  -e DATABASE_URL="$(grep -m1 ^DATABASE_URL /srv/arandano/prod/.env | cut -d= -f2-)" \
  -e BETTER_AUTH_SECRET="$(grep -m1 ^BETTER_AUTH_SECRET /srv/arandano/prod/.env | cut -d= -f2-)" \
  -e DOMINIO_BASE=arandano.app \
  --entrypoint npx "arandano-migrate:$SHA" \
  tsx scripts/definir-clave.mts --subdominio=flor --email=flor@ejemplo.com
```

`--entrypoint npx` porque el ENTRYPOINT de esa imagen es `npx prisma` (mismo
patrón que los pasos 8 y 14 de `deploy.sh`), y `DATABASE_URL` —no
`MIGRATE_DATABASE_URL`— porque este comando corre **como la aplicación**, o sea
pasando por RLS. El host de la URL que hay en `/srv/arandano/prod/.env` ya es
el nombre del servicio (`@postgres:5432`), que es exactamente lo que resuelve
desde adentro de esa red: acá no hay que reescribirlo como en dev.

**Esto recién funciona desde el ciclo de autenticación.** La etapa `migrate`
del Dockerfile no corría `prisma generate` y `.dockerignore` excluye
`generated`, así que la imagen que el deploy ya usaba para `crear-tenant.mts`
—que evita Prisma a propósito— **no podía correr `definir-clave.mts`**, que sí
lo arrastra vía `lib/db.ts`. Es el hallazgo de Task 11 una capa más afuera: el
comando andaba para quien escribe el código y no para quien opera el producto,
incluido el **tenant canario** que el deploy crea en producción y que
CLAUDE.md manda verificar a mano después de cada deploy. El arreglo es un
`RUN npx prisma generate` en esa etapa, y está verificado del modo en que hay
que verificar estas cosas: buildeando la imagen y corriendo el comando adentro,
contra una base con las migraciones aplicadas, hasta comprobar que la clave
que puso **entra de verdad** por la misma API que usa el login.

**Corre con `tsx`, no con `node` pelado — y esto no es un detalle menor.**
`tenant:crear` y `usuario:clave` (`package.json`) invocan
`tsx scripts/<archivo>.mts` desde el ciclo de autenticación (Task 11).
Hasta esa task, los dos corrían con
`node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON`, y `usuario:clave`
**no llegaba a ejecutarse nunca**: `lib/auth/para-tenant.ts` importa
`@/lib/tenant/prisma` con el alias de `tsconfig.json`, que `node` pelado no
resuelve — sale con `ERR_MODULE_NOT_FOUND` antes de tocar la base, para
CUALQUIER invocación. Reescribir esa línea a una ruta relativa con extensión
no alcanzaba: un nivel más adentro, el cliente de Prisma generado
(`generated/prisma/client.ts`) usa imports relativos SIN extensión
(`./enums`, `./internal/class`) — válidos para un bundler
(webpack/turbopack/Vite, que es como corren tanto Next como `vitest`) pero
inválidos para la resolución ESM nativa de Node. Ésa es la razón de
`importFileExtension = ""` en `prisma/schema.prisma`: es **load-bearing para
la aplicación** (el comentario del propio schema lo dice) y no es la pieza
que había que tocar. `tenant:crear` nunca tuvo este problema porque
deliberadamente evita Prisma y usa `pg` pelado (ver el comentario de
cabecera de `scripts/crear-tenant.mts`); `definir-clave.mts` necesita la API
de Better Auth para calcular el hash con el algoritmo correcto, así que no
podía evitar el mismo camino. La salida fue sumar `tsx` (`devDependency`) como
runner de los dos: resuelve los `paths` de `tsconfig.json` y los imports sin
extensión sin pelearle a la configuración de Prisma. Se evaluó `vite-node`
como alternativa —reutilizaría la misma resolución que ya usa `vitest.config.mts`—
y se descartó: sin un `--config` explícito no resuelve el alias tampoco, y
apuntándolo al `vitest.config.mts` del repo el binario corre pero no hace
NADA — el guard `import.meta.url === file://${process.argv[1]}` que los dos
scripts usan para saber que los invocaron como programa (y no como módulo
importado por un test) nunca se cumple bajo `vite-node`, así que sale con
código 0 sin haber tocado la base. `tsx` no tiene ninguno de los dos
problemas, sin configuración adicional.

**La lección, no sólo el parche.** `definirClave` (la función) está probada
bajo vitest en `test/auth.test.ts` desde que existe, y vitest resuelve `@/`
con su propio `resolve.alias` (`vitest.config.mts`) — así que esa cobertura
nunca podía notar que el BINARIO, invocado con el runner real, no llegaba a
ejecutarse. Nadie lo había corrido como comando hasta la verificación manual
de Task 11. Por eso ahora hay un test que sí lo hace, por cada uno de los dos
scripts: `scripts/definir-clave.binario.test.ts` y la sección "el binario"
de `scripts/crear-tenant.test.ts` spawnean el comando real
(`npx tsx scripts/<archivo>.mts ...`) como proceso hijo contra la base
efímera de test, y comprueban el efecto — que la clave puesta por el binario
sirve para entrar de verdad, con la misma API que usa el login — y no sólo
que el proceso salió con código 0. Cada uno suma además el camino de error:
un usuario o un subdominio que no existe tiene que salir con código distinto
de cero y un mensaje legible en `stderr`, nunca un stack trace de resolución
de módulos — que es exactamente el síntoma que este hallazgo tenía y que
antes no hacía fallar ningún test.

### El tenant canario

Es el tenant al que apunta el check `tenant` del healthcheck, y se identifica
con `TENANT_CANARIO_SUBDOMINIO` (vale `canario` en los cuatro stacks). El check
no se conforma con que una query filtrada devuelva datos —eso pasa igual con RLS
apagado—: comprueba que con el `tenant_id` del canario la base devuelva 1 fila
de `tenants` y con uno inventado devuelva 0.

- En **stage** lo crea `deploy.sh` solo, dentro del paso 8, contra la base
  efímera — nace de nuevo en cada corrida.
- En **ensayo** y en **prod** lo crea el paso 14/18, contra el objetivo real,
  tolerando que ya exista (ver *Preparar `arandano-ensayo` desde cero* más
  arriba para las dos precondiciones que ese paso da por sentadas). Es
  justamente lo que evita el escenario que motivó agregarlo (Task 6): sin
  este paso, el primer deploy que promoviera el check de tenant migraba,
  otorgaba y promovía sin que nada hubiera creado el canario contra el
  objetivo real, y el healthcheck (paso 16) fallaba con "el tenant canario
  no existe en esta base" — rollback automático de un deploy sano. Con el
  paso 14 en el gate, ni ensayo ni prod necesitan un alta manual previa,
  ni siquiera en el primer deploy que introduce el check.
- En **dev** sí hay que crearlo a mano, una vez, con el comando de arriba
  (con `--subdominio=canario` en vez de `flor`, **y con `--exento`**):
  `deploy.sh` nunca corre contra dev, así que ningún paso automático lo va a
  crear ahí. Sin `--exento`, el canario nace en un trial de 5 días y después
  entra en la gracia y se suspende por falta de pago, como cualquier local
  (ver *Cobro con Mercado Pago*). En stage, ensayo y prod el gate ya lo pasa.

**La fila del canario es dato de producción load-bearing, no un dato de
prueba descartable.** Detalle completo, y por qué no se puede borrar ni
renombrar por fuera de un deploy, en *Deploy y rollback* más arriba.

### Los leads de la landing

Se leen con `npm run leads` (opcional `--limite=N`, default 20). Corre como
`arandano_owner` y no como la aplicación, y no es una comodidad: `arandano_app`
tiene `REVOKE SELECT` sobre `leads` (`scripts/setup-db-roles.sh`), porque esa
tabla no tiene `tenant_id` y por lo tanto no la protege ninguna policy de RLS.

Contra **dev**, con el mismo reescrito de host que usa el resto de este
runbook (`docker/compose.dev.yml`, servicio `postgres`, publicado en
`100.64.81.63:5433`):

```bash
MIGRATE_DATABASE_URL="$(grep -m1 MIGRATE_DATABASE_URL .env.dev | cut -d= -f2- | sed 's/@postgres:5432/@100.64.81.63:5433/')" \
  npm run leads
```

**Contra producción NO hay un `sed` equivalente**: `docker/compose.prod.yml`
no publica ningún puerto para el servicio `postgres` (a diferencia de dev), así
que desde el host no hay ninguna dirección a la que reescribir la URL. Es la
misma restricción que ya documenta *Definir la contraseña de un usuario* más
arriba, y la salida es la misma: correr el script **adentro de la imagen
`arandano-migrate:<sha>`**, enganchada a la red del stack, con
`MIGRATE_DATABASE_URL` —la del owner, no `DATABASE_URL`— tal cual sale del
`.env` del objetivo, sin reescribir el host: ya apunta al nombre del servicio
(`@postgres:5432`), que es justo lo que resuelve desde adentro de esa red.

```bash
SHA=$(docker inspect --format '{{.Config.Image}}' arandano-prod-app-1 | cut -d: -f2)
docker run --rm --network arandano-prod_default \
  -e MIGRATE_DATABASE_URL="$(grep -m1 MIGRATE_DATABASE_URL /srv/arandano/prod/.env | cut -d= -f2-)" \
  --entrypoint npx "arandano-migrate:$SHA" \
  tsx scripts/leads.mts --limite=20
```

El aviso de que llegó uno lo emite `lib/leads/notificar.ts`, que hoy escribe un
log estructurado con el prefijo `[lead]`. Mientras no exista la Cloud API de
Meta, ése es el lugar donde mirar — o directamente este comando.

## Cobro con Mercado Pago

Cómo se verifica, se enciende y se opera el cobro del plan a cada local
(ciclo del 2026-12-02; spec en
`docs/superpowers/specs/2026-12-02-suscripcion-mercado-pago-design.md`). El
código cobra con una suscripción de Mercado Pago por local; Arándano guarda
hasta cuándo tiene acceso pago cada uno (`tenants.acceso_hasta`) y todo lo
demás se deriva de esa fecha.

### Verificación contra Mercado Pago

**Estado: hecha el 2026-12-03, salvo el paso 9 (pagar con otro mail).**
Lo que se midió contra cuentas de prueba reales:

- **El primer cobro sale ~1 minuto después de autorizar**, no ~1 hora como
  infería el spec.
- **La firma valida** con el manifest de `lib/suscripcion/firma.ts`, en los dos
  tipos de notificación.
- **El webhook del cobro (`subscription_authorized_payment`) llegó ANTES de que
  el cobro existiera en la API**: dos 404 en `GET /authorized_payments/{id}`, la
  ruta respondió 500 como corresponde, y **Mercado Pago no lo reintentó en la
  media hora siguiente** (el panel lo muestra como "50 % entregadas"). El de la
  suscripción (`subscription_preapproval`) llegó después y entró bien. Sin
  más, ese local habría quedado suspendido habiendo pagado: por eso existe la
  reconciliación de cobros (regla 6 de `lib/suscripcion/notificacion.ts`; ver
  *Cuando un cobro no entra*). Reenviando esa notificación firmada, el cobro
  se acreditó: local `ACTIVO`, `acceso_hasta` = `next_payment_date` (un mes
  después del débito), plan el de la suscripción viva.
- **Cambiar de plan (`PUT /preapproval/{id}` con el monto nuevo) no pide
  reautorizar**: la suscripción siguió `authorized` con el monto nuevo y el
  mismo próximo débito, y en el panel de la compradora el monto cambió solo,
  sin pedirle nada (confirmado por el dueño). La decisión 3 del spec —las
  subas alcanzan a los ya suscriptos— queda en pie tal cual.
- **La búsqueda de cobros (`GET /authorized_payments/search`) acepta como
  máximo `limit=12`**: con 20 o 50 responde 400 "Invalid value for limit". Lo
  encontró la primera corrida real de la reconciliación, que fallaba en cada
  suscripción. Respeta `offset` (con `offset=12` devolvió la página vacía y
  `paging.total` correcto), pero **la paginación con más de 12 cobros no se
  probó contra Mercado Pago real**: la primera suscripción que la ejercite es
  una que cumplió un año. El código toma el offset de lo recibido y trata una
  página llena sin `total` como error, no como fin.
- Las credenciales que funcionan para probar suscripciones son las **de
  producción de la aplicación creada DENTRO de la cuenta vendedora de prueba**
  (`APP_USR-…`), no las "de prueba" (`TEST-…`) ni las de la cuenta real. Para
  saber de quién es un token sin mostrarlo: `GET /users/me` y mirar `nickname`
  y que `tags` incluya `test_user`.

Los pasos, para repetirla:

1. **Merge a `main`.** Dev ya sirve ese código.
2. **El dueño crea las cuentas de prueba** en el panel de Mercado Pago
   Developers (o con el MCP de Mercado Pago): una cuenta **vendedora** de
   prueba con una aplicación de *Suscripciones*, y una cuenta **compradora** de
   prueba. Son **dos aplicaciones distintas** a la de producción: la prueba
   manual nunca puede desviar notificaciones de prod.
3. **Cargar las credenciales de prueba en `.env.dev`**, sin comillas:
   `MP_ACCESS_TOKEN` (el de la vendedora de prueba) y `MP_WEBHOOK_SECRET` (el de
   la aplicación de prueba). Recrear la app de dev para que las lea
   (`env_file` se lee al arrancar):

   ```bash
   docker compose -p arandano-dev -f docker/compose.dev.yml up -d --force-recreate app
   ```

4. **Dar de alta un local de dev en trial** (sin `--exento`; mismo reescrito de
   host que en *Crear un tenant*) y definirle clave con `usuario:clave`:

   ```bash
   MIGRATE_DATABASE_URL="$(grep -m1 MIGRATE_DATABASE_URL .env.dev | cut -d= -f2- | sed 's/@postgres:5432/@100.64.81.63:5433/')" \
   DOMINIO_BASE=dev.arandano.app \
     npm run tenant:crear -- --subdominio=cobro --nombre="Local de cobro" \
       --duenio=cobro@ejemplo.com --duenio-nombre="Cobro"
   ```

5. **Exponer dev con Tailscale Funnel, sólo durante la prueba.** Dev escucha
   únicamente por Tailscale, así que Mercado Pago no le llega sin esto. **El
   destino tiene que ser la IP de Tailscale, no el puerto pelado**: dev publica
   la app sólo en `100.64.81.63:3000` (`docker/compose.dev.yml`), y
   `tailscale funnel 3000` apunta a `127.0.0.1:3000`, donde no escucha nada
   (el funnel quedaría apuntando a nada y el webhook nunca llegaría).

   ```bash
   tailscale funnel --bg http://100.64.81.63:3000
   tailscale funnel status        # anotar la URL https://….ts.net
   ```

   **Ojo con el `Host`, que es el obstáculo de esta prueba.** La ruta
   `/api/mercadopago` sólo responde en el ápex (`tenantDelRequest()` tiene que
   dar `apex`, si no contesta 404), y el ápex de dev es `dev.arandano.app`
   (`DOMINIO_BASE` en `docker/compose.dev.yml`). Un request que entra por el
   funnel trae `Host: <algo>.ts.net`, que la app trata como dominio ajeno: 404,
   y Mercado Pago lo ve como un webhook roto. Funnel no reescribe el `Host`.
   Salida: durante la fase del webhook, recrear la app de dev con
   `DOMINIO_BASE=<host del funnel>` (editando la línea del compose a mano, sin
   commitearla) para que el ápex sea el del funnel. Se puede hacer **después**
   de pagar: Mercado Pago reintenta una notificación durante horas con la firma
   original, así que se paga primero con la base normal (el checkout y el
   `back_url` necesitan `cobro.dev.arandano.app`) y después se cambia
   `DOMINIO_BASE` para recibir los webhooks. Restaurar la línea al terminar.

   **Alternativa que no toca dev, y la que se usó el 2026-12-03: un proxy
   local descartable delante del funnel**, que reescribe el host a
   `dev.arandano.app`. Un Caddyfile de un solo uso, fuera del repo (por ejemplo
   `/tmp/funnel-host.Caddyfile`):

   ```
   {
     auto_https off
     admin off
   }
   http://:8088 {
     bind 127.0.0.1
     reverse_proxy 100.64.81.63:3000 {
       header_up Host dev.arandano.app
       header_up X-Forwarded-Host dev.arandano.app
     }
   }
   ```

   Las tres cosas se aprendieron fallando:
   - **`X-Forwarded-Host` también**: `lib/tenant/desde-request.ts` lo lee ANTES
     que `Host`, y Caddy lo completa con su propia dirección. Reescribiendo sólo
     `Host`, la home respondía 404.
   - **`http://:8088` con `bind`, no `http://127.0.0.1:8088`**: este último es
     un matcher de host, y el funnel le llega con `Host: <algo>.ts.net`: Caddy
     no matchea ningún sitio y responde un 200 vacío, que Mercado Pago tomaría
     por entregado.
   - **Probarlo desde afuera, no desde el servidor**: el nombre `.ts.net`
     resuelve en el servidor a `100.64.81.63`, y el `:443` de esa IP lo atiende
     el Caddy de producción, que no tiene ese certificado (error TLS). Para
     probar el funnel de verdad, resolver la IP pública por DNS sobre HTTPS y
     forzarla con `curl --resolve <host>:443:<ip>`.

   Con la imagen de Caddy del stack, sin instalar nada:

   ```bash
   docker run -d --rm --name funnel-proxy-mp --network host --memory=128m --cpus=0.25 \
     -v /tmp/funnel-host.Caddyfile:/etc/caddy/Caddyfile:ro caddy:2.11.4-alpine
   tailscale funnel --bg http://127.0.0.1:8088
   ```

   La primera vez Tailscale pide habilitar HTTPS y Funnel en el tailnet: el
   comando imprime un link de `login.tailscale.com` que abre el dueño, y se
   queda esperando hasta que lo apruebe (corrido sin terminal no imprime nada:
   correrlo con `! ` desde la sesión). Apagar el proxy junto con el funnel al
   terminar. La alternativa de cambiar `DOMINIO_BASE` de dev sigue valiendo.
6. **En el panel de la aplicación de prueba**, configurar el webhook en
   `<URL del funnel>/api/mercadopago`, evento **Planes y suscripciones**, y
   copiar el secreto a `MP_WEBHOOK_SECRET` si no era el mismo.
7. **Suscribirse pagando con la cuenta compradora de prueba**, desde
   `/suscripcion` del local `cobro`, con el mail de esa compradora como
   `payer_email`. Anotar:
   - qué webhooks llegan y en qué orden (`subscription_preapproval`,
     `subscription_authorized_payment`);
   - qué trae `data.id` en cada tipo;
   - que `x-signature` viene y valida (si la ruta responde 404, mirar el log
     de la app: es lo que hace con una firma que no valida);
   - a cuánto tiempo del alta llega el primer cobro (el spec infiere ~1 hora);
   - que `acceso_hasta` y `estado` quedan como pide el spec: `estado = ACTIVO`
     y `acceso_hasta` en la más tardía entre la `next_payment_date` de la
     suscripción y un mes después del cobro; y mientras no hay cobro, al menos
     `ahora + 48 h`;
   - **cuánto tarda el webhook del cobro aprobado respecto de la fecha del
     débito** (en el segundo débito, o mirando `date_created` del
     `authorized_payment` contra la llegada): de eso depende que alcancen los
     `DIAS_DE_GRACIA_SILENCIOSA` (ver *Cuando un cobro no entra*).
8. **El punto que decide el ciclo: cambiar el monto sobre una suscripción
   `authorized`.** Desde `/suscripcion`, cambiar a otro plan (llama a
   `cambiarMonto`: `PUT /preapproval/{id}` con `auto_recurring.transaction_amount`).
   Entrar al panel de la **compradora** de prueba y mirar la suscripción:
   **¿le pide volver a autorizar?** Anotar además desde qué débito rige el
   monto nuevo.

   > **Si pide volver a autorizar: FRENAR ACÁ y volver al dueño.** La decisión
   > 3 del spec (las subas de precio alcanzan a los ya suscriptos, sin que
   > nadie intervenga) deja de ser automática: cada suba obligaría a cada
   > local a reautorizar. No se deploya el cobro hasta que el dueño decida qué
   > hacer.
9. **Pagar con un mail distinto del `payer_email`** y anotar el error que ve el
   pagador. Si es confuso, ajustar la aclaración sobre el mail en
   `app/suscripcion/`.
10. **Apagar el funnel** con `tailscale funnel reset` (la ayuda de la CLI sólo
    ofrece `<destino>`, `status` y `reset`) y comprobar con `tailscale funnel
    status` que no queda nada expuesto. Si se usó el proxy descartable, matarlo
    también.
11. **Anotar lo medido** en la entrada del ciclo de
    `docs/contexto/proximos-pasos.md` (reemplazar el "pendiente") y corregir lo
    que el spec marcó como *inferencia* y salió distinto.

Hasta que esto esté hecho, **no se enciende el cobro en producción**: se puede
deployar el ciclo, pero sin credenciales (ver abajo) y con todos los locales
exentos, que es como queda prod tras la migración.

### Encender el cobro en producción

El deploy del ciclo **no exige** las variables: sin credenciales el cobro falla
cerrado (`/suscripcion` dice que no está disponible) y el healthcheck sólo se
pone rojo si además existe algún local no exento. Así el ciclo se puede deployar
antes de tener la cuenta productiva lista. Para encenderlo:

1. **Copiar el compose de prod, antes del próximo deploy.** El gate compara
   `/srv/arandano/prod/docker-compose.yml` contra `docker/compose.prod.yml` y
   aborta si difieren. **Esto es obligatorio para el PRIMER deploy de esta rama,
   se encienda el cobro o no**: el compose trae las variables `MP_*` nuevas.

   ```bash
   cp docker/compose.prod.yml /srv/arandano/prod/docker-compose.yml
   ```

2. **Crear la aplicación de Suscripciones de Mercado Pago en la cuenta personal
   del dueño** (decisión del dueño por ahora; costo de cambiarla después en
   `docs/contexto/riesgos-y-decisiones-abiertas.md`). En esa aplicación:
   - webhook en `https://arandano.app/api/mercadopago`, evento **Planes y
     suscripciones**;
   - el **Access Token** de producción y la **clave secreta del webhook**.
3. **Cargarlos en `/srv/arandano/prod/.env`, SIN comillas.**

   ```
   MP_ACCESS_TOKEN=APP_USR-xxxxxxxx
   MP_WEBHOOK_SECRET=xxxxxxxx
   ```

   Sin comillas porque `scripts/aplicar-precios.sh` lee este archivo con
   `docker run --env-file`, que **no** las saca (el `env_file:` de Compose sí):
   un `MP_ACCESS_TOKEN="APP_USR-…"` llegaría al contenedor con las comillas
   adentro y Mercado Pago contestaría 401 todos los días. El script lo chequea y
   se niega a correr con comillas.
4. **Recrear la app** para que tome las variables (se leen al arrancar), o
   deployar: el siguiente `deploy.sh` las toma solo.
5. **Comprobar:** el healthcheck detallado tiene que decir
   `cobro: mercadopago=configurado`, y `/suscripcion` de un local no exento ya
   ofrece los planes en vez de "el cobro no está disponible".

### Cuando un cobro no entra

Lo que hace la app sola, para saber qué está viendo un dueño que escribe
(decisiones de la revisión final, Rulings 12–14; las tres son del controller y
las revisa el dueño):

- **Los primeros 3 días de gracia no se avisa nada.** `acceso_hasta` es el
  instante del próximo débito, así que todo local que paga queda en gracia
  hasta que llega el webhook del cobro aprobado. Durante
  `DIAS_DE_GRACIA_SILENCIOSA` (`lib/suscripcion/acceso.ts`) ni el dueño ni el
  empleado ven "Tu pago no entró", y `/suscripcion` dice que el débito "se está
  procesando". El acceso y la fecha de suspensión (10 días después de
  `acceso_hasta`) no cambian. Un trial vencido avisa desde el primer día.
- **Pasado el silencio, el dueño puede pagar con otro medio.** Mercado Pago no
  cancela la suscripción hasta el tercer débito rechazado, así que un local en
  gracia o suspendido suele tener todavía una `authorized` viva. `/suscripcion`
  le ofrece *Pagar con otro medio*: elegir plan y mail de nuevo; `suscribir`
  cancela la anterior en Mercado Pago **antes** de crear la nueva (nunca dos
  débitos vivos) y la nueva cobra ya. Con el acceso al día, volver a
  suscribirse sigue rechazado (`YA_SUSCRIPTO`): eso es un cambio de plan.
- **Las 48 h provisorias al autorizar van una vez por local.** No se dan si el
  local ya tiene una suscripción que terminó sin ningún cobro (cortan el ciclo
  baja → alta → tarjeta que autoriza pero no paga). Un checkout abandonado que
  después se reemplazó también cuenta: ese dueño espera al primer cobro, que
  en un local vencido sale en el momento.
- **Un cobro se acredita aunque su webhook no entre.** Mercado Pago puede
  avisar un cobro antes de que exista en su API, y no siempre reintenta (lo
  vimos en la verificación). Por eso cada notificación de la suscripción le
  pide a Mercado Pago todos los cobros de esa suscripción y acredita los que
  falten, y la pasada diaria del timer (*El timer diario de precios*) hace lo
  mismo con todas las vivas y las canceladas hace menos de 40 días. Un cobro
  perdido entra, a más tardar, al día siguiente. Para forzarlo a mano con un
  local que escribe "pagué y me sigue apareciendo vencido", correr el timer a
  mano (`sudo ./scripts/aplicar-precios.sh`): reconcilia antes que nada.
- **Un cobro acredita aunque `next_payment_date` venga vieja**: el acceso va a
  la más tardía entre esa fecha y un mes después del débito. Y un cobro
  aprobado de una suscripción todavía `pending` (la notificación `authorized`
  se perdió) la pasa a `authorized`, así `aplicar-precios` la alcanza.

### El timer diario de precios

Las subas de precio anunciadas se aplican a las suscripciones de Mercado Pago
con `scripts/aplicar-precios.sh`, que dispara un timer de systemd del host a las
09:00 UTC (06:00 ART): hasta que exista pg-boss no hay dónde colgar un job.
**Antes de los precios, el mismo script reconcilia los cobros**
(`scripts/reconciliar-cobros.mts`, ver *Cuando un cobro no entra*), y una falla
de un paso no saltea el otro; el dead man's switch se pinga sólo si salieron
los dos. La reconciliación acredita con el rol de la app, así que el `.env` de
prod necesita también `DATABASE_URL` sin comillas (ya lo tiene: la app la usa). Como
los backups, **un timer que deja de correr no avisa**, así que lleva su propio
dead man's switch. Una sola vez:

1. En healthchecks.io, crear un check **separado** (no compartir el de los
   backups: uno sano taparía al otro): `arandano-aplicar-precios`, period 1
   día, grace 2 horas. Anotar la URL de ping.
2. Agregarla a `/etc/arandano/backup.env` (el mismo archivo 0600 de los
   backups; `sudo -e` lo edita sin cambiar permisos):

   ```
   ARANDANO_DMS_PRECIOS_URL=https://hc-ping.com/XXXXXXXX
   ```

3. Instalar el timer (idempotente):

   ```bash
   sudo ./scripts/setup-host.sh
   systemctl list-timers arandano-aplicar-precios.timer
   ```

4. Probarlo una vez a mano **con `MP_*` ya cargadas en el `.env` de prod**:

   ```bash
   sudo ./scripts/aplicar-precios.sh
   journalctl -u arandano-aplicar-precios.service -n 50
   ```

   Sin suscripciones atrasadas no hace nada y pinga igual: lo que prueba es que
   la imagen, la red y el `.env` andan. Si falta la URL del dead man's switch o
   hay comillas en una variable, sale con el motivo en el log.

Sin `ARANDANO_DMS_PRECIOS_URL` el script se niega a correr (error explícito, no
silencio): sin alarma, el día que el timer se pare nadie se entera, y una suba
anunciada quedaría sin aplicar.

### Anunciar una suba de precio

`npm run planes:precio` inserta un precio nuevo con `vigente_desde = ahora + 30
días` (no acepta menos: es una promesa al cliente, y la base la repite con un
`CHECK`). Desde ese momento los dueños de los locales de ese plan ven el aviso
en la app, y el día que rige el timer diario se la aplica a cada suscripción.
Corre como `arandano_owner`, así que se llega igual que a `leads` y a
`definir-clave`. Contra **dev**:

```bash
MIGRATE_DATABASE_URL="$(grep -m1 MIGRATE_DATABASE_URL .env.dev | cut -d= -f2- | sed 's/@postgres:5432/@100.64.81.63:5433/')" \
  npm run planes:precio -- --plan=PROFESIONAL --monto=89900
```

Contra **producción**, adentro de la imagen de migración, enganchada a la red
del stack (el Postgres de prod no publica puertos; el host de la URL ya es
`@postgres:5432`, sin reescribir):

```bash
SHA=$(docker inspect --format '{{.Config.Image}}' arandano-prod-app-1 | cut -d: -f2)
docker run --rm --network arandano-prod_default \
  -e MIGRATE_DATABASE_URL="$(grep -m1 MIGRATE_DATABASE_URL /srv/arandano/prod/.env | cut -d= -f2-)" \
  --entrypoint npx "arandano-migrate:$SHA" \
  tsx scripts/precio-de-plan.mts --plan=PROFESIONAL --monto=89900
```

`--plan` es `BASICO`, `NEGOCIO` o `PROFESIONAL` (Premium es a medida) y `--monto`
son pesos enteros, IVA incluido. Imprime la fecha desde la que rige. **No hay
comando para borrar o corregir un precio anunciado**: las filas son el historial
y no se editan ni se borran. **Verificar plan y monto antes de apretar Enter**:
un anuncio equivocado ya se le mostró a los dueños y no hay camino prolijo para
retirarlo (el spec no construyó uno); corregirlo es una decisión del dueño, no
un `DELETE` a mano.

Para aplicar a mano (sin esperar al timer) un precio que ya rige: `sudo
./scripts/aplicar-precios.sh`.

### Qué incluye cada plan: funciones, límites y excepciones

Lo que un local ve y puede usar sale de la base, no del código: cambiarlo no
lleva deploy. Spec: `docs/superpowers/specs/2026-12-03-funciones-por-plan-design.md`.
Tres tablas: `funciones` (el catálogo: clave, tipo, rótulo), `funciones_de_plan`
(una fila por plan, función y `vigente_desde`: son filas de historial, como los
precios) y `excepciones_de_funcion` (por local). Una función es **interruptor**
(`si` / `no`) o **cantidad** (un entero o `ilimitado`; hoy sólo `usuarios`). Se
resuelve en este orden: local **exento** (`acceso_hasta` NULL) tiene todo e
ilimitado; si no, la **excepción** del local; si no, la fila vigente de su
**plan**; y un local sin plan que no es exento (la prueba) recibe lo que tenga
Profesional. Premium no tiene filas: es a medida, con excepciones.

**Cambiar una función o un límite de un plan.** Sin `--aplicar` es un ensayo:
no escribe, dice qué cambiaría y a cuántos locales alcanza (los exentos no
cuentan: tienen todo igual).

```bash
npm run planes:funcion -- NEGOCIO arca si                      # ensayo
npm run planes:funcion -- NEGOCIO arca si --aplicar            # rige ya
npm run planes:funcion -- NEGOCIO usuarios 3 --desde 2027-02-01 --aplicar
```

- Un **aumento** (prender una función, subir un límite) rige en el momento; si
  se pasa `--desde` rige desde esa fecha, a las 00:00 de Argentina.
- Un **recorte** (apagar una función, bajar un límite) es para el que ya paga
  una suba de precio, así que exige `--desde` con **30 días o más**, igual que
  `planes:precio`. El comando lo valida antes de escribir y dice la fecha
  mínima; la base lo repite con el trigger `funciones_de_plan_aviso_de_recorte`
  (si alguien inserta a mano, rebota igual). Desde que se anuncia, los dueños de
  los locales afectados ven el aviso en la app.
- `anunciado_en` es siempre el `now()` de la base: no se puede anunciar un
  recorte "con fecha atrasada" para saltearse el aviso.
- Un valor inválido o una función inexistente se rechaza, no se guarda: un
  `arka` mal escrito no apaga nada en silencio. Como los precios, **no hay
  comando para borrar ni corregir una fila ya anunciada**: se corrige con otra
  fila posterior, y un recorte equivocado ya anunciado es decisión del dueño.
- `ventas_stock_caja` y `catalogo_publico` **no se apagan** con este comando
  (rechaza el `no`): la app no los mira para bloquear nada, así que apagarlos
  sólo haría que la página de precios mintiera. Cambiar eso es una migración.

**Una excepción para un local** (un Profesional sin ARCA, un Negocio con 20
usuarios). Rige **en el momento y sin aviso**: es un acuerdo con ese cliente.
Le gana al plan y **sobrevive a un cambio de plan**.

```bash
npm run planes:excepcion -- flor usuarios 20 --aplicar
npm run planes:excepcion -- flor arca no --aplicar
npm run planes:excepcion -- flor usuarios --quitar --aplicar
```

Con una excepción viva para esa función hay que `--quitar` antes de dar otra
(el comando lo dice). Quitarla no borra la fila: pone `quitada_en` y queda de
historial. Un local con excepción no recibe el aviso de recorte de esa función.
Los locales exentos (MundoPCell, Waffles Pro) tienen todo y no les afecta
ninguna de estas filas.

**Contra dev y contra producción** se llega igual que con `planes:precio` (los
comandos corren como `arandano_owner`; la app sólo puede leer estas tablas). Dev:

```bash
MIGRATE_DATABASE_URL="$(grep -m1 MIGRATE_DATABASE_URL .env.dev | cut -d= -f2- | sed 's/@postgres:5432/@100.64.81.63:5433/')" \
  npm run planes:funcion -- NEGOCIO arca si
```

Producción, adentro de la imagen de migración enganchada a la red del stack
(el cambio de `--entrypoint npx ... tsx scripts/<archivo>.mts` es lo único que
varía entre comandos):

```bash
SHA=$(docker inspect --format '{{.Config.Image}}' arandano-prod-app-1 | cut -d: -f2)
docker run --rm --network arandano-prod_default \
  -e MIGRATE_DATABASE_URL="$(grep -m1 MIGRATE_DATABASE_URL /srv/arandano/prod/.env | cut -d= -f2-)" \
  --entrypoint npx "arandano-migrate:$SHA" \
  tsx scripts/funcion-de-plan.mts NEGOCIO arca si --aplicar
```

y con `tsx scripts/excepcion-de-funcion.mts flor arca no --aplicar` para una
excepción. Correr siempre primero sin `--aplicar` y leer el recuento.

**Agregar una función nueva** (siempre lleva deploy: alguien escribe su
bloqueo; lo que no lleva deploy es moverla de plan o cambiar su límite). Tres
piezas que tienen que ir juntas:

1. **Migración aditiva** que inserta la función en `funciones` (clave, tipo,
   rótulo con `{n}` si es una cantidad, orden) y **una fila por plan** en
   `funciones_de_plan` con `carga_inicial = true`, que es la que no pide aviso
   (hay un índice único: una sola carga inicial por plan y función). Sin la fila
   de un plan, ese plan no tiene la función: falla cerrado, no abierto.
2. **La constante en `lib/planes/funciones.ts`** (`INTERRUPTORES` o
   `CANTIDADES`): el código la nombra y el compilador rechaza una mal escrita.
   El test de paridad de `lib/planes/funciones.test.ts` falla si la lista del
   código y la tabla no coinciden, en cualquiera de las dos direcciones.
3. **El código que la bloquea**, del lado del servidor (acción, ruta, emisión),
   no sólo en la UI, más la entrada bloqueada con su "Disponible en <plan>".

La página de precios (`/sitio`) lista lo que dan los planes leyendo la misma
tabla, así que una función nueva aparece sola en las tarjetas: no se promete lo
que la app no hace, y por eso no se carga hasta que existe su bloqueo.

### El check `planes` del healthcheck

El canario es exento, y para un exento la consulta de funciones no corre: sin
este check el gate nunca la probaba. `planes` le pregunta al canario **como si
estuviera en prueba** (sin tocar su fila), con el rol de la app y su RLS, y
exige lo estructural, no lo comercial: `ventas_stock_caja` prendido y un
límite de usuarios que exista, mayor que 0 o ilimitado (`planes:
trial=ventas_stock_caja,usuarios=15` con la carga inicial). Rojo, y el deploy
revierte, si la consulta tira (un `GRANT` faltante sobre las tablas de
funciones) o si da sin ventas o con 0 usuarios (la falla cerrada de una fila
que la app no ve: carga inicial ausente o policy rota). Cambiar el límite de
Profesional con `planes:funcion` **no** lo pone rojo: el número que reporta
cambia y nada más.

### El check `cobro` del healthcheck

Pasa en dos casos: hay credenciales de Mercado Pago
(`cobro: mercadopago=configurado`) o no las hay pero **ningún local paga**
(`mercadopago=sin configurar, ningún local paga`). Se pone **rojo**, y por lo
tanto el deploy revierte, en un solo caso:

> `hay locales que pagan y Mercado Pago no está configurado: cargar
> MP_ACCESS_TOKEN y MP_WEBHOOK_SECRET`

Significa que existe al menos un local con `acceso_hasta` no nulo —no exento—
y la app no ve las dos variables. Ese local corre hacia la suspensión sin
poder pagar. Qué hacer:

- **Primero, ¿es un error o es un local de más?** Un `tenant:crear` sin
  `--exento` (el canario, una demo) crea un local que paga. Si no debía pagar,
  se corrige en la base como `arandano_owner` (`UPDATE tenants SET
  acceso_hasta = NULL …`); no se cargan credenciales para tapar un alta mal
  hecha.
- Si el local sí paga: cargar `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET` en
  `/srv/arandano/prod/.env` (sin comillas) y recrear la app, como en *Encender
  el cobro en producción*.
- También sale rojo, con otro mensaje, si `hay_locales_con_cobro()` falla o
  devuelve algo que no es un booleano: es falla cerrada a propósito. Ahí el
  problema es el `EXECUTE` de la función (`setup-db-roles.sh` lo otorga por
  nombre; ver *El `EXECUTE` de una función nueva no es automático*).
