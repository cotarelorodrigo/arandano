#!/usr/bin/env bash
# La pasada diaria del cobro contra el stack de producción: reconcilia los
# cobros de las suscripciones y aplica las subas de precio que ya rigen.
#
# La corre el timer arandano-aplicar-precios.timer (scripts/setup-host.sh,
# 09:00 UTC) y se puede correr a mano. Corre `scripts/reconciliar-cobros.mts`
# y `scripts/aplicar-precios.mts` adentro de la imagen arandano-migrate del SHA
# que está en producción, sobre la red de prod, y si los dos salen bien pinga
# su propio dead man's switch.
#
# La reconciliación va PRIMERO y una falla de una no saltea la otra: la
# reconciliación es la que evita que un local que pagó quede suspendido
# (regla 6 de lib/suscripcion/notificacion.ts), así que no puede depender de
# que las subas hayan salido bien, ni al revés. El nombre del timer quedó del
# ciclo que lo creó; renombrarlo obligaría a desinstalar unidades en el host.
#
# Por qué un timer del host y no un job: hasta que exista pg-boss no hay dónde
# colgar un job (spec 2026-12-02-suscripcion-mercado-pago, "Subir un precio",
# paso 4). Mismo criterio que backup.sh, incluido el dead man's switch: un
# timer que deja de correr no avisa por sí solo.
#
# Por qué la imagen de PROD y no el repo: el script tiene que correr con el
# código que está sirviendo a los clientes, no con lo que haya a medio hacer en
# /root/arandano. El SHA se lee del IMAGE_TAG de /srv/arandano/prod/.env, la
# misma línea que deploy.sh reescribe al promover y que rollback.sh lee.

cd "$(dirname "${BASH_SOURCE[0]}")/.."
# log, error, ping_dms, ARANDANO_CONF, ARANDANO_PROD_ENV y ARANDANO_PROD_NET.
source scripts/lib/backup-comun.sh

readonly LOCK_PRECIOS=/var/lock/arandano-aplicar-precios.lock

# El IMAGE_TAG de un .env de stack. -m1 y \S*, igual que deploy.sh y
# rollback.sh: con dos líneas se toma la primera, y \S* corta antes de un
# espacio final o un \r de un archivo CRLF. Vacío si no está.
sha_de_prod() {
  local archivo="$1"
  grep -m1 -oP '^IMAGE_TAG=\K\S*' "$archivo" 2>/dev/null || true
}

# Que el .env defina `nombre` con un valor usable por `docker run --env-file`.
# Ese flag, a diferencia del `env_file:` de Compose, NO saca comillas: un
# `MP_ACCESS_TOKEN="APP_USR-…"` le llegaría al contenedor con las comillas
# adentro y Mercado Pago respondería 401 todos los días. Se rechaza acá, con el
# nombre de la variable, en vez de descubrirlo en el log de una falla.
variable_usable() {
  local archivo="$1" nombre="$2" valor
  valor=$(grep -oP "^${nombre}=\K.*" "$archivo" 2>/dev/null | tail -n1 || true)
  if [[ -z "$valor" ]]; then
    error "$archivo no define $nombre (o está vacío)"
    return 1
  fi
  if [[ "$valor" == \"* || "$valor" == \'* ]]; then
    error "$nombre está entre comillas en $archivo: docker run --env-file no las saca"
    return 1
  fi
}

# Corre un script de scripts/ adentro de la imagen de migrate de prod.
# La forma del alta del canario en deploy.sh (paso 14): --entrypoint npx con
# `tsx`, porque el ENTRYPOINT de la imagen es `npx prisma`. --memory y --cpus
# como pg_efimero de backup-comun.sh: no compite con lo que sirve a clientes.
# --env-file con el .env de prod porque hacen falta MIGRATE_DATABASE_URL (el
# owner, que ve todos los locales), DATABASE_URL (la acreditación, con el rol
# de la app) y MP_ACCESS_TOKEN.
correr_en_prod() {
  local sha="$1" script="$2"
  docker run --rm --network "$ARANDANO_PROD_NET" \
    --memory=512m --cpus=0.5 \
    --env-file "$ARANDANO_PROD_ENV" \
    --entrypoint npx "arandano-migrate:$sha" \
    tsx "scripts/$script"
}

# Los dos pasos, en orden, sin que la falla de uno saltee el otro. Sale ≠ 0 si
# falló alguno, y entonces main no pinga el dead man's switch.
pasos_diarios() {
  local sha="$1" fallo=0 paso
  for paso in reconciliar-cobros.mts aplicar-precios.mts; do
    log "corriendo $paso con arandano-migrate:$sha"
    if ! correr_en_prod "$sha" "$paso"; then
      error "falló $paso"
      fallo=1
    fi
  done
  return "$fallo"
}

main() {
  # Una sola corrida a la vez (el timer y una a mano). -n: la segunda no
  # espera, sale; el trabajo es idempotente y la primera ya lo está haciendo.
  exec 9>"$LOCK_PRECIOS"
  if ! flock -n 9; then
    error "ya hay una aplicación de precios corriendo; esta corrida se saltea"
    exit 1
  fi

  # La URL del dead man's switch vive en el mismo archivo que las de los
  # backups. Se lee en un subshell para no arrastrar al entorno las
  # credenciales del bucket, que este script no usa.
  local dms
  dms=$(set -a; . "$ARANDANO_CONF"; printf '%s' "${ARANDANO_DMS_PRECIOS_URL:-}")
  if [[ -z "$dms" ]]; then
    error "falta ARANDANO_DMS_PRECIOS_URL en $ARANDANO_CONF"
    exit 1
  fi

  local sha
  sha=$(sha_de_prod "$ARANDANO_PROD_ENV")
  if [[ -z "$sha" ]]; then
    error "no se pudo leer IMAGE_TAG de $ARANDANO_PROD_ENV"
    exit 1
  fi
  variable_usable "$ARANDANO_PROD_ENV" MIGRATE_DATABASE_URL
  variable_usable "$ARANDANO_PROD_ENV" DATABASE_URL
  variable_usable "$ARANDANO_PROD_ENV" MP_ACCESS_TOKEN
  if ! docker image inspect "arandano-migrate:$sha" >/dev/null 2>&1; then
    error "no existe la imagen arandano-migrate:$sha (la de producción); ¿se borró a mano?"
    exit 1
  fi

  # Sólo si los dos pasos salieron bien: con cualquier falla, incluida una
  # sola suscripción que no se pudo reconciliar o aplicar (los .mts salen
  # ≠ 0), `set -e` corta acá. La alarma llega por AUSENCIA de señal, como en
  # backup.sh.
  pasos_diarios "$sha"
  ping_dms "$dms"
  log "listo (dead man's switch pingado)"
}

# Sourceable sin efectos, para scripts/tests/test-aplicar-precios.sh: el
# `set -e` va acá y no arriba para no cambiarle el modo al shell del test.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  main "$@"
fi
