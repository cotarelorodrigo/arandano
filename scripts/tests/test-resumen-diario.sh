#!/usr/bin/env bash
# Tests de scripts/resumen-diario.sh y de su timer en setup-host.sh.
# Sin Docker, sin systemd y sin /srv: se copia el wrapper y backup-comun.sh a un
# directorio temporal con las rutas fijas (readonly) apuntando a archivos de
# mentira, y `docker` y `curl` son dobles en el PATH que anotan qué se les pidió.
set -uo pipefail
cd "$(dirname "$0")/../.."
repo=$PWD
source scripts/tests/lib-asserts.sh

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# --- el entorno de mentira -------------------------------------------------
mkdir -p "$tmp/repo/scripts/lib" "$tmp/bin"
cp scripts/resumen-diario.sh "$tmp/repo/scripts/"
sed -e "s#^readonly ARANDANO_CONF=.*#readonly ARANDANO_CONF=$tmp/backup.env#" \
    -e "s#^readonly ARANDANO_PROD_ENV=.*#readonly ARANDANO_PROD_ENV=$tmp/prod.env#" \
    scripts/lib/backup-comun.sh > "$tmp/repo/scripts/lib/backup-comun.sh"
# El lock vive en /var/lock: en el test, uno propio.
sed -i "s#/var/lock/arandano-resumen-diario.lock#$tmp/lock#" "$tmp/repo/scripts/resumen-diario.sh"

cat > "$tmp/bin/docker" <<DOCKER
#!/usr/bin/env bash
if [[ "\$1 \$2" == "image inspect" ]]; then exit 0; fi
printf '%s\n' "\$*" >> "$tmp/docker.log"
exit "\${DOCKER_SALE:-0}"
DOCKER
cat > "$tmp/bin/curl" <<CURL
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$tmp/curl.log"
CURL
chmod +x "$tmp/bin/docker" "$tmp/bin/curl"

escribir_env_ok() {
  printf 'IMAGE_TAG=abc1234\nMIGRATE_DATABASE_URL=postgres://o@postgres/db\nDATABASE_URL=postgres://a@postgres/db\nKNOCK_API_KEY=sk_live_x\n' > "$tmp/prod.env"
  printf 'ARANDANO_DMS_RESUMEN_URL=https://hc.test/resumen\n' > "$tmp/backup.env"
}
# Corre el wrapper con los dobles; deja el código en $codigo y la salida en $tmp/salida.
correr() {
  : > "$tmp/docker.log"; : > "$tmp/curl.log"
  PATH="$tmp/bin:$PATH" bash "$tmp/repo/scripts/resumen-diario.sh" "$@" > "$tmp/salida" 2>&1
  codigo=$?
}

printf '\n\033[1mel wrapper, de punta a punta\033[0m\n'
escribir_env_ok
correr
check_eq "sin flags, con todo en orden, sale 0" "0" "$codigo"
check_eq "sin flags pinga el dead man's switch" "1" "$(grep -c 'https://hc.test/resumen' "$tmp/curl.log")"
check_true "corre el .mts con tsx adentro de la imagen del SHA de prod" \
  grep -q 'arandano-migrate:abc1234 tsx scripts/resumen-diario.mts$' "$tmp/docker.log"

correr --subdominio=canario --a=yo@ejemplo.test --aunque-sea-cero
check_eq "con flags sale 0" "0" "$codigo"
check_true "los flags llegan al .mts" \
  grep -q 'resumen-diario.mts --subdominio=canario --a=yo@ejemplo.test --aunque-sea-cero$' "$tmp/docker.log"
check_eq "con flags (corrida a mano) no pinga el DMS" "0" "$(wc -l < "$tmp/curl.log")"

DOCKER_SALE=1 correr
check_eq "si el .mts falla, sale ≠ 0" "1" "$([[ $codigo -ne 0 ]] && echo 1 || echo 0)"
check_eq "si el .mts falla no pinga el DMS" "0" "$(wc -l < "$tmp/curl.log")"

printf '\n\033[1mlo que se niega a correr\033[0m\n'
escribir_env_ok
grep -v '^KNOCK_API_KEY=' "$tmp/prod.env" > "$tmp/sin" && mv "$tmp/sin" "$tmp/prod.env"
correr
check_eq "sin KNOCK_API_KEY en el .env de prod no corre" "1" "$([[ $codigo -ne 0 ]] && echo 1 || echo 0)"
check_true "y lo dice, con el nombre de la variable" grep -q 'KNOCK_API_KEY' "$tmp/salida"
check_eq "y no llegó a docker run" "0" "$(wc -l < "$tmp/docker.log")"

escribir_env_ok
sed -i 's#^KNOCK_API_KEY=.*#KNOCK_API_KEY="sk_live_x"#' "$tmp/prod.env"
correr
check_eq "KNOCK_API_KEY entre comillas se rechaza" "1" "$([[ $codigo -ne 0 ]] && echo 1 || echo 0)"
check_true "y dice que son las comillas" grep -q 'comillas' "$tmp/salida"
check_eq "y no llegó a docker run" "0" "$(wc -l < "$tmp/docker.log")"

escribir_env_ok
printf 'OTRA=1\n' > "$tmp/backup.env"
correr
check_eq "sin ARANDANO_DMS_RESUMEN_URL no corre" "1" "$([[ $codigo -ne 0 ]] && echo 1 || echo 0)"
check_true "y lo dice" grep -q 'ARANDANO_DMS_RESUMEN_URL' "$tmp/salida"
check_eq "y no llegó a docker run" "0" "$(wc -l < "$tmp/docker.log")"

printf '\n\033[1mel timer en setup-host.sh\033[0m\n'
fuente=$(cat "$repo/scripts/setup-host.sh")
check_true "instala el service y el timer" \
  grep -q 'arandano-resumen-diario.service' <<<"$fuente"
check_true "el service corre el wrapper del repo" \
  grep -q '^ExecStart=/root/arandano/scripts/resumen-diario.sh$' <<<"$fuente"
check_true "el timer corre a las 00:00 UTC" \
  grep -q '^OnCalendar=\*-\*-\* 00:00:00 UTC$' <<<"$fuente"
# Persistent=true es seguro porque diaCerrado devuelve null entre 06:00 y 21:00
# ART: una corrida tardía de más de unas horas no manda un día a medio hacer.
check_true "el bloque del timer de resumen lleva Persistent=true" \
  grep -Pzq 'OnCalendar=\*-\*-\* 00:00:00 UTC\nPersistent=true\n' <<<"$fuente"
check_true "se habilita con --now" \
  grep -q 'systemctl enable --now arandano-resumen-diario.timer' <<<"$fuente"
check_true "setup-host.sh lo llama" \
  grep -q '^setup_resumen_timer$' <<<"$fuente"

printf '\n%d ok, %d fallan\n' "$PASS" "$FAIL"
[[ "$FAIL" -eq 0 ]]
