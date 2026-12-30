#!/bin/sh
# Sube a PostHog los source maps del navegador y los BORRA. Corre en la etapa
# `build` del Dockerfile, después de `next build`.
#
# Son dos trabajos con garantías opuestas:
# - Subirlos es accesorio: sin API key, o con PostHog caído, se avisa y el build
#   sigue. Un deploy no puede depender de un tercero.
# - Borrarlos no: `.next/static` se sirve público, así que un .map que quede es
#   nuestro código fuente publicado. Si alguno sobrevive, el build falla.
#
# /bin/sh y no bash: la imagen es Alpine.
set -eu

DIR=${1:-.next/static}
: "${GIT_SHA:=}"

if [ -n "${HOG_PERSONAL_API_KEY:-}" ] && [ -n "${HOG_PROJECT_ID:-}" ]; then
  # `process` = inject + upload. Inject le escribe a cada chunk el id con el que
  # PostHog encuentra su map, así que tiene que ser sobre lo que se va a servir.
  if timeout 180 npx --no-install hog error-tracking process "$DIR" \
    --release-name arandano --release-version "$GIT_SHA"; then
    echo "source maps del navegador subidos ($GIT_SHA)"
  else
    echo "AVISO: no se pudieron subir los source maps; los errores del navegador de $GIT_SHA van a salir minificados" >&2
  fi
else
  echo "AVISO: sin credenciales de PostHog, no se suben los source maps del navegador" >&2
fi

find "$DIR" -name '*.map' -type f -delete
if [ -n "$(find "$DIR" -name '*.map' | head -n 1)" ]; then
  echo "ERROR: quedaron source maps en $DIR, que se sirve público" >&2
  exit 1
fi
