#!/usr/bin/env bash
# El resumen diario de ventas por mail contra el stack de producción.
#
# Lo dispara el timer arandano-resumen-diario.timer (scripts/setup-host.sh,
# 00:00 UTC = 21:00 ART) y se puede correr a mano con flags. Corre
# `scripts/resumen-diario.mts` adentro de la imagen arandano-migrate del SHA que
# está en producción, sobre la red de prod, y si salió bien pinga su propio dead
# man's switch.
#
# Los flags del .sh pasan tal cual al .mts (--dia, --subdominio, --a,
# --aunque-sea-cero). Y el dead man's switch se pinga SÓLO sin flags: una
# corrida a mano (a un solo local, a una casilla de prueba, de otro día) no es
# la del timer, y no puede tapar que el timer dejó de correr.
#
# Mismo esqueleto y mismas razones que scripts/aplicar-precios.sh (timer del
# host y no un job porque no hay pg-boss, imagen de PROD y no el repo, lock,
# variables sin comillas por `docker run --env-file`). Acá además se exige
# KNOCK_API_KEY: sin ella el .mts falla fuerte, y es mejor decirlo antes de
# gastar el arranque del contenedor.

cd "$(dirname "${BASH_SOURCE[0]}")/.."
# log, error, ping_dms, ARANDANO_CONF, ARANDANO_PROD_ENV y ARANDANO_PROD_NET.
source scripts/lib/backup-comun.sh

readonly LOCK_RESUMEN=/var/lock/arandano-resumen-diario.lock

# El IMAGE_TAG de un .env de stack (-m1 y \S*, como deploy.sh y rollback.sh).
sha_de_prod() {
  local archivo="$1"
  grep -m1 -oP '^IMAGE_TAG=\K\S*' "$archivo" 2>/dev/null || true
}

# Que el .env defina `nombre` con un valor usable por `docker run --env-file`,
# que NO saca comillas: un KNOCK_API_KEY="…" le llegaría al contenedor con las
# comillas adentro y Knock respondería 401 todas las noches.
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

# Corre un script de scripts/ adentro de la imagen de migrate de prod, con el
# resto de los argumentos como flags del script. Forma y límites de recursos
# como aplicar-precios.sh. --env-file: MIGRATE_DATABASE_URL (la lista de
# locales), DATABASE_URL (el cálculo, con RLS) y KNOCK_API_KEY.
correr_en_prod() {
  local sha="$1" script="$2"
  shift 2
  docker run --rm --network "$ARANDANO_PROD_NET" \
    --memory=512m --cpus=0.5 \
    --env-file "$ARANDANO_PROD_ENV" \
    --entrypoint npx "arandano-migrate:$sha" \
    tsx "scripts/$script" "$@"
}

main() {
  # Una sola corrida a la vez (el timer y una a mano). -n: la segunda sale.
  exec 9>"$LOCK_RESUMEN"
  if ! flock -n 9; then
    error "ya hay un resumen diario corriendo; esta corrida se saltea"
    exit 1
  fi

  # Subshell para no arrastrar al entorno las credenciales del bucket.
  local dms
  dms=$(set -a; . "$ARANDANO_CONF"; printf '%s' "${ARANDANO_DMS_RESUMEN_URL:-}")
  if [[ -z "$dms" ]]; then
    error "falta ARANDANO_DMS_RESUMEN_URL en $ARANDANO_CONF"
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
  variable_usable "$ARANDANO_PROD_ENV" KNOCK_API_KEY
  if ! docker image inspect "arandano-migrate:$sha" >/dev/null 2>&1; then
    error "no existe la imagen arandano-migrate:$sha (la de producción); ¿se borró a mano?"
    exit 1
  fi

  log "corriendo resumen-diario.mts con arandano-migrate:$sha"
  # Pelado bajo `set -e`: si el .mts sale ≠ 0 (algún local falló) se corta acá
  # y no se pinga. La alarma llega por AUSENCIA de señal, como en backup.sh.
  correr_en_prod "$sha" resumen-diario.mts "$@"

  if [[ $# -eq 0 ]]; then
    ping_dms "$dms"
    log "listo (dead man's switch pingado)"
  else
    log "listo (corrida a mano con flags: no se pinga el dead man's switch)"
  fi
}

# Sourceable sin efectos, para scripts/tests/test-resumen-diario.sh.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  main "$@"
fi
