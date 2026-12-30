#!/usr/bin/env bash
# Tests de exigir_commit_en_main (deploy-comun.sh): que a producción no llegue
# un commit que no está en el main de origin.
#
# Aparte de test-deploy-comun.sh porque ése promete correr sin git. Acá git es
# el tema: repos temporales de verdad, con un `origin` que es un directorio
# local. Nada sale a la red ni toca el repo donde corre.
set -uo pipefail
cd "$(dirname "$0")/../.."
source scripts/lib/deploy-comun.sh
source scripts/tests/lib-asserts.sh

# Corridos desde un hook, git exporta GIT_DIR y todo lo de abajo operaría sobre
# el repo real en vez de los temporales.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

commit() { git -C "$1" commit -q --allow-empty -m "$2"; }

git init -q --bare -b main "$TMP/origin.git"
git init -q -b main "$TMP/base"
git -C "$TMP/base" remote add origin "file://$TMP/origin.git"
commit "$TMP/base" uno
commit "$TMP/base" dos
git -C "$TMP/base" push -q origin main

clonar() { git clone -q "file://$TMP/origin.git" "$TMP/$1"; }

# Deja el código en RC y la salida (las dos juntas) en SALIDA.
exigir() {
  local repo="$1"; shift
  RC=0
  SALIDA=$(cd "$TMP/$repo" && exigir_commit_en_main "$@" 2>&1) || RC=$?
}
dice()    { [[ "$SALIDA" == *"$1"* ]]; }
no_dice() { [[ "$SALIDA" != *"$1"* ]]; }

printf '\n\033[1mversión contenida en main\033[0m\n'
clonar contenida
exigir contenida prod false "$(git -C "$TMP/contenida" rev-parse --short HEAD)"
check_eq "la punta de main pasa" 0 "$RC"
exigir contenida prod false "$(git -C "$TMP/contenida" rev-parse HEAD~1)"
check_eq "un commit anterior de main pasa" 0 "$RC"

# El clon no se enteró del merge: si se mirara el origin/main guardado, un
# commit ya mergeado se rechazaría.
clonar desactualizada
commit "$TMP/desactualizada" mergeado
nuevo=$(git -C "$TMP/desactualizada" rev-parse HEAD)
git -C "$TMP/desactualizada" push -q "file://$TMP/origin.git" main
git -C "$TMP/desactualizada" update-ref refs/remotes/origin/main HEAD~1
exigir desactualizada prod false "$nuevo"
check_eq "consulta el main actual y no el guardado" 0 "$RC"

printf '\n\033[1mversión adelantada\033[0m\n'
clonar adelantada
for m in a b c; do commit "$TMP/adelantada" "$m"; done
exigir adelantada prod false "$(git -C "$TMP/adelantada" rev-parse --short HEAD)"
check_eq "aborta con 1" 1 "$RC"
check_true "dice cuántos commits faltan" dice "le faltan 3 commit(s)"
check_true "dice cómo resolverlo" dice "pull request"
check_true "no lo confunde con no poder comprobar" no_dice "no se pudo comprobar"

# Al revés que "desactualizada": origin/main guardado dice que está, pero el
# main de verdad ya no lo tiene.
git -C "$TMP/adelantada" update-ref refs/remotes/origin/main HEAD
exigir adelantada prod false HEAD
check_eq "un origin/main local adulterado no alcanza" 1 "$RC"

printf '\n\033[1mno se pudo comprobar\033[0m\n'
clonar inaccesible
git -C "$TMP/inaccesible" remote set-url origin "file://$TMP/no-existe.git"
# HEAD está en el origin/main guardado: aprobarlo con ese dato sería aprobar a
# ciegas.
exigir inaccesible prod false HEAD
check_eq "origin inaccesible aborta con 2" 2 "$RC"
check_true "dice que no se pudo comprobar" dice "no se pudo comprobar"
check_true "muestra el error de git" dice "no-existe.git"
check_true "no dice que falten commits" no_dice "le faltan"

git clone -q --depth 1 "file://$TMP/origin.git" "$TMP/superficial"
exigir superficial prod false HEAD
check_eq "clon superficial aborta con 2" 2 "$RC"
check_true "dice que no se pudo comprobar" dice "no se pudo comprobar"
check_true "dice cómo completarlo" dice "git fetch --unshallow"

exigir contenida prod false 0123456789abcdef0123456789abcdef01234567
check_eq "un commit inexistente aborta con 2" 2 "$RC"
check_true "dice que no se pudo comprobar" dice "no se pudo comprobar"

printf '\n\033[1msalto de emergencia\033[0m\n'
exigir adelantada prod true HEAD
check_eq "deja pasar una versión adelantada" 0 "$RC"
check_true "deja un aviso visible" dice "AVISO"
check_true "el aviso nombra la opción" dice "--permitir-fuera-de-main"
exigir inaccesible prod true HEAD
check_eq "deja pasar con origin caído" 0 "$RC"

printf '\n\033[1mensayo\033[0m\n'
exigir inaccesible ensayo false HEAD
check_eq "ensayo no consulta origin" 0 "$RC"
check_true "y lo dice" dice "no se exige"

printf '\n\033[1mdeploy.sh\033[0m\n'
# deploy.sh no se puede correr acá (en el servidor sería un deploy de verdad),
# así que se ata por texto: que llame al control, y antes de cualquier efecto.
linea() { grep -nF -- "$1" scripts/deploy.sh | head -1 | cut -d: -f1; }
control=$(linea 'exigir_commit_en_main "$OBJETIVO" "$FUERA_DE_MAIN" "$SHA" 9>&- || exit 1')
antes_de() { [[ -n "$control" && -n "$(linea "$1")" && "$control" -lt "$(linea "$1")" ]]; }
check_true "llama al control"              test -n "$control"
check_true "antes de la shadow database"   antes_de 'docker run -d --name "$SOMBRA"'
check_true "antes de frenar arandano-dev"  antes_de 'docker compose -f docker/compose.dev.yml down'
check_true "antes del build"               antes_de 'docker build --cgroup-parent'
check_false "rollback.sh no lo exige"      grep -q exigir_commit_en_main scripts/rollback.sh
check_true "--help documenta la opción" \
  bash -c 'bash scripts/deploy.sh --help 2>&1 | grep -q -- --permitir-fuera-de-main'

printf '\n%d ok, %d fallan\n' "$PASS" "$FAIL"
[[ "$FAIL" -eq 0 ]]
