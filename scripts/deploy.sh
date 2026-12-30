#!/usr/bin/env bash
# El gate de deploy. Ver docs/superpowers/specs/2026-08-06-deploy-design.md.
#
# Sin feature flags, este script, el healthcheck y el rollback son la ÚNICA red
# entre un error y todos los clientes a la vez. Un paso decorativo acá no es un
# gate incompleto: es un gate que miente.
#
# Este script ORQUESTA y no decide: toda la lógica que decide algo vive en
# scripts/lib/deploy-comun.sh, con unitarios que corren sin Docker.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
source scripts/lib/deploy-comun.sh

TIPO_VERSION=patch
OBJETIVO=prod
FUERA_DE_MAIN=false

uso() {
  cat >&2 <<'EOF'
uso: deploy.sh [--minor] [--objetivo=prod|ensayo] [--permitir-fuera-de-main]

  --minor     sube MINOR en vez de PATCH. MINOR es para lo que el cliente ve
              (pantalla nueva, módulo, feature); PATCH para todo lo demás.
  --objetivo  prod (default) o ensayo. Con ensayo corre la secuencia completa
              contra el stack descartable, sin tagear ni pushear.
  --permitir-fuera-de-main
              SÓLO EMERGENCIAS. Publica en prod aunque el commit no esté en el
              main de origin, o aunque no se pueda consultar. Deja un aviso al
              principio y al final. Después hay que llevar el commit a main: si
              no, el próximo deploy lo saca de producción.

códigos de salida — lo primero que conviene mirar en un cron o un CI:
  0  deploy ok, sin nada pendiente.
  1  abortó SIN tocar el objetivo (pasos 1-12): nada pasó, no hay nada que
     revisar en el objetivo mismo.
  2  uso inválido (argumentos).
  3  el rollback automático TAMBIÉN falló. El peor caso: puede hacer falta
     atención manual inmediata — ver el bloque que imprime qué imagen corría,
     a cuál intentó volver y qué comando correr.
  4  el objetivo quedó sirviendo la imagen NUEVA y sana, pero el tag de git
     no se pudo crear o pushear — pendiente, no dispara rollback.
  5  rollbackeó con éxito: el objetivo terminó sirviendo la imagen ANTERIOR,
     sana. Distinto de 1 a propósito — "no pasó nada" y "se migró, se
     promovió y se revirtió solo" son mañanas distintas, aunque las dos
     dejen al objetivo intacto.
  6  el deploy salió bien pero la LIMPIEZA de la máquina falló: arandano-dev
     no volvió a levantar, arandano-stage quedó arriba, o las dos. El
     objetivo está sirviendo la imagen nueva y sana; lo que quedó roto es el
     entorno de trabajo del servidor. Como el 4, no dispara rollback y no
     hay nada que revertir — pero hace falta arreglar la máquina antes del
     próximo deploy.

  130 / 143  interrumpido por señal (Ctrl-C / TERM). Frena donde estaba y
     corre la limpieza igual; en qué estado quedó el objetivo depende de qué
     paso lo agarró — el log dice cuál fue el último.
EOF
  exit 2
}

for arg in "$@"; do
  case "$arg" in
    --minor)      TIPO_VERSION=minor ;;
    --permitir-fuera-de-main) FUERA_DE_MAIN=true ;;
    --objetivo=*)
      OBJETIVO="${arg#*=}"
      # --objetivo= (vacío) no es lo mismo que omitir el flag: omitido, el
      # default sigue siendo "prod". Vacío quedaría indistinguible de eso y el
      # case de abajo lo rechazaría con "objetivo inválido: " en blanco, sin
      # decir que el problema es el flag vacío. Mismo guard que --a= en
      # rollback.sh, por el mismo motivo.
      [[ -n "$OBJETIVO" ]] || { error "--objetivo necesita un valor (prod o ensayo); vino vacío"; uso; }
      ;;
    -h|--help)    uso ;;
    *) error "argumento desconocido: $arg"; uso ;;
  esac
done

# El URL_SALUD de `prod` entra por el site block `localhost:443` del Caddyfile,
# NO por el `:80`, que desde el cutover es sólo `redir https://{host}{uri}`.
#
# Se valida el certificado contra la raíz de la CA interna de Caddy (ver
# extraer_ca_caddy): así el poll detecta también que Caddy no haya podido
# aprovisionar el certificado, que antes pasaba desapercibido.
#
# `ensayo` sigue pegando directo al puerto de la app: ese stack no tiene Caddy
# (compose.ensayo.yml define sólo postgres y app), así que el ensayo del gate
# NO ejercita ni el proxy ni el TLS. Es un punto ciego real y conocido; la
# única verificación de esa parte es un deploy contra producción.
#
# DOMINIO_BASE_CANARIO y NOMBRE_CANARIO alimentan el paso 14 (alta del
# canario contra el objetivo): mismo dominio que ARANDANO_DB_ESPERADA usa
# para identificar el stack, uno por rama del case, para que la URL que
# imprime crear-tenant.mts sea la real del objetivo y no la de stage.
case "$OBJETIVO" in
  prod)   DIR=/srv/arandano/prod;   URL_SALUD=https://localhost;         TAGEA=true;  DOMINIO_BASE_CANARIO=arandano.app;       NOMBRE_CANARIO="Canario" ;;
  ensayo) DIR=/srv/arandano/ensayo; URL_SALUD=http://100.64.81.63:3002;  TAGEA=false; DOMINIO_BASE_CANARIO=stage.arandano.app; NOMBRE_CANARIO="Canario de ensayo" ;;
  *) error "objetivo inválido: $OBJETIVO"; uso ;;
esac

# KNOCK_API_KEY, antes que nada que toque el stack: ver clave_knock_presente
# (deploy-comun.sh) para por qué no alcanza con el `:?` de compose.prod.yml.
if [[ "$OBJETIVO" == prod ]] && ! clave_knock_presente "$DIR"; then
  error "falta KNOCK_API_KEY en $DIR/.env — compose.prod.yml la exige (sin ella no sale ningún mail del registro público); es la sk del entorno Production de Knock"
  exit 1
fi

# El token y la CA del objetivo. Se resuelven una vez, temprano: si falta el
# token, es mejor abortar antes de buildear que después de promover.
TOKEN_SALUD=$(token_salud "$DIR")
CA_SALUD=""
if [[ "$URL_SALUD" == https://* ]]; then
  CA_SALUD=$(mktemp -p /var/tmp arandano-ca.XXXXXXXX)
  extraer_ca_caddy "$DIR" "$CA_SALUD"
fi

# BETTER_AUTH_SECRET, mismo momento y mismo motivo que TOKEN_SALUD arriba —
# ver secreto_auth_presente (deploy-comun.sh) para por qué ningún otro paso
# del gate detecta esto: ni el healthcheck (Postgres, rol, tenant, no
# autenticación) ni los smoke tests (corren contra stage, que lo lleva
# inline en su compose y no en un .env). Sin este chequeo, faltar la
# variable en $DIR/.env promueve una imagen donde TODAS las páginas de
# tenant dan 500, con el gate entero en verde y taggeado como release buena.
if ! secreto_auth_presente "$DIR"; then
  error "falta BETTER_AUTH_SECRET en $DIR/.env — sin él, Better Auth tira error al construir cualquier instancia por tenant y toda página de tenant da 500"
  exit 1
fi

# Un solo deploy a la vez. A diferencia de backup.sh, que ante un lock tomado se
# saltea la corrida y sale con 0, acá se ABORTA: saltearse un deploy en silencio
# y devolver éxito es cómo alguien termina creyendo que promovió algo que nunca
# promovió.
#
# El fd 9 queda abierto durante TODO el script: eso es lo que mantiene el lock
# tomado. Pero un fd abierto con `exec` se hereda por cualquier hijo que este
# script lance (npm, npx, docker...) salvo que se cierre a propósito. Si algún
# hijo dejara un proceso huérfano vivo más allá de este script (un worker de
# vitest o de eslint mal reapeado, por ejemplo), ese huérfano se queda con el
# fd abierto y el lock nunca se libera del todo — la próxima corrida se niega
# con "ya hay un deploy corriendo" sin que haya nada corriendo de verdad. Por
# eso los comandos largos de acá para abajo lo cierran con `9>&-` explícito.
exec 9>/var/lock/arandano-deploy.lock
if ! flock -n 9; then
  error "ya hay un deploy corriendo"
  exit 1
fi

DEV_FRENADA=false

# Nombre y flag de la shadow database del paso 3, declarados ACÁ y no en el
# paso mismo: el trap corre pase lo que pase, incluida una señal a mitad del
# paso 3, y necesita poder nombrarla y saber si está viva sin importar en qué
# punto del script haya sido interrumpido.
SOMBRA=arandano-deploy-sombra
SOMBRA_ACTIVA=false

# El mail del dueño del canario, en una variable por el mismo motivo que
# NOMBRE_CANARIO_STAGE (paso 8): estaba repetido como literal en cuatro lugares
# —el alta de stage, la definición de su clave, el alta contra el objetivo real
# y el login del paso 9, este último en OTRO archivo—, y cuatro literales
# idénticos son cuatro literales que un día se editan tres. Falla cerrado si se
# desincronizan (el login daría rojo), pero el rojo diría "el login se rompió" y
# no "cambiaste el mail en un lado solo", que es media noche de diferencia.
MAIL_CANARIO=canario@arandano.app

# Corre pase lo que pase, y preserva el código de salida original: si lo
# pisáramos con el del último comando de limpieza, un deploy fallido podría
# reportar éxito.
limpiar() {
  local codigo=$? rc=0 fallo_limpieza=false
  set +e
  # La raíz de la CA es un temporal en claro; se va pase lo que pase. Va ACÁ y
  # no en un `trap ... EXIT` propio porque un segundo trap de EXIT REEMPLAZA a
  # éste en silencio (no se acumulan), y perder esta función deja ~1,28 GB de
  # tmpfs reservados y arandano-dev abajo. Y va DESPUÉS del `local codigo=$?`:
  # esa línea es la que captura el código de salida original, y cualquier
  # comando antes de ella lo pisa. `${CA_SALUD:-}` y no `$CA_SALUD` porque bajo
  # `set -u` esta función tiene que poder evaluarse aunque el script haya muerto
  # antes de que el `case` del objetivo asigne la variable.
  rm -f "${CA_SALUD:-}"
  # La shadow database primero: 512 MiB más 320 MiB de tmpfs pinchados en una
  # caja de 7.6 GB, justo en el momento en que alguien aborta un deploy y está
  # por reintentar. `docker rm -f` sobre un contenedor que ya no existe sale 0
  # en este host, así que no hay drama en llamarlo de más — lo que no puede
  # pasar es llamarlo de menos.
  if [[ "$SOMBRA_ACTIVA" == true ]]; then
    log "bajando la shadow database"
    docker rm -f "$SOMBRA" >/dev/null 2>&1
  fi
  if docker ps --filter name=arandano-stage --format '{{.Names}}' | grep -q .; then
    log "bajando arandano-stage"
    # IMAGE_TAG es obligatorio en compose.stage.yml (con `:?`) y Compose lo
    # exige para CUALQUIER subcomando, incluido `down` — lo interpola al
    # parsear el archivo, no sólo al levantar el servicio. `${SHA:-}` y no
    # `$SHA` a secas: si algo interrumpe el script ANTES de que la línea de
    # más abajo asigne SHA, esta función igual tiene que poder evaluarse bajo
    # `set -u` — aunque en la práctica el `if` de arriba ya garantiza que
    # sólo se llega acá si stage llegó a levantarse, y eso no pasa antes de
    # que SHA exista.
    #
    # SIN silenciar la salida ni el exit code: un `down -v` que fallara acá
    # se leía como éxito (stdout/stderr a /dev/null, código descartado) y
    # dejaba ~1,28 GB de tmpfs reservados — la aritmética de memoria del
    # PRÓXIMO deploy (prod 3200 + build 2048 + esos 1280 + sistema) deja de
    # cerrar sin que nada lo avise. Encontrado por revisión y reproducido:
    # con el `down` roto a propósito, el script igual imprimía "ensayo en
    # stage ok" y salía 0 con stage arriba. `rc` se captura explícito (no con
    # `||` en el `if`) porque `set +e` ya está activo en esta función.
    IMAGE_TAG="${SHA:-}" docker compose -f docker/compose.stage.yml down -v
    rc=$?
    if [[ "$rc" -ne 0 ]]; then
      fallo_limpieza=true
      error "no se pudo bajar arandano-stage (exit $rc) — quedó arriba con ~1,28 GB de tmpfs reservados; bajarlo a mano (docker compose -f docker/compose.stage.yml down -v) antes del próximo deploy"
    fi
  fi
  if [[ "$DEV_FRENADA" == true ]]; then
    log "volviendo a levantar arandano-dev"
    # --wait: sin él, `up -d` vuelve en cuanto los contenedores arrancan, no
    # cuando postgres está realmente healthy — un "éxito" acá sería débil.
    # Mismo motivo que el paso 8 con stage. Y sin silenciar salida ni exit
    # code, por la misma razón que el `down -v` de arriba: encontrado por
    # revisión, con el `up` roto a propósito el script igual terminaba en 0
    # sin decir que dev había quedado abajo.
    docker compose -f docker/compose.dev.yml up -d --wait
    rc=$?
    if [[ "$rc" -ne 0 ]]; then
      fallo_limpieza=true
      error "arandano-dev no volvió a levantar (exit $rc) — atenderlo a mano antes de reintentar deploy.sh"
    fi
  fi
  # Un deploy que terminó bien (codigo=0) pero dejó la limpieza a medias no es
  # un éxito: es justo el defecto que encontró la revisión — "ensayo en stage
  # ok" en pantalla y salida 0 con dev abajo. Si el codigo original YA era
  # distinto de 0, se respeta ese (es la causa raíz real, y todos los códigos
  # que llegan acá ya piden atención igual); si era 0, una limpieza rota lo
  # vuelve 6.
  #
  # 6 y NO 1, que es como estaba: esta función corre DESPUÉS de los pasos 13-15,
  # así que el caso real es producción ya promovida, sana y tageada, y recién
  # ahí el `up` de arandano-dev fallando (a dev le pasa: pasó horas en
  # Exited(1) mientras se escribía este mismo script). Salir 1 ahí es afirmar
  # "abortó SIN tocar el objetivo: nada pasó" —el significado que le dan el
  # --help, el runbook y el spec— con producción sirviendo código nuevo bajo un
  # tag nuevo. Un cron o un operador que mira "$?" leería exactamente lo
  # contrario de lo que pasó.
  #
  # Código propio y no el 4: los dos son "el objetivo está bien, falta algo",
  # pero lo que falta es distinto y se arregla distinto — el 4 se resuelve con
  # un `git push`, éste con `docker compose up` en la máquina. Un solo código
  # para los dos obliga a leer el log para saber cuál de las dos cosas hacer.
  if [[ "$fallo_limpieza" == true && "$codigo" -eq 0 ]]; then
    codigo=6
  fi
  exit "$codigo"
}
trap limpiar EXIT
# El de INT es el que arregla un agujero medido, no una precaución: sin él, un
# SIGINT dirigido al PID de este script no lo frena. Bash abandona la espera del
# hijo en curso, EJECUTA EL COMANDO SIGUIENTE y sigue de largo hasta el final,
# saliendo 0. Reproducido sobre este mismo archivo (con `set -euo pipefail`, que
# no cambia nada): interrumpirlo así durante el paso 11 o el 12 se saltea el
# backup pre-migración o el `migrate deploy`, promueve igual, e imprime "deploy
# ok" — el gate mintiendo justo en los dos pasos que no tienen vuelta atrás.
#
# El hueco es la señal al PID SOLO: un `pkill -INT -f deploy.sh`, un `kill` a
# mano, un supervisor. Un Ctrl-C de verdad va a todo el grupo de procesos, así
# que el hijo muere también y el script se cae con él — ése ya andaba bien.
#
# El de TERM es simetría: medido, un SIGTERM sin trap ya frena el script y ya
# sale 143 en este bash. Se pone igual para que las dos señales tengan una sola
# regla explícita en vez de depender de una diferencia de comportamiento que
# nadie eligió, y para no divergir de scripts/backup.sh, que lleva los mismos
# dos traps. Los códigos son 128 + número de señal, lo mismo que reporta bash
# para un Ctrl-C real, así que un `$?` de 130 sigue significando lo de siempre.
#
# Convertir la señal en un `exit` prolijo, además, hace correr el trap de EXIT,
# o sea la limpieza: sin eso una interrupción deja arandano-dev abajo y la
# shadow database o arandano-stage arriba comiendo memoria.
trap 'exit 130' INT
trap 'exit 143' TERM

SHA=$(git rev-parse --short HEAD)
log "deploy $SHA -> $OBJETIVO (versión: $TIPO_VERSION)"

# ---------------------------------------------------------------------------
# Preflight: nada tocado todavía. Cualquier falla acá aborta y no deja rastro.
# ---------------------------------------------------------------------------

# Paso 1. La imagen se tagea con el SHA, así que buildear con cambios sin
# commitear produce una imagen cuya etiqueta apunta a un código que NO contiene
# — y esa etiqueta es lo que alguien lee para saber qué está corriendo.
# `git status --porcelain` y no `git diff` + `git diff --cached`: esos dos NO
# ven archivos sin trackear. Una migración nueva creada con
# `prisma migrate dev --create-only` (o escrita a mano) y nunca 'git add'eada
# es invisible para ellos, y por lo tanto también para el paso 2 de acá abajo
# (que hace `git diff` contra el último tag) — el SQL destructivo que traiga
# no lo lee ningún paso del gate, y sin embargo SÍ entra al contexto del build
# (prisma/ no está en .dockerignore) y termina copiado dentro de
# arandano-migrate:$SHA, listo para que `migrate deploy` lo aplique en
# producción bajo una etiqueta cuyo commit ni siquiera lo contiene.
# `--porcelain` sí ve no trackeados (con el mismo respeto de .gitignore que ya
# tenía `git status --short`), así que un archivo sin agregar frena acá igual
# que uno modificado.
log "paso 1/18: working tree limpio"
estado=$(git status --porcelain)
if [[ -n "$estado" ]]; then
  error "el working tree tiene cambios sin commitear (incluye no trackeados)"
  printf '%s\n' "$estado" >&2
  exit 1
fi

# Dentro del paso 1 y no como paso nuevo, para no renumerar los dieciocho (mismo
# criterio que el Caddyfile en el paso 3). Es la misma pregunta: ¿lo que se
# buildea es lo que el repo dice? El rollback automático no pasa por acá: corre
# después de la promoción, en rollback.sh.
# 9>&-: `git fetch` puede dejar un `git maintenance` en segundo plano, que se
# quedaría con el lock del deploy.
exigir_commit_en_main "$OBJETIVO" "$FUERA_DE_MAIN" "$SHA" 9>&- || exit 1

# Paso 2. El mismo chequeo que el hook de pre-commit, repetido acá porque
# --no-verify existe.
#
# --diff-filter=d (exclusión) y no ACM (inclusión): el hook de pre-commit tenía
# exactamente ACM y a un `git mv` puro de una migración (status R, sin cambio
# de contenido) le bastaba no estar en la lista para colarse sin pasar por el
# analizador. `d` es la única exclusión que hace falta: una migración BORRADA
# no tiene SQL que evaluar. Todo lo demás — agregado, modificado, renombrado
# puro o con cambios, tipo de archivo cambiado — trae contenido nuevo bajo esa
# ruta y tiene que pasar por acá.
log "paso 2/18: migraciones nuevas sin SQL destructivo"
ultimo_tag=$(git tag --list 'v1.*' --sort=-v:refname | head -1)
if [[ -n "$ultimo_tag" ]]; then
  migraciones_nuevas=$(git diff --name-only --diff-filter=d "$ultimo_tag..HEAD" \
                       -- 'prisma/migrations/**/migration.sql' || true)
else
  # Sin tags previos, todas las migraciones del repo son "nuevas".
  migraciones_nuevas=$(find prisma/migrations -name migration.sql | sort)
fi
if [[ -n "$migraciones_nuevas" ]]; then
  while IFS= read -r archivo; do
    # "motivo" y no "patrón": migracion_destructiva no siempre devuelve un
    # regex de la lista de patrones. El emparejamiento de constraints y el caso
    # de SQL no analizable devuelven una frase en prosa (ver el comentario de
    # la función en deploy-comun.sh), y "patrón: SQL no analizable: ..."
    # leería raro.
    if patron=$(migracion_destructiva "$(cat "$archivo")"); then
      error "migración destructiva en $archivo (motivo: $patron)"
      error "el rollback revierte la imagen, no la base: expand/contract es obligatorio"
      exit 1
    fi
  done <<< "$migraciones_nuevas"
  log "  $(wc -l <<< "$migraciones_nuevas") migración(es) nueva(s), todas aditivas"
else
  log "  sin migraciones nuevas"
fi

# Paso 3. Que schema.prisma no tenga cambios que ninguna migración capture.
# Alguien edita el modelo, se olvida de generar la migración y commitea; el
# deploy aplica cero migraciones y la app arranca contra un schema que no
# existe. Necesita una shadow database, que sale del mismo patrón efímero que
# usan verify-backup.sh y arandano-stage.
#
# Corre con `npx prisma` LOCAL — el mismo binario que ya usan los pasos 4 y 5
# — y no dentro de una imagen arandano-migrate:$SHA: esa imagen recién existe
# después del paso de build de la próxima tarea, así que en un deploy real
# todavía no está construida para el SHA nuevo en este punto del script.
# Corriendo local, el paso se queda exactamente donde la tabla de pasos del
# spec lo puso — adentro del preflight, antes de gastar nada — y no hace
# falta moverlo ni construir nada para probarlo.
log "paso 3/18: schema.prisma, migraciones, diagrama, Caddyfile y compose sincronizados"

# El Caddyfile va ACÁ, en el mismo paso y no en uno nuevo, por el mismo motivo
# que el diagrama unas líneas más abajo: es la misma pregunta —¿lo que va a
# correr coincide con lo que el repo dice?— y un paso 19 obligaría a renumerar
# los dieciocho, incluidas las referencias cruzadas por número que tienen este
# script, el runbook, CLAUDE.md y los specs. Va primero dentro del paso porque
# no cuesta nada: falla antes de levantar la shadow database.
#
# POR QUÉ EXISTE: hasta el cutover, URL_SALUD entraba por el bloque `:80`, así
# que un `:80` roto rompía el deploy — la configuración del proxy tenía
# cobertura ACCIDENTAL del gate. Al rutear el gate por `localhost:443` (que era
# lo correcto: es el único site block con certificado) esa cobertura
# desapareció, y el Caddyfile quedó siendo la ÚNICA parte de la configuración
# de producción que se copia a mano y que el gate ya no puede ver. El escenario
# concreto: alguien vuelve el `:80` a `reverse_proxy app:3000` en
# /srv/arandano/prod/Caddyfile y todos los deploys siguientes reportan 18/18 en
# verde, taguean y promueven, mientras producción sirve la app en texto plano
# por el puerto 80 — con las cookies de sesión adentro en cuanto haya login. El
# único detector era `verify-infra.sh network`, que nada ejecuta solo.
#
# Sólo para `prod`: el stack de ensayo no tiene Caddy ni Caddyfile
# (compose.ensayo.yml define sólo postgres y app), así que ahí este archivo no
# existe y exigirlo rompería el ensayo del gate sin detectar nada.
if [[ "$OBJETIVO" == prod ]]; then
  if ! diff -q docker/Caddyfile "$DIR/Caddyfile" >/dev/null 2>&1; then
    error "el Caddyfile de $DIR difiere del repo (o no se puede leer)"
    diff -u docker/Caddyfile "$DIR/Caddyfile" >&2 || true
    error "el gate ya no entra por el bloque :80, así que esta comparación es lo único que lo ve"
    # El archivo entra al contenedor por bind mount (compose.prod.yml), así que
    # copiarlo alcanza para que Caddy lo VEA — pero no para que lo APLIQUE: eso
    # lo hace el reload, y olvidarlo es justo la mitad del escenario que este
    # chequeo cubre.
    error "para dejarlos iguales: cp docker/Caddyfile $DIR/Caddyfile && ( cd $DIR && docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile )"
    exit 1
  fi
  log "  el Caddyfile de $DIR coincide con el repo"
fi

# El compose del objetivo, por la MISMA razón y con el mismo mecanismo — y para
# los dos objetivos, no sólo prod: el compose sí existe en ensayo (el Caddyfile
# no), y si el de ensayo drifta, `--objetivo=ensayo` ensaya contra una
# configuración que no es la que prod va a correr, que es justo lo que ese modo
# existe para descartar.
#
# POR QUÉ EXISTE: el Caddyfile no era el único archivo de configuración que se
# copia a mano a /srv/arandano/<objetivo>/. El compose es el otro, y lo único que
# lo miraba era `verify-infra.sh env`, que nada ejecuta solo — el mismo agujero,
# con la misma forma, que este script ya había tapado para el Caddyfile. El 2026-09-01 se encontró que prod corría 112 líneas contra las 140
# del repo: el `BOT_HABILITADO_EN: wafflespro` del ciclo del bot nunca se había
# copiado, y como esa variable falla ABIERTO (ver lib/bot/habilitado.ts) el bot
# quedó habilitado en TODOS los locales en vez de en uno — con el deploy
# reportando 18/18 en verde. El `WHATSAPP_CONTACTO` de un ciclo anterior tampoco
# había llegado, así que la deriva llevaba semanas.
#
# A diferencia del Caddyfile, acá copiar SÍ alcanza: el compose no se recarga,
# lo lee el `docker compose up` del paso 15. Por eso el mensaje de arreglo es un
# `cp` pelado, sin reload.
COMPOSE_REPO="$(compose_del_repo "$OBJETIVO")"
if ! diff -q "$COMPOSE_REPO" "$DIR/docker-compose.yml" >/dev/null 2>&1; then
  error "el docker-compose.yml de $DIR difiere del repo (o no se puede leer)"
  diff -u "$COMPOSE_REPO" "$DIR/docker-compose.yml" >&2 || true
  error "el bloque environment: versionado es config de producción, y ésta es la única comparación que lo ve"
  error "para dejarlos iguales: cp $COMPOSE_REPO $DIR/docker-compose.yml"
  exit 1
fi
log "  el docker-compose.yml de $DIR coincide con el repo"

docker rm -f "$SOMBRA" >/dev/null 2>&1 || true
# -p 127.0.0.1::5432 y no un puerto fijo: Docker elige uno libre y sólo en
# loopback, así que dos corridas que se pisaran (el lock ya lo impide, pero un
# contenedor viejo de una corrida anterior sin tirar, no) no compiten por el
# mismo puerto, y nada fuera de esta máquina puede hablarle a esta base.
docker run -d --name "$SOMBRA" \
  --memory=512m --cpus=0.5 \
  --tmpfs /var/lib/postgresql/data:size=320m,mode=1777 \
  -e POSTGRES_USER=sombra -e POSTGRES_PASSWORD=sombra -e POSTGRES_DB=sombra \
  -e PGDATA=/var/lib/postgresql/data/pgdata \
  -p 127.0.0.1::5432 \
  postgres:17-alpine >/dev/null
SOMBRA_ACTIVA=true

# NO alcanza el primer pg_isready: el entrypoint levanta un servidor TEMPORAL
# para los scripts de init, lo apaga, y recién ahí arranca el DEFINITIVO. La
# señal inequívoca es la SEGUNDA aparición de esta línea.
for _ in $(seq 60); do
  listo=$(docker logs "$SOMBRA" 2>&1 | grep -c 'database system is ready to accept connections' || true)
  [[ "$listo" -ge 2 ]] && break
  sleep 1
done
if [[ "${listo:-0}" -lt 2 ]]; then
  docker rm -f "$SOMBRA" >/dev/null 2>&1
  SOMBRA_ACTIVA=false
  error "la shadow database no levantó en 60s"
  exit 1
fi

puerto_sombra=$(docker port "$SOMBRA" 5432/tcp | sed -nE 's/.*:([0-9]+)$/\1/p')
if [[ -z "$puerto_sombra" ]]; then
  docker rm -f "$SOMBRA" >/dev/null 2>&1
  SOMBRA_ACTIVA=false
  error "no se pudo leer el puerto publicado de la shadow database"
  exit 1
fi

# --to-schema (no --to-schema-datamodel) y SHADOW_DATABASE_URL por variable
# de entorno (no --shadow-database-url): en Prisma 7 el CLI de `migrate diff`
# cambió esas dos cosas. --to-schema-datamodel ya no existe (es --to-schema) y
# --shadow-database-url tampoco: el comando exige la shadow database en
# datasource.shadowDatabaseUrl de prisma.config.ts, no por flag — de ahí que
# prisma.config.ts lea SHADOW_DATABASE_URL. Verificado a mano contra el CLI
# real: con los nombres del brief original, `migrate diff` sale con
# "unknown or unexpected option" y "You must set datasource.shadowDatabaseUrl".
#
# `9>&-`: ver el comentario junto al `exec 9>` de más arriba — este es de los
# comandos largos que no debe heredar el fd del lock. La salida SÍ se
# captura (a diferencia de antes, que la tiraba a /dev/null): si el comando
# falla por algo que no sea "hay diferencias" (exit 2), es el único rastro
# de qué pasó y antes se perdía.
diff_salida=""
diff_rc=0
diff_salida=$(MIGRATE_DATABASE_URL="postgres://sombra:sombra@127.0.0.1:${puerto_sombra}/sombra" \
  SHADOW_DATABASE_URL="postgres://sombra:sombra@127.0.0.1:${puerto_sombra}/sombra" \
  npx prisma migrate diff \
    --from-migrations prisma/migrations \
    --to-schema prisma/schema.prisma \
    --exit-code 2>&1 9>&-) || diff_rc=$?
docker rm -f "$SOMBRA" >/dev/null 2>&1
SOMBRA_ACTIVA=false

# migrate diff --exit-code: 0 = sin diferencias, 2 = hay diferencias,
# 1 = el comando falló.
if [[ "$diff_rc" -eq 2 ]]; then
  error "schema.prisma tiene cambios que ninguna migración captura"
  error "correr: npx prisma migrate dev --name <descripcion>"
  exit 1
elif [[ "$diff_rc" -ne 0 ]]; then
  error "no se pudo comparar el schema contra las migraciones (exit $diff_rc)"
  printf '%s\n' "$diff_salida" >&2
  exit 1
fi
log "  sin diferencias"

# El diagrama de la base, en el mismo paso: es la misma pregunta que las
# migraciones —¿el repo es coherente consigo mismo?— y un paso 17 obligaría a
# renumerar los dieciséis por una verificación de documentación.
#
# El hook de pre-commit ya chequea esto, pero --no-verify existe, igual que con
# las migraciones destructivas.
# 9>&- como los demás hijos largos: este llama a `npx prisma`, que es
# exactamente el tipo de proceso que puede dejar un worker huérfano sosteniendo
# el lock del deploy. Ver el comentario junto al `exec 9>` de más arriba.
if ! scripts/generar-erd.sh --schema=prisma/schema.prisma --salida=docs/schema.md --verificar 9>&-; then
  error "docs/schema.md está desactualizado respecto de prisma/schema.prisma"
  exit 1
fi
log "  el diagrama coincide con el schema"

# Pasos 4 y 5.
# 9>&- en los tres: ver el comentario junto al `exec 9>` de más arriba. Son
# justo los candidatos más probables a dejar un worker huérfano (vitest,
# tsc --watch-like workers, eslint) que sobreviva a este script.
log "paso 4/18: npm test"
npm test 9>&-

log "paso 5/18: typecheck y lint"
npx tsc --noEmit 9>&-
npm run lint 9>&-

log "preflight ok"

# ---------------------------------------------------------------------------
# Build
# ---------------------------------------------------------------------------

# Paso 6. ANTES del build, no antes de stage. La aritmética no cierra de otra
# forma: prod 3200 + dev 2304 + build 2048 + ~1,1 GB de sistema ≈ 8,5 GB sobre
# una caja de 7,6 GB. Con dev abajo desde acá el pico queda en ~7,5 GB. De paso
# queda cubierta la regla de que dev y stage no corren juntos.
log "paso 6/18: frenando arandano-dev"
# DEV_FRENADA se marca ANTES del `down`, no después: si una señal interrumpe
# el script durante este `down` mismo, el trap tiene que saber que hay que
# intentar volver a levantar dev — marcarla después dejaría la corrida
# interrumpida con dev abajo y el flag todavía en false, y el trap no haría
# ni diría nada. El `up -d` del trap es idempotente, así que marcarla de más
# temprano no tiene costo.
DEV_FRENADA=true
docker compose -f docker/compose.dev.yml down

# Paso 7. --target explícito en las dos: `docker build` sin --target buildea la
# ÚLTIMA etapa del archivo, y el día que alguien agregue una al final,
# arandano-app pasaría a contener otra cosa sin que nada avise. Las banderas de
# recursos son las que efectivamente limitan en este host; nice, --cpuset-cpus
# y --memory son inertes acá y no avisan que lo son (ver Dockerfile y
# CLAUDE.md).
log "paso 7/18: buildeando arandano-app:$SHA y arandano-migrate:$SHA"

# Las credenciales para subir los source maps del navegador a PostHog, de
# $DIR/.env.build y NO de $DIR/.env: ese archivo entra completo al contenedor de
# la app (`env_file: .env`), y la app no tiene por qué ver una API key que sólo
# usa el build. Es opcional: sin él se avisa y los errores del navegador salen
# minificados. El ensayo no lo tiene, así que no sube nada.
SECRETOS_BUILD=()
if [[ -f "$DIR/.env.build" ]]; then
  HOG_PERSONAL_API_KEY=$(grep -oP '^HOG_PERSONAL_API_KEY=\K\S*' "$DIR/.env.build" | tail -n1 || true)
  HOG_PROJECT_ID=$(grep -oP '^HOG_PROJECT_ID=\K\S*' "$DIR/.env.build" | tail -n1 || true)
  if [[ -n "$HOG_PERSONAL_API_KEY" && -n "$HOG_PROJECT_ID" ]]; then
    export HOG_PERSONAL_API_KEY HOG_PROJECT_ID
    SECRETOS_BUILD=(--secret id=hog_api_key,env=HOG_PERSONAL_API_KEY --secret id=hog_project_id,env=HOG_PROJECT_ID)
  fi
fi
[[ ${#SECRETOS_BUILD[@]} -gt 0 ]] || log "  AVISO: sin $DIR/.env.build no se suben los source maps del navegador"

docker build --cgroup-parent=arandanobuild.slice \
  --resource memory=2g --resource cpu-quota=100000 \
  "${SECRETOS_BUILD[@]}" \
  --target runtime --build-arg GIT_SHA="$SHA" -t "arandano-app:$SHA" .
docker build --cgroup-parent=arandanobuild.slice \
  --resource memory=2g --resource cpu-quota=100000 \
  --target migrate --build-arg GIT_SHA="$SHA" -t "arandano-migrate:$SHA" .
unset HOG_PERSONAL_API_KEY HOG_PROJECT_ID

# ---------------------------------------------------------------------------
# Ensayo en stage: la migración se prueba sobre una base VIRGEN antes de tocar
# la de clientes. Si va a explotar, que explote acá.
# ---------------------------------------------------------------------------

log "paso 8/18: levantando arandano-stage y ensayando la migración"

# IMAGE_TAG se pasa INLINE a cada comando de stage y nunca con `export`:
# Docker Compose le da precedencia a una variable de entorno del shell por
# sobre el .env del stack, y una tarea posterior promueve a producción
# escribiendo IMAGE_TAG en /srv/arandano/prod/.env y corriendo compose ahí —
# un IMAGE_TAG exportado acá seguiría vivo en ese momento y le ganaría al
# .env recién escrito, promoviendo la imagen equivocada. Es el mismo defecto
# que ya apareció en rollback.sh (corregido ahí con `env -u IMAGE_TAG`, que
# sigue siendo belt-and-braces ahí aunque acá nunca se exporte — ver su
# comentario). Acá se evita de raíz no exportando nunca la variable.
#
# `down -v` PRIMERO, tolerante a que no haya nada que bajar (mismo patrón que
# el paso 3 con `docker rm -f "$SOMBRA" || true`): sin esto, un stage que
# quedó arriba de una corrida anterior — por la limpieza fallida que arregla
# el comentario del trap más arriba, un SIGKILL, un OOM o un reboot a mitad
# de una corrida — se REUSA en vez de recrearse. Encontrado por revisión y
# reproducido: contra un stage con la migración YA aplicada, este paso
# imprimía "No pending migrations to apply." y el gate salía verde sin haber
# ensayado nada — exactamente lo que este bloque de comentarios de arriba
# dice que stage existe para evitar.
IMAGE_TAG="$SHA" docker compose -f docker/compose.stage.yml down -v >/dev/null 2>&1 || true
IMAGE_TAG="$SHA" docker compose -f docker/compose.stage.yml up -d --wait postgres

# `--wait` de la línea de arriba confía en el healthcheck (`pg_isready`), que
# puede responder OK contra el servidor TEMPORAL que Postgres levanta para
# sus scripts de init, antes de apagarlo y arrancar recién ahí el DEFINITIVO
# — el mismo arranque en dos fases que el paso 3 ya sortea con la shadow
# database. En la ventana entre uno y otro, una conexión nueva se cae con
# "Connection refused" o "the database system is starting up" aunque compose
# ya haya marcado el contenedor healthy. Confirmado en la práctica contra
# arandano-stage real (ver task-8-report.md).
#
# `postgres_definitivo_listo` (deploy-comun.sh, con test unitario) cuenta la
# señal real en los logs en vez de reintentar a ciegas: un reintento a ciegas
# alrededor de setup-db-roles.sh imprime un `psql: error: Connection refused`
# en rojo en el camino FELIZ de todo deploy normal — entrena a mirar de
# reojo el único output que no puede mirarse de reojo — y además convierte
# una falla de CONFIGURACIÓN real (una contraseña mal escrita, por ejemplo)
# en un veredicto de timing: reintentarla 10 veces contra un rechazo de
# autenticación de verdad reporta "no prendió tras 10 intentos" en vez de la
# `FATAL: password authentication failed` que sí explica el problema.
# Determinístico y acotado: si esto no aparece en 30s, algo más grave está
# pasando y seguir esperando no lo arregla.
limite_postgres_stage=$(( $(date +%s) + 30 ))
until postgres_definitivo_listo "$(docker logs arandano-stage-postgres-1 2>&1)"; do
  if [[ "$(date +%s)" -ge "$limite_postgres_stage" ]]; then
    error "el Postgres de arandano-stage no terminó su arranque en dos fases en 30s"
    exit 1
  fi
  sleep 1
done

# Los roles de stage no existen: la base nace vacía en cada corrida (recién
# forzado un par de líneas más arriba). Las contraseñas están en claro en
# compose.stage.yml y eso es aceptable sólo acá, porque la base es efímera y
# nunca ve datos de clientes.
#
# COPLADO A compose.stage.yml: usuario, contraseñas y nombre de base de acá
# abajo (y los MIGRATE_DATABASE_URL un poco más abajo, hay dos desde la
# Task 5: el del migrate deploy de stage y el del alta del canario, más una
# segunda corrida de setup-db-roles.sh que suma la Task 5c) tienen que
# coincidir EXACTO con las variables
# `POSTGRES_USER`/`POSTGRES_PASSWORD`/`POSTGRES_DB`
# del servicio `postgres` de ese archivo. Si uno de los dos lados cambia sin
# el otro, esto no falla con un error claro — o bien setup-db-roles.sh no se
# conecta (con el fix de arriba, eso ya no se confunde con el arranque en dos
# fases porque ese wait ya pasó), o peor, se conecta contra un usuario que ya
# no es el que compose.stage.yml espera, y stage queda en un estado que no
# coincide con lo que la app de al lado tiene configurado.
scripts/setup-db-roles.sh \
  --network=arandano-stage_default \
  --url="postgres://arandano_stage:efimero-no-persiste@postgres:5432/arandano_stage" \
  --owner-password=efimero-owner \
  --app-password=efimero-app \
  --con-createdb

docker run --rm --network arandano-stage_default \
  -e MIGRATE_DATABASE_URL="postgres://arandano_owner:efimero-owner@postgres:5432/arandano_stage" \
  "arandano-migrate:$SHA" migrate deploy

# Segunda corrida, DESPUÉS de migrar: mismo motivo que la segunda corrida de
# test/global-setup.ts y el paso 13 de más abajo contra el objetivo real.
# resolver_tenant (y cualquier función que sume una migración futura) recién
# existe a partir de acá, y el grant por nombre de setup-db-roles.sh sólo se
# aplica si to_regprocedure encuentra la función — con el mecanismo viejo (Task
# 5b, default privilege amplio) daba igual en qué momento corriera esto,
# porque el default alcanzaba a cualquier función futura; con el grant por
# nombre de la Task 5c NO: sin esta segunda corrida, stage terminaría cada
# ensayo con resolver_tenant sin EXECUTE para arandano_app mientras el
# objetivo real sí lo tiene (el paso 13 sí corre después de migrar) —
# exactamente el punto ciego invertido que esta task vino a cerrar, y rompe
# "lo que se probó es exactamente lo que se sirve". Desde la Task 6, el check
# `tenant` del healthcheck SÍ llama a resolver_tenant en cada corrida de este
# paso — smoke.sh (paso 9, caso_check_tenant) lo ejercita contra stage — así
# que sin esta segunda corrida, stage fallaría en cada deploy sin que hubiera
# nada malo en el código promovido.
scripts/setup-db-roles.sh \
  --network=arandano-stage_default \
  --url="postgres://arandano_stage:efimero-no-persiste@postgres:5432/arandano_stage" \
  --owner-password=efimero-owner \
  --app-password=efimero-app \
  --con-createdb

# El canario de stage, creado con el MISMO script versionado que crea tenants
# en producción — no con un INSERT a mano. Eso tiene dos efectos: el check de
# tenant del healthcheck tiene a quién apuntar, y el alta queda ejercitada en
# cada deploy contra una base virgen, antes de que nada toque producción.
#
# EL ORDEN IMPORTA: va después de `migrate deploy` (las tablas tienen que
# existir) y ANTES de `up -d --wait app` (el `--wait` espera al healthcheck, y
# el check de tenant falla si el canario no está). Moverlo después del `up`
# hace que todo deploy sano se cuelgue esperando un healthcheck que nunca va a
# dar verde, con un mensaje que habla del canario y no del orden.
#
# --entrypoint npx porque el ENTRYPOINT de la imagen es `npx prisma`, y
# `tsx` —no `node` pelado— por el mismo motivo que `package.json` invoca los
# dos comandos operativos así desde Task 11: `node` no resuelve el alias `@/`
# ni los imports sin extensión del cliente de Prisma generado.
# `crear-tenant.mts` no los usa hoy (evita Prisma a propósito, ver su
# comentario de cabecera), pero el CALL SITE tiene que arrancar igual que
# `npm run tenant:crear` para que un `@/` agregado mañana no encuentre su
# primera falla acá — en el paso 8, DESPUÉS del backup, `migrate deploy` y
# `setup-db-roles.sh` contra el objetivo — en vez de en `npm test`. Esto
# necesita `tsconfig.json` copiado en la etapa `migrate` del Dockerfile
# (`tsx` lo lee para resolver el alias); sin ese `COPY`, unificar el runner
# acá sería medio arreglo — verificado buildeando la etapa y corriendo el
# comando adentro, ver el reporte de Task 11.
#
# NOMBRE_CANARIO_STAGE en una variable, y no un literal repetido: el paso 9
# (smoke tests) le pasa a `caso_tenant_resuelve` el nombre que tiene que
# aparecer en el cuerpo de la página del canario, y ese nombre tiene que ser
# EXACTAMENTE el que este alta acaba de escribir. Dos literales idénticos en
# el mismo archivo son dos literales que un día se editan uno sin el otro; la
# variable hace que eso sea imposible.
#
# --exento, en las DOS altas del canario (ésta y la del paso 14): sin él el
# alta nace en trial con acceso_hasta, y un canario con cobro tiene dos
# consecuencias que no se quieren. En stage, que corre sin credenciales de
# Mercado Pago, el check `cobro` del healthcheck lo ve como un local que paga
# sin forma de pagar y el `up --wait` nunca da verde. En el objetivo, a los
# DIAS_DE_TRIAL días el canario —dato load-bearing del healthcheck— quedaría
# vencido. Y el smoke del paso 9 abre /suscripcion esperando "Este local no
# tiene cobro". En prod el canario ya existe (la migración dejó a todos los
# locales que había exentos) y el paso 14 lo tolera: el flag importa la
# primera vez contra un objetivo nuevo, y siempre contra stage.
NOMBRE_CANARIO_STAGE="Canario de stage"
docker run --rm --network arandano-stage_default \
  -e MIGRATE_DATABASE_URL="postgres://arandano_owner:efimero-owner@postgres:5432/arandano_stage" \
  -e DOMINIO_BASE="stage.arandano.app" \
  --entrypoint npx "arandano-migrate:$SHA" \
  tsx scripts/crear-tenant.mts \
  --subdominio=canario \
  --nombre="$NOMBRE_CANARIO_STAGE" \
  --modulos=ORDENES_DE_TRABAJO \
  --duenio="$MAIL_CANARIO" \
  --duenio-nombre="Canario" \
  --exento

# La contraseña del canario de stage. Sin esto, el smoke autenticado del paso 9
# no tiene con qué entrar: `crear-tenant.mts` crea al dueño pero no le define
# credencial —no puede, corre con `pg` pelado y el hash lo produce Better Auth,
# que es la regla que mantiene el algoritmo decidido en un solo lugar.
#
# DATABASE_URL y no MIGRATE_DATABASE_URL, a propósito: definir-clave.mts corre
# como `arandano_app`, así que todo pasa por la API de Better Auth y por lo
# tanto por RLS. Es exactamente el camino que va a recorrer el login del paso 9.
# El EXECUTE sobre resolver_tenant, que este script necesita, lo dejó puesto la
# segunda corrida de setup-db-roles.sh de unas líneas más arriba.
#
# EL ORDEN IMPORTA, igual que con el alta: va DESPUÉS de crear el canario
# (obvio) y ANTES de `up -d --wait app`. Es el último momento en que la base se
# toca antes de que el healthcheck del compose empiece a mirarla.
#
# El literal de la clave está DUPLICADO en scripts/smoke.sh, igual que
# efimero-salud y efimero-app, y es aceptable por lo mismo Y SÓLO POR LO MISMO:
# esta base es efímera, nace vacía en cada corrida y nunca ve datos de clientes,
# y el stack sólo escucha en la IP de Tailscale. Si alguna de esas dos
# condiciones deja de valer, esto deja de ser aceptable.
#
# BETTER_AUTH_SECRET va aunque el hash de la contraseña no lo use (Better Auth
# hashea con scrypt): `definir-clave.mts` construye una instancia por tenant vía
# authParaTenant, y el paso 1 de este mismo script afirma que sin esa variable
# Better Auth tira error al construir cualquier instancia. Que hoy no explote
# depende de un detalle interno de la librería que no está escrito en ningún
# lado; el mismo valor que usa docker/compose.stage.yml cuesta una línea y saca
# la dependencia de ese detalle.
docker run --rm --network arandano-stage_default \
  -e DATABASE_URL="postgres://arandano_app:efimero-app@postgres:5432/arandano_stage" \
  -e DOMINIO_BASE="stage.arandano.app" \
  -e BETTER_AUTH_SECRET="efimero-secreto-no-persiste" \
  --entrypoint npx "arandano-migrate:$SHA" \
  tsx scripts/definir-clave.mts \
  --subdominio=canario \
  --email="$MAIL_CANARIO" \
  --clave=efimero-clave-canario

# --wait espera al healthcheck del compose, no a que el contenedor arranque:
# sin eso el smoke test correría contra un Next todavía levantando, y las
# fallas intermitentes del gate se leen como bugs del código.
IMAGE_TAG="$SHA" docker compose -f docker/compose.stage.yml up -d --wait app

# El host:puerto se LEE de compose en vez de repetirlo a mano (mismo patrón
# que ya usa el paso 3 con `docker port "$SOMBRA" 5432/tcp`): si alguien
# cambia el mapeo de puertos de compose.stage.yml, este comando lo sigue
# solo. Escribirlo literal acá es exactamente cómo esto termina probando un
# stack que ya no es el que compose.stage.yml describe.
url_stage=$(docker port arandano-stage-app-1 3000/tcp | head -1)
if [[ -z "$url_stage" ]]; then
  error "no se pudo leer el puerto publicado de arandano-stage-app-1"
  exit 1
fi

log "paso 9/18: smoke tests contra stage"
# Por entorno y no por argumento: un argumento queda visible en `ps` para
# cualquier proceso del host. El valor está DUPLICADO en
# docker/compose.stage.yml, igual que efimero-app y efimero-owner — es un
# stack efímero que nunca ve datos de clientes.
ARANDANO_SALUD_TOKEN=efimero-salud \
  scripts/smoke.sh "http://${url_stage}" "$SHA" "stage.arandano.app" "canario" \
    "$NOMBRE_CANARIO_STAGE" "$MAIL_CANARIO"

IMAGE_TAG="$SHA" docker compose -f docker/compose.stage.yml down -v
log "ensayo en stage ok"

# ---------------------------------------------------------------------------
# Producción. De acá en adelante el objetivo se toca de verdad.
# ---------------------------------------------------------------------------

# Cada variable que hace falta de $DIR/.env para este tramo (acá
# MIGRATE_DATABASE_URL; el paso 13 suma DATABASE_URL, POSTGRES_USER,
# POSTGRES_PASSWORD y POSTGRES_DB) se lee con grep — NO con
# `set -a; . "$DIR/.env"; set +a` como decía el brief original. Ese sourceo
# hubiera EXPORTADO también IMAGE_TAG al entorno de este proceso, y esa
# exportación sigue viva cuando el paso 15 reescribe el archivo con `sed` más
# abajo: Compose le da precedencia a una variable de entorno del shell por
# sobre el .env de un stack, así que `docker compose up` de ese paso
# promovería el SHA viejo ya exportado en vez del que el sed acaba de escribir
# — la misma trampa que Task 8 evitó a propósito en el paso de stage y que
# rollback.sh neutraliza con `env -u IMAGE_TAG`. Leer sólo lo que hace falta,
# con grep, la evita de raíz en vez de defenderse después.
log "paso 10/18: migraciones del repo == migraciones del objetivo"

# `tail -n1` y no `-m1`: Compose y `set -a; .` toman la ÚLTIMA aparición de una
# clave duplicada, no la primera. El caso real es alguien arreglando una URL a
# mano agregando la línea corregida abajo de la vieja en vez de reemplazarla
# — con `-m1` este script migraría una base DISTINTA de la que la app
# termina usando, en silencio. El recorte de comillas de las dos líneas de
# abajo replica la otra normalización que hacen esos dos: un valor
# `KEY="valor"` o `KEY='valor'` llega SIN las comillas a la app y a Compose;
# `\S*` de grep no las saca solo.
MIGRATE_DATABASE_URL=$(grep -oP '^MIGRATE_DATABASE_URL=\K\S*' "$DIR/.env" | tail -n1 || true)
MIGRATE_DATABASE_URL="${MIGRATE_DATABASE_URL%\"}"; MIGRATE_DATABASE_URL="${MIGRATE_DATABASE_URL#\"}"
MIGRATE_DATABASE_URL="${MIGRATE_DATABASE_URL%\'}"; MIGRATE_DATABASE_URL="${MIGRATE_DATABASE_URL#\'}"
if [[ -z "$MIGRATE_DATABASE_URL" ]]; then
  error "$DIR/.env no define MIGRATE_DATABASE_URL (o está vacío); no se puede migrar contra $OBJETIVO"
  exit 1
fi
RED_OBJETIVO="arandano-${OBJETIVO}_default"

# `migrate status` sale 1 tanto para "hay migraciones pendientes" —el estado
# ESPERADO en cualquier deploy que traiga una migración nueva, y exactamente
# lo que los pasos 11-12 existen para resolver— como para "una migración
# quedó a medio aplicar", que NO hay que seguir. `set -e` no puede distinguir
# un exit code del otro, así que la salida y el código se capturan a mano en
# vez de dejar que el bare command decida.
#
# La CLASIFICACIÓN del texto vive en `veredicto_migrate_status`
# (deploy-comun.sh), no acá: es la única decisión de todo este gate que había
# quedado inline y sin test — anclada a texto en inglés que Prisma puede
# reformular en cualquier upgrade sin avisar, y ejercitarla de verdad exige
# Docker más una base viva, así que nadie iba a re-correr a mano la matriz de
# estados en el próximo upgrade. deploy.sh sigue siendo el único que habla
# con Docker; la función pura es la única que decide qué significa lo que
# Docker devolvió.
estado_migrate=""
rc_migrate=0
estado_migrate=$(docker run --rm --network "$RED_OBJETIVO" \
  -e MIGRATE_DATABASE_URL="$MIGRATE_DATABASE_URL" \
  "arandano-migrate:$SHA" migrate status 2>&1) || rc_migrate=$?
printf '%s\n' "$estado_migrate"

case "$(veredicto_migrate_status "$estado_migrate" "$rc_migrate")" in
  al_dia)
    log "  $OBJETIVO no tiene migraciones pendientes"
    ;;
  pendiente)
    log "  hay migraciones pendientes en $OBJETIVO; se aplican en el paso 12"
    ;;
  *)
    error "migrate status contra $OBJETIVO no dio un estado reconocido como seguro (rc=$rc_migrate, ver arriba)"
    exit 1
    ;;
esac

# `migrate status` sólo mira una dirección: ¿le falta al objetivo algo que el
# repo ya tiene? Nunca la otra: ¿tiene el objetivo algo aplicado que el repo
# YA NO tiene? Verificado contra una base real (ver el reporte de esta
# tarea): insertar una fila en _prisma_migrations para un nombre ausente del
# repo deja "Database schema is up to date!", exit 0 — invisible para el
# `case` de arriba. El bloqueante 9 de CLAUDE.md pide las dos direcciones, así
# que ésta se verifica con una consulta directa a la tabla que Prisma usa
# como historial. La COMPARACIÓN (`migraciones_sobrantes`) es la otra mitad
# que se movió a deploy-comun.sh; acá sólo quedan la consulta a Postgres y el
# `find`, que son justo lo que una función pura no puede hacer.
salida_bd=""
rc_bd=0
salida_bd=$(docker run --rm -i --network "$RED_OBJETIVO" postgres:17-alpine \
  psql "$MIGRATE_DATABASE_URL" --set=ON_ERROR_STOP=1 -tAc \
  "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name" \
  2>&1) || rc_bd=$?
if [[ "$rc_bd" -ne 0 ]]; then
  # Este mensaje exacto con exit 1 es el ÚNICO caso esperado: un objetivo
  # virgen que todavía no tiene la tabla, que es justo el estado que el `case`
  # de arriba ya aceptó como "pendiente" (verificado: una base recién creada
  # no necesita la tabla preexistente para que `migrate status` reporte
  # migraciones pendientes). Cualquier otra falla —contraseña, red, permisos,
  # un error de SQL distinto— no se puede distinguir de "esta consulta no dice
  # la verdad", y no saber es motivo para frenar, no para seguir.
  if [[ "$rc_bd" -eq 1 && "$salida_bd" == *'relation "_prisma_migrations" does not exist'* ]]; then
    log "  $OBJETIVO no tiene _prisma_migrations todavía (base virgen)"
    salida_bd=""
  else
    error "no se pudo verificar qué migraciones tiene aplicadas $OBJETIVO (exit $rc_bd)"
    printf '%s\n' "$salida_bd" >&2
    exit 1
  fi
fi
migraciones_repo=$(find prisma/migrations -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort)
sobrantes=$(migraciones_sobrantes "$salida_bd" "$migraciones_repo")
if [[ -n "$sobrantes" ]]; then
  error "$OBJETIVO tiene migraciones aplicadas que YA NO están en el repo:"
  printf '%s\n' "$sobrantes" >&2
  error "el repo tiene que ser EXACTAMENTE lo aplicado en el objetivo (CLAUDE.md, bloqueante 9)"
  exit 1
fi
log "  sin migraciones aplicadas de más"

# Leído ACÁ, antes del backup y la migración, y no recién antes del paso 15
# como en la versión anterior de este archivo: si el .env no tiene una línea
# IMAGE_TAG=, este script no va a poder rollbackear más adelante si algo sale
# mal en el paso 15 o el 16 — y es mejor enterarse de eso ANTES de tocar algo
# irreversible (el backup, la migración) que después, con la migración ya
# aplicada y sin poder decir a dónde volver. Mismo guard, mismo mensaje, que
# ya usa rollback.sh para el idéntico caso.
if ! grep -q '^IMAGE_TAG=' "$DIR/.env" 2>/dev/null; then
  error "$DIR/.env no tiene una línea IMAGE_TAG=; no se podría rollbackear si algo falla más adelante"
  error "revisá el archivo a mano antes de reintentar: necesita IMAGE_TAG=<sha>"
  exit 1
fi
# -m1 y \S* (no .*): con dos líneas IMAGE_TAG= (no debería pasar) se toma sólo
# la primera; \S* corta antes de un espacio final o un \r de un archivo CRLF
# en vez de arrastrarlo adentro del valor. A diferencia del read de
# MIGRATE_DATABASE_URL de arriba, esta clave la escriben sólo deploy.sh y
# rollback.sh, siempre como línea única — no hace falta la misma defensa
# contra un valor tocado a mano dos veces.
TAG_ANTERIOR=$(grep -m1 -oP '^IMAGE_TAG=\K\S*' "$DIR/.env")

# Mismo motivo que el guard de IMAGE_TAG de arriba: esto arma las credenciales
# que el paso 13 (setup-db-roles.sh contra el objetivo, después de migrar) va
# a necesitar, y se valida ACÁ —antes del backup y la migración— para
# enterarse de un .env malformado antes de tocar algo irreversible, en vez de
# después con la migración ya aplicada. Restricción 1 del paso 13 (ver el
# comentario de ahí): las contraseñas de arandano_owner y arandano_app se leen
# de acá y no de una variable suelta —aunque $DIR/.env de prod SÍ define
# ARANDANO_OWNER_PASSWORD y ARANDANO_APP_PASSWORD hoy— porque leerlas de
# MIGRATE_DATABASE_URL y DATABASE_URL es lo único que garantiza que sean las
# VIGENTES: son las que la app y las migraciones usan de verdad para
# conectarse, ya probadas más arriba. Una variable suelta puede desincronizarse
# de la URL sin que nada lo note; la URL no puede. Extraerlas de ahí es lo
# que garantiza que setup-db-roles.sh no vaya a ROTAR ninguna contraseña con
# su propio ALTER ROLE ... PASSWORD.
DATABASE_URL=$(grep -oP '^DATABASE_URL=\K\S*' "$DIR/.env" | tail -n1 || true)
DATABASE_URL="${DATABASE_URL%\"}"; DATABASE_URL="${DATABASE_URL#\"}"
DATABASE_URL="${DATABASE_URL%\'}"; DATABASE_URL="${DATABASE_URL#\'}"
if [[ -z "$DATABASE_URL" ]]; then
  error "$DIR/.env no define DATABASE_URL (o está vacío); no se puede extraer la contraseña de arandano_app"
  exit 1
fi

# Las contraseñas se generan con `openssl rand -hex` (docs/runbook-stacks.md),
# así que no llevan `@` ni `:` que compliquen este recorte.
if [[ "$MIGRATE_DATABASE_URL" =~ ^postgres://[^:@/]+:([^@]+)@ ]]; then
  OWNER_PASSWORD_OBJETIVO="${BASH_REMATCH[1]}"
else
  error "no se pudo extraer la contraseña de arandano_owner de MIGRATE_DATABASE_URL"
  exit 1
fi
if [[ "$DATABASE_URL" =~ ^postgres://[^:@/]+:([^@]+)@ ]]; then
  APP_PASSWORD_OBJETIVO="${BASH_REMATCH[1]}"
else
  error "no se pudo extraer la contraseña de arandano_app de DATABASE_URL"
  exit 1
fi

# El superusuario del stack (el único rol que puede ALTER ROLE sobre owner y
# app) no viaja dentro de ninguna URL de aplicación: es POSTGRES_USER /
# POSTGRES_PASSWORD / POSTGRES_DB, sueltas en $DIR/.env porque son las que lee
# `env_file` para el contenedor de postgres (docker/compose.prod.yml,
# docker/compose.ensayo.yml). Mismo patrón que ya documenta
# docs/runbook-stacks.md para correr setup-db-roles.sh a mano.
POSTGRES_USER_OBJETIVO=$(grep -oP '^POSTGRES_USER=\K\S*' "$DIR/.env" | tail -n1 || true)
POSTGRES_PASSWORD_OBJETIVO=$(grep -oP '^POSTGRES_PASSWORD=\K\S*' "$DIR/.env" | tail -n1 || true)
POSTGRES_DB_OBJETIVO=$(grep -oP '^POSTGRES_DB=\K\S*' "$DIR/.env" | tail -n1 || true)
for _v in POSTGRES_USER_OBJETIVO POSTGRES_PASSWORD_OBJETIVO POSTGRES_DB_OBJETIVO; do
  if [[ -z "${!_v}" ]]; then
    error "$DIR/.env no define ${_v%_OBJETIVO} (o está vacío); no se puede armar la URL del superusuario"
    exit 1
  fi
done

# Paso 11. Contrato del spec de backups: si el backup falla, se aborta ANTES de
# migrar. Una migración sin backup previo es el escenario irreversible que esos
# scripts existen para evitar.
log "paso 11/18: backup pre-migración"
if [[ "$OBJETIVO" == prod ]]; then
  scripts/backup.sh --motivo=pre-migracion
else
  # En ensayo el backup igual CORRE —para que el paso se ejercite— pero contra
  # el prefijo test/ del bucket, para no ensuciar el histórico real de prod.
  # NUNCA --motivo=pre-migracion acá: ese motivo es lo que distingue, en el
  # histórico real, un backup que de verdad precedió a una migración de
  # producción.
  scripts/backup.sh --motivo=test
fi

# Paso 12. Sólo migrate deploy. Nunca migrate reset ni db push.
log "paso 12/18: migrate deploy contra $OBJETIVO"
docker run --rm --network "$RED_OBJETIVO" \
  -e MIGRATE_DATABASE_URL="$MIGRATE_DATABASE_URL" \
  "arandano-migrate:$SHA" migrate deploy

# ---------------------------------------------------------------------------
# Desde acá, una falla es ROLLBACK y no aborto: es el único tramo donde el
# objetivo ya cambió. Un aborto en el paso 12 deja schema nuevo con código
# viejo, que es el estado que expand/contract garantiza compatible.
#
# TAG_ANTERIOR ya se leyó más arriba, antes del backup — ver el comentario de
# ahí sobre por qué conviene enterarse de un .env malformado antes de tocar
# algo irreversible en vez de acá.
# ---------------------------------------------------------------------------

# El rollback automático NO reimplementa nada: invoca el mismo comando que
# correría una persona. Así el camino de emergencia es el que se ejercita.
rollback_y_salir() {
  error "$1"
  error "disparando rollback automático a $TAG_ANTERIOR"
  if scripts/rollback.sh --a="$TAG_ANTERIOR" --objetivo="$OBJETIVO"; then
    # Código propio (5, no 1): un "$?" de 1 es indistinguible de un aborto de
    # preflight donde el objetivo nunca se tocó. Acá SÍ se tocó — se migró, se
    # promovió, y recién ahí se revirtió solo — y aunque el objetivo terminó
    # sano, es una mañana distinta de "no pasó nada". Un cron o un CI que sólo
    # mira "$?" tiene que poder distinguir las dos sin leer el log.
    error "rollback ok: $OBJETIVO volvió a $TAG_ANTERIOR. NO se creó tag."
    exit 5
  else
    # Código propio (3, no 1 ni 5): acá no alcanza con "el deploy falló y se
    # revirtió" — la RED que existe justo para ese caso (el rollback
    # automático) TAMBIÉN falló. Puede hacer falta atención manual inmediata.
    # Mismo espíritu que rollback.sh: "sale con código propio" para su propio
    # peor caso.
    error "EL ROLLBACK TAMBIÉN FALLÓ. Ver el detalle de arriba."
    exit 3
  fi
}

# Paso 13. setup-db-roles.sh corre contra el objetivo, ahora que la migración
# ya aplicó. Contra el objetivo real ESTE PASO NO CORRÍA NUNCA antes de la
# Task 5c: aparece en test/global-setup.ts y en el paso 8 de acá arriba
# (contra stage), pero stage destruye su base y re-corre setup-db-roles.sh
# NUEVO en cada corrida, así que siempre daba verde sin importar el estado del
# objetivo — el mismo punto ciego que CLAUDE.md documenta para URL_SALUD.
# Verificado contra producción (ver task-5c-brief.md): sin este paso,
# resolver_tenant queda sin EXECUTE para arandano_app tras la migración que
# la creó — la Task 5b eligió otorgar el EXECUTE por función nombrada y no por
# default privilege, así que el REVOKE de la migración es lo único que se
# aplica solo; el GRANT lo tiene que aplicar este script, y hasta ahora nadie
# lo corría acá.
#
# Las credenciales (restricción 1: las vigentes, extraídas de
# MIGRATE_DATABASE_URL/DATABASE_URL y no inventadas) ya se armaron más arriba,
# junto al guard de IMAGE_TAG y por el mismo motivo: enterarse de un .env
# malformado antes del backup y la migración, no después.
log "paso 13/18: aplicando roles y grants contra $OBJETIVO"

# Restricción 2: por la red del objetivo, no por `host` — el Postgres de
# producción no publica ningún puerto. Restricción 3: SIN --con-createdb,
# `migrate deploy` no usa shadow database y un rol de producción con CREATEDB
# es privilegio regalado.
if ! scripts/setup-db-roles.sh \
    --network="$RED_OBJETIVO" \
    --url="postgres://${POSTGRES_USER_OBJETIVO}:${POSTGRES_PASSWORD_OBJETIVO}@postgres:5432/${POSTGRES_DB_OBJETIVO}" \
    --owner-password="$OWNER_PASSWORD_OBJETIVO" \
    --app-password="$APP_PASSWORD_OBJETIVO"; then
  rollback_y_salir "setup-db-roles.sh falló contra $OBJETIVO"
fi

# Paso 14. El alta del canario contra el OBJETIVO real, tolerando que ya
# exista. Hallazgos 2 y 3 de la review de la Task 6: el check de tenant del
# healthcheck (paso 16) necesita un canario al que apuntar, y hasta este
# paso nada lo creaba salvo contra la base efímera de stage (paso 8), que
# nace vacía en cada corrida y no es el objetivo. Sin esto, el primer deploy
# que promoviera el check de tenant migraba, otorgaba, promovía, y el paso
# 16 fallaba con `el tenant canario "canario" no existe en esta base` —
# rollback automático de un deploy sano. En ensayo el síntoma era peor
# todavía: el canario sólo existía porque alguien lo daba de alta a mano, sin
# nada versionado que lo recreara si el Postgres de ensayo se recreaba.
#
# Corre en TODOS los deploys, no sólo el primero — a partir del segundo, el
# canario ya está, y crear-tenant.mts responde "ya existe un tenant con el
# subdominio" (mensaje propio, ver scripts/crear-tenant.mts) con exit 1. Ese
# caso puntual se tolera como no-op; cualquier OTRA falla (la base no
# responde, un permiso roto) sí dispara rollback_y_salir, igual que el resto
# de este tramo — "desde acá, una falla es rollback y no aborto" del
# comentario de arriba del paso 12 sigue valiendo acá.
#
# Después de este paso, la fila del canario es dato de producción
# LOAD-BEARING: el healthcheck depende de que exista con este subdominio
# exacto. Borrarla o renombrarla a mano convierte la app en un 503 y
# despierta al uptime check externo (ver docs/runbook-stacks.md).
#
# --entrypoint npx con `tsx` porque el ENTRYPOINT de la imagen es `npx prisma`
# (mismo patrón que el alta de stage, paso 8 — ver el comentario largo de ahí
# sobre por qué `tsx` y no `node` pelado, y sobre `tsconfig.json` en la etapa
# `migrate`). MIGRATE_DATABASE_URL y RED_OBJETIVO ya están armados más arriba
# (paso 10 y el guard de IMAGE_TAG), con las mismas credenciales vigentes que
# usó `migrate deploy` en el paso 12.
log "paso 14/18: alta del canario contra $OBJETIVO (tolerando que ya exista)"
salida_canario=""
rc_canario=0
salida_canario=$(docker run --rm --network "$RED_OBJETIVO" \
    -e MIGRATE_DATABASE_URL="$MIGRATE_DATABASE_URL" \
    -e DOMINIO_BASE="$DOMINIO_BASE_CANARIO" \
    --entrypoint npx "arandano-migrate:$SHA" \
    tsx scripts/crear-tenant.mts \
    --subdominio=canario \
    --nombre="$NOMBRE_CANARIO" \
    --modulos=ORDENES_DE_TRABAJO \
    --duenio="$MAIL_CANARIO" \
    --duenio-nombre="Canario" \
    --exento 2>&1) || rc_canario=$?
printf '%s\n' "$salida_canario"
if [[ "$rc_canario" -ne 0 ]]; then
  if grep -q 'ya existe un tenant con el subdominio' <<<"$salida_canario"; then
    log "  el canario ya existe en $OBJETIVO: nada que hacer"
  else
    rollback_y_salir "el alta del canario contra $OBJETIVO falló (ver arriba)"
  fi
fi

log "paso 15/18: promoviendo arandano-app:$SHA (venía de $TAG_ANTERIOR)"
sed -i "s|^IMAGE_TAG=.*|IMAGE_TAG=${SHA}|" "$DIR/.env"
# `env -u IMAGE_TAG`, belt-and-braces igual que en rollback.sh: este script no
# exporta IMAGE_TAG en ningún punto (ver el comentario del paso 10), pero si
# alguien lo tuviera exportado a mano en la shell que invoca deploy.sh, le
# ganaría al .env recién reescrito. Costo cero, defensa contra un error ajeno
# a este script.
# `--no-deps` es obligatorio, no una optimización. Sin él, este `up` RECREA EL
# CONTENEDOR DE POSTGRES en el medio de la promoción. Encontrado por el ensayo
# completo (task-10, cuando este paso era el 13): imprimía "Container
# arandano-ensayo-postgres-1 Recreated" sin que nada lo pidiera.
#
# LA CAUSA NO ES `--force-recreate`. Es tentador culparlo y es falso; medido
# sobre un stack de prueba con la forma de éste, mirando el ID del contenedor:
#
#   .env sin tocar    + up --force-recreate app  -> postgres INTACTO
#   .env REESCRITO    + up app (sin --force-*)   -> postgres RECREADO
#   .env REESCRITO    + up --no-deps --force-*   -> postgres INTACTO
#
# Lo que lo dispara es el `sed` de la línea de arriba, combinado con que
# `postgres` y `app` comparten el MISMO `env_file: .env`. IMAGE_TAG no es una
# variable "de la app": Compose se la inyecta también al contenedor de la base
# (verificable con `docker inspect <postgres> --format '{{.Config.Env}}'`, ahí
# está). Al reescribir IMAGE_TAG cambia el entorno COMPUTADO de postgres, así
# que Compose lo ve driftado respecto del contenedor vivo y lo recrea al pasar
# por él como dependencia de `app`. Con `environment:` inline en postgres —sin
# leer el .env— el mismo comando lo deja intacto, que es la cuarta medición.
#
# La distinción importa para quien lea esto después: si la causa fuera
# `--force-recreate`, `docker compose ... up -d --wait app` del paso 8 (stage)
# sería peligroso y no lo es. Es seguro, pero NO por no tener
# `--force-recreate`: es seguro porque el postgres de compose.stage.yml usa
# `environment:` inline y no lee ningún .env. Ver el comentario que ancla eso
# en ese archivo — el día que alguien le ponga un `env_file`, el bug reaparece
# ahí, en una línea sin `--no-deps`.
#
# En ensayo esto es fatal y por eso lo encontró: ese Postgres vive en tmpfs,
# así que recrearlo borra los roles del stack Y la migración que el paso 12
# acababa de aplicar — la app arrancaba contra una base vacía, el healthcheck
# del paso 16 daba 503 ("password authentication failed for user
# arandano_app"), el rollback se disparaba, volvía a recrear Postgres por lo
# mismo, y el deploy salía 3 sin que hubiera absolutamente nada malo en la
# imagen promovida.
#
# En producción no borra datos (el volumen es persistente), pero igual está
# mal: reinicia la base de los clientes en CADA deploy sin ninguna necesidad —
# conexiones cortadas, el pool de la app reconectando, y un `oom_score_adj`
# que hay que volver a aplicar (CLAUDE.md) — todo para promover un cambio que
# sólo toca el contenedor de la app. Una promoción cambia la imagen de la app;
# la base no es parte de lo que se promueve.
#
# `--no-deps` no debilita ningún guard: para llegar hasta acá, los pasos 10,
# 12 y 13 ya hablaron con ese Postgres (migrate status, migrate deploy y
# setup-db-roles.sh), así que está garantizado arriba. Y si NO lo estuviera,
# que la app arranque sola y el paso 16 lo cante es más honesto que que
# Compose levante la base en silencio adentro de un paso que dice
# "promoviendo".
if ! ( cd "$DIR" && env -u IMAGE_TAG docker compose up -d --no-deps --force-recreate app ); then
  rollback_y_salir "la promoción falló"
fi

# Paso 16. Con plazo, no con reintentos infinitos: un healthcheck que espera
# para siempre no es un gate.
#
# La comparación de sha es el bloqueante 8: el healthcheck puede dar 200 desde
# el contenedor VIEJO si la promoción no reemplazó nada, y el deploy se
# declararía exitoso aunque lo que respondió nunca haya sido lo que pasó el
# smoke test.
log "paso 16/18: healthcheck de $OBJETIVO (plazo 90s)"
limite=$((SECONDS + 90))
salud=""
sano=false
while (( SECONDS < limite )); do
  # Los flags del curl viven en `consultar_salud` (scripts/lib/deploy-comun.sh),
  # compartida con rollback.sh para que los dos hablen el mismo dialecto. Lo que
  # sigue explica por qué son ésos y no otros:
  #
  # `-sS` y NO `-fsS`: con `-f`, curl DESCARTA el cuerpo de una respuesta que
  # no sea 2xx y sale 22, así que `salud` quedaba vacío y el error de abajo
  # decía "<sin respuesta>" — justo cuando la app SÍ respondió y su respuesta
  # era el único lugar donde estaba la causa. El healthcheck devuelve 503 con
  # el detalle adentro: `connect ECONNREFUSED 172.20.0.2:5432` si la base no
  # está, o `password authentication failed for user "arandano_app"` si están
  # mal los roles. Ese segundo mensaje es literalmente el que hubo que sacar a
  # mano para diagnosticar el bug del paso 15 durante el ensayo (task-10, con
  # la numeración de entonces), porque este loop no lo mostraba.
  #
  # No cambia la lógica: `health_ok` exige `.status == "ok"`, así que un cuerpo
  # `degraded` se rechaza igual que uno vacío, y un cuerpo no-JSON (un 502 de
  # un proxy, por ejemplo) también, porque `jq -e` falla. Lo único que cambia
  # es que ahora el mensaje de error sirve para algo.
  #
  # `2>/dev/null` se queda: cuando la app todavía está arrancando —el camino
  # FELIZ de todo deploy— curl falla a nivel transporte y `-S` escribiría un
  # error en rojo cada 3 segundos. Ahí sí no hay cuerpo que perder, y `salud`
  # queda vacío como corresponde.
  salud=$(consultar_salud "$URL_SALUD" "$TOKEN_SALUD" "$CA_SALUD") || salud=""
  if [[ -n "$salud" ]] && health_ok "$salud" \
     && [[ "$(sha_del_health "$salud")" == "$SHA" ]]; then
    sano=true
    break
  fi
  sleep 3
done
if [[ "$sano" != true ]]; then
  rollback_y_salir "el healthcheck no dio sano con sha=$SHA en 90s (último: ${salud:-<sin respuesta>})"
fi
log "  $OBJETIVO responde sano con sha=$SHA"

# La otra mitad del chequeo del Caddyfile (paso 3): ahí se compara el ARCHIVO,
# acá el COMPORTAMIENTO. Son dos fallas distintas y ninguna implica la otra —
# el archivo puede coincidir y Caddy seguir sirviendo la config vieja porque
# alguien hizo el `cp` y se olvidó del `reload`, que es el caso más fácil de
# cometer de los dos.
#
# Va en el paso 16 y no en uno propio por el mismo motivo que el paso 3: evitar
# renumerar dieciocho pasos y sus referencias cruzadas. Y va DESPUÉS del
# healthcheck y ANTES del tag a propósito: un deploy que dejó producción en
# texto plano por el 80 no puede terminar creando un tag, que es la etiqueta de
# "esto estuvo vivo y sano en producción".
#
# Sin `-L`: seguir el 308 anularía el chequeo — la gracia es ver el 308 mismo.
#
# Falla como cualquier otra falla de este tramo, o sea rollback. Con
# matices que conviene dejar escritos, porque la alternativa se discutió:
# revertir la imagen NO arregla un proxy mal configurado (el rollback no toca
# el Caddyfile), así que lo que hace este disparo es (a) no tagear, (b) no
# reportar éxito, y (c) dejar producción en la imagen anterior, que es el
# default conservador de este script. Un código de salida propio habría
# distinguido mejor la causa, pero agrega una pieza nueva al contrato de
# salidas —documentado en tres lugares— para un caso que igual necesita una
# persona: el mensaje de acá abajo es el que dice qué mirar.
if [[ "$OBJETIVO" == prod ]]; then
  codigo_80=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 \
    http://127.0.0.1/api/health 2>/dev/null) || codigo_80=000
  if [[ "$codigo_80" != 308 ]]; then
    rollback_y_salir "el :80 de $OBJETIVO devolvió $codigo_80 y no 308: Caddy no está sirviendo el Caddyfile del repo (¿falta el reload?), y la app puede estar saliendo en texto plano"
  fi
  log "  :80 redirige (308), no sirve la app"

  # El certificado que ven los clientes NO es el que valida el poll de arriba.
  # `URL_SALUD` entra por localhost:443 con la CA interna; este caso entra por el
  # hostname real con las CA públicas. Sin él, el wildcard puede no
  # aprovisionarse, el gate seguir en verde, y todo cliente recibir el
  # "no certificate available" que el Caddyfile describe como indistinguible de
  # un TLS roto.
  #
  # `--resolve` y no DNS real: lo que se prueba es que Caddy sirve ese hostname
  # con un certificado aceptable, que es cosa nuestra. Depender de la
  # propagación del DNS público metería una causa ajena adentro del gate.
  #
  # Sin `--cacert` a propósito: valida contra las CA del sistema, igual que un
  # navegador.
  codigo_real=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 \
    --resolve "arandano.app:443:127.0.0.1" \
    https://arandano.app/api/health 2>/dev/null) || codigo_real=000
  if [[ "$codigo_real" != 200 ]]; then
    rollback_y_salir "el dominio real devolvió $codigo_real por HTTPS: el certificado del wildcard no valida contra las CA públicas o Caddy no está sirviendo ese hostname — un cliente vería un TLS roto"
  fi
  log "  el dominio real responde con un certificado que un cliente acepta"
fi

# ---------------------------------------------------------------------------
# Paso 17. El tag va DESPUÉS del healthcheck: significa "esto estuvo vivo y sano
# en producción", no "esto se intentó". Un deploy que rollbackea no consume
# número, así que la secuencia no tiene huecos.
#
# Una falla acá NO dispara rollback. Si el push falla —se cayó la red, venció el
# token— producción ya está viva y sana; revertirla por un problema de metadatos
# convertiría un fallo cosmético en una caída. Pero "no rollbackea" no es lo
# mismo que "no importa": si algo de acá falla, el script tiene que decirlo
# con un código de salida propio y NUNCA con "deploy ok" — un cron, un CI o un
# operador que sólo mira "$?" tiene que poder distinguir "todo terminó" de
# "producción está sana pero quedó un tag pendiente en el VPS, que desaparece
# con el VPS si nadie lo empuja" (CLAUDE.md).
# ---------------------------------------------------------------------------

PASO17_PENDIENTE=""

if [[ "$TAGEA" == true ]]; then
  log "paso 17/18: tag de git"
  # Sin guardar: bajo `set -e`, un `proxima_version` que falla (tag previo con
  # formato inesperado) mata el script ACÁ MISMO con sólo el mensaje que ya
  # imprime esa función — sin la reafirmación de "producción está sana" que sí
  # tienen las otras dos ramas de acá abajo, y sin la posibilidad de llegar al
  # cierre de más abajo que evita el "deploy ok" engañoso.
  VERSION=""
  if ! VERSION=$(proxima_version "$ultimo_tag" "$TIPO_VERSION"); then
    PASO17_PENDIENTE="no se pudo calcular la próxima versión a partir de '$ultimo_tag' (ver el error de arriba)"
    error "producción está sana; esto es metadatos, no dispara rollback"
  else
    nombres_migraciones=$(printf '%s\n' "$migraciones_nuevas" \
      | sed -nE 's|^prisma/migrations/([^/]+)/migration\.sql$|\1|p' | paste -sd' ' -)
    if git tag -a "$VERSION" -m "$(mensaje_de_tag "$SHA" "$nombres_migraciones")"; then
      log "  $VERSION creado"
      if git push origin "$VERSION"; then
        log "  $VERSION pusheado a origin"
      else
        PASO17_PENDIENTE="el tag $VERSION se creó pero NO se pudo pushear a origin -- reintentar: git push origin $VERSION"
        error "$PASO17_PENDIENTE"
        error "producción está sana; esto es metadatos, no dispara rollback"
      fi
    else
      PASO17_PENDIENTE="no se pudo crear el tag $VERSION"
      error "$PASO17_PENDIENTE"
      error "producción está sana; esto es metadatos, no dispara rollback"
    fi
  fi
else
  log "paso 17/18: objetivo=$OBJETIVO, no se tagea"
fi

log "paso 18/18: el trap vuelve a levantar arandano-dev"
# Otra vez acá: el aviso del paso 1 quedó cientos de líneas arriba.
if [[ "$OBJETIVO" == prod && "$FUERA_DE_MAIN" == true ]]; then
  error "AVISO: $SHA se publicó con --permitir-fuera-de-main; llevarlo a main antes del próximo deploy, que si no lo saca de producción"
fi
if [[ -n "$PASO17_PENDIENTE" ]]; then
  # Código propio (4): ni el 1 de un aborto normal (acá NO abortó nada, el
  # objetivo está sirviendo el SHA nuevo) ni un 0 que un cron leería como
  # "todo terminó" con un tag que sólo existe en este checkout.
  error "deploy con pendiente: $OBJETIVO corriendo arandano-app:$SHA, pero $PASO17_PENDIENTE"
  exit 4
fi
log "deploy ok: $OBJETIVO corriendo arandano-app:$SHA"
