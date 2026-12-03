#!/usr/bin/env bash
# Tests de scripts/aplicar-precios.sh y de su timer en setup-host.sh.
# Sin Docker, sin systemd y sin /srv: la lectura del .env de prod se prueba
# contra archivos de mentira, y las unidades como texto (setup-host.sh no se
# puede sourcear: ejecuta todo al cargarse).
set -uo pipefail
cd "$(dirname "$0")/../.."
source scripts/aplicar-precios.sh
source scripts/tests/lib-asserts.sh

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

printf '\n\033[1msha_de_prod\033[0m\n'
printf 'POSTGRES_DB=x\nIMAGE_TAG=abc1234\n' > "$tmp/env"
check_eq "lee el IMAGE_TAG" "abc1234" "$(sha_de_prod "$tmp/env")"
printf 'IMAGE_TAG=abc1234\r\n' > "$tmp/crlf"
check_eq "corta el \\r de un archivo CRLF" "abc1234" "$(sha_de_prod "$tmp/crlf")"
printf 'IMAGE_TAG=primero\nIMAGE_TAG=segundo\n' > "$tmp/dos"
check_eq "con dos líneas toma la primera, como deploy.sh y rollback.sh" "primero" "$(sha_de_prod "$tmp/dos")"
printf 'POSTGRES_DB=x\n' > "$tmp/sin"
check_eq "sin IMAGE_TAG devuelve vacío" "" "$(sha_de_prod "$tmp/sin")"
check_eq "sin archivo devuelve vacío" "" "$(sha_de_prod "$tmp/no-existe")"

printf '\n\033[1mvariable_usable\033[0m\n'
printf 'MP_ACCESS_TOKEN=APP_USR-1\nVACIA=\n' > "$tmp/vars"
printf 'MP_ACCESS_TOKEN="APP_USR-1"\n' > "$tmp/comillas"
printf "MP_ACCESS_TOKEN='APP_USR-1'\n" > "$tmp/simples"
check_true  "un valor pelado sirve"                       variable_usable "$tmp/vars" MP_ACCESS_TOKEN
check_false "una variable que falta no sirve"             variable_usable "$tmp/vars" MIGRATE_DATABASE_URL
check_false "una variable vacía no sirve"                 variable_usable "$tmp/vars" VACIA
check_false "entre comillas dobles no sirve (--env-file)" variable_usable "$tmp/comillas" MP_ACCESS_TOKEN
check_false "entre comillas simples tampoco"              variable_usable "$tmp/simples" MP_ACCESS_TOKEN

printf '\n\033[1mel timer en setup-host.sh\033[0m\n'
fuente=$(cat scripts/setup-host.sh)
check_true "instala el service y el timer" \
  grep -q 'arandano-aplicar-precios.service' <<<"$fuente"
check_true "el service corre el wrapper del repo" \
  grep -q '^ExecStart=/root/arandano/scripts/aplicar-precios.sh$' <<<"$fuente"
check_true "dispara a las 09:00 UTC" \
  grep -q '^OnCalendar=\*-\*-\* 09:00:00 UTC$' <<<"$fuente"
check_true "se habilita con --now" \
  grep -q 'systemctl enable --now arandano-aplicar-precios.timer' <<<"$fuente"
check_true "setup-host.sh lo llama" \
  grep -q '^setup_precios_timer$' <<<"$fuente"

printf '\n\033[1mel wrapper\033[0m\n'
wrapper=$(cat scripts/aplicar-precios.sh)
check_true "pinga su propio dead man's switch" \
  grep -q 'ARANDANO_DMS_PRECIOS_URL' <<<"$wrapper"
check_true "corre con la imagen de migrate de prod" \
  grep -q '"arandano-migrate:$sha"' <<<"$wrapper"
check_true "le pasa el .env de prod con --env-file" \
  grep -q -- '--env-file "$ARANDANO_PROD_ENV"' <<<"$wrapper"
check_true "el comando del contenedor es el que package.json llama planes:aplicar-precios" \
  grep -q '"planes:aplicar-precios": "tsx scripts/aplicar-precios.mts"' package.json
check_true "la reconciliación de cobros tiene su comando en package.json" \
  grep -q '"planes:reconciliar-cobros": "tsx scripts/reconciliar-cobros.mts"' package.json
check_true "exige DATABASE_URL usable: la reconciliación acredita con el rol de la app" \
  grep -q 'variable_usable "$ARANDANO_PROD_ENV" DATABASE_URL' <<<"$wrapper"

check_true "cada paso corre su script con tsx adentro de la imagen" \
  grep -q 'tsx "scripts/$script"' <<<"$wrapper"
# Los casos de abajo corren pasos_diarios adentro de check_*, donde errexit no
# rige: lo que impide pingar después de una falla es que main lo llame PELADO
# (sin `|| true`) bajo `set -e`, inmediatamente antes de ping_dms.
check_true "main llama pasos_diarios pelado justo antes de pingar" \
  grep -Pzq '\n  pasos_diarios "\$sha"\n  ping_dms "\$dms"\n' scripts/aplicar-precios.sh

printf '\n\033[1mpasos_diarios\033[0m\n'
# Un doble de correr_en_prod que anota qué corrió y falla para lo que se le diga.
corridos=()
falla_en=""
correr_en_prod() {
  corridos+=("$2")
  [[ "$2" != "$falla_en" ]]
}
falla_en=""; corridos=()
check_true "con todo bien, sale 0" pasos_diarios abc1234
check_eq "reconcilia primero y aplica precios después" \
  "reconciliar-cobros.mts aplicar-precios.mts" "${corridos[*]}"
falla_en="reconciliar-cobros.mts"; corridos=()
check_false "si falla la reconciliación, sale ≠ 0" pasos_diarios abc1234
check_eq "y los precios se aplican igual" \
  "reconciliar-cobros.mts aplicar-precios.mts" "${corridos[*]}"
falla_en="aplicar-precios.mts"; corridos=()
check_false "si fallan los precios, sale ≠ 0" pasos_diarios abc1234

printf '\n%d ok, %d fallan\n' "$PASS" "$FAIL"
[[ "$FAIL" -eq 0 ]]
