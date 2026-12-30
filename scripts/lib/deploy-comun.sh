#!/usr/bin/env bash
# Lógica de decisión compartida entre deploy.sh y rollback.sh.
#
# Casi todas son funciones PURAS: reciben strings, devuelven strings o un código
# de salida, y no tocan Docker, la red, git ni el disco. Eso es lo que permite
# que scripts/tests/test-deploy-comun.sh corra en milisegundos, y por lo tanto
# que nadie tenga excusa para saltearlo.
#
# Las tres del healthcheck —token_salud, extraer_ca_caddy y consultar_salud—
# son la excepción y sí tocan disco, Docker y red. Viven acá igual porque el
# motivo por el que este archivo existe pesa más que la regla: deploy.sh y
# rollback.sh tienen que hablar EXACTAMENTE el mismo dialecto al consultar el
# healthcheck, y una copia en cada script es exactamente cómo se desincronizan
# (mismo argumento que mensaje_de_tag / imagen_de_tag, abajo). El costo es que
# esas tres no tienen test unitario; se ejercitan en cada deploy.
#
# exigir_commit_en_main es la otra excepción: habla con git y con origin. Tiene
# sus tests aparte, contra repos temporales (test-deploy-main.sh).
#
# mensaje_de_tag e imagen_de_tag son INVERSAS y viven juntas a propósito:
# deploy.sh escribe el mensaje del tag y rollback.sh lo lee. Separarlas en dos
# archivos es exactamente cómo se desincronizan, y el modo de falla sería que
# el rollback manual no encuentre a dónde volver — descubierto justo el día que
# hace falta.
#
# Este archivo sólo define funciones. No ejecuta nada al sourcearse.

log()   { printf '%s  %s\n' "$(date -u +%H:%M:%S)" "$*"; }
error() { printf '%s  ERROR: %s\n' "$(date -u +%H:%M:%S)" "$*" >&2; }

# La próxima versión, derivada del último tag. Con el tag vacío devuelve
# v1.0.0: ese es el primer deploy, y el caso vive acá y no en el llamador
# justamente para que tenga test.
#
# MAJOR se queda en 1 por decisión de producto (CLAUDE.md): esto es un SaaS sin
# API pública. Un tag v2.x.y es señal de que algo lo escribió a mano, así que se
# rechaza en vez de interpretarse.
proxima_version() {
  local ultimo="${1:-}" tipo="${2:-}"

  case "$tipo" in
    minor|patch) ;;
    *) error "tipo de versión inválido: '${tipo}' (válidos: minor, patch)"; return 1 ;;
  esac

  if [[ -z "$ultimo" ]]; then
    printf 'v1.0.0\n'
    return 0
  fi

  if [[ ! "$ultimo" =~ ^v1\.([0-9]+)\.([0-9]+)$ ]]; then
    error "tag con formato inesperado: '${ultimo}' (se espera v1.MINOR.PATCH)"
    return 1
  fi

  local minor="${BASH_REMATCH[1]}" patch="${BASH_REMATCH[2]}"
  # $((...)) y no concatenación de strings: v1.0.9 + patch es v1.0.10.
  if [[ "$tipo" == minor ]]; then
    printf 'v1.%d.0\n' "$((minor + 1))"
  else
    printf 'v1.%d.%d\n' "$minor" "$((patch + 1))"
  fi
}

# ¿El SQL trae algo que rompa el rollback? Exit 0 si SÍ encontró (y lo imprime),
# exit 1 si está limpio. Es la convención de grep, no la de un booleano: en bash
# "encontré" y "todo bien" no pueden ser el mismo 0.
#
# El criterio no es "destruye datos" sino "el código ANTERIOR deja de funcionar
# contra este schema" (la lista de patrones es una implementación de ESE
# criterio, no el criterio en sí — si aparece un caso nuevo que lo cumple, el
# patrón que falta se agrega, no se discute el criterio). Por eso entran los
# renames, que no borran nada: el rollback revierte la imagen y no la base, así
# que una columna renombrada deja a la imagen vieja consultando algo que ya no
# existe. Por la misma razón entra SET NOT NULL: Prisma lo emite cada vez que
# un campo opcional pasa a requerido, y la imagen vieja sigue insertando filas
# sin esa columna — el caso más común de todos, y el que más duele si se
# escapa.
#
# Hay UNA excepción a ese criterio, marcada como tal en la lista: DISABLE ROW
# LEVEL SECURITY entra por aislamiento entre tenants, no por rollback. Ver el
# comentario en el patrón.
#
# TODO el análisis pasa por UN solo programa de perl, y eso es a propósito. La
# versión anterior encadenaba etapas —perl, sed, tr, y después grep y wc— y
# cada etapa era una manera distinta de fallar ABIERTO: si una no corría, el
# texto llegaba vacío o el `grep` devolvía 127 y la migración se leía como
# aditiva. En esta máquina eso no es teórico: el build corre dentro de un slice
# de 2 GiB sobre una caja de 7.6 GB (ver CLAUDE.md) y un
# `fork: Cannot allocate memory` produce exactamente eso. Se le fueron
# poniendo guards de a uno y cada guard tapaba una etapa y dejaba la de al
# lado; con una sola etapa hay un solo exit code que mirar, y todo lo que no
# sea una respuesta explícita del analizador frena el deploy.
#
# Qué queda afuera, dicho sin redondear:
#
#   - Para BUSCAR (etapa 3) el contenido de los literales y de los cuerpos $$
#     se conserva tal cual, así que un texto que MENCIONA un DROP frena el
#     deploy. Es un falso positivo y es a propósito: alguien mira y sigue de
#     largo en un minuto.
#   - Para DEJAR PASAR (el emparejamiento de constraints de la etapa 2) ese
#     mismo texto NO cuenta, porque si contara alcanzaría con mencionar un
#     "ADD CONSTRAINT" adentro de un string para desarmar el chequeo. Esa
#     asimetría es deliberada; está explicada en la etapa 2.
#   - Un `\'` adentro de un literal sin prefijo E, y cualquier SQL que deje sin
#     cerrar un literal, un comentario de bloque o un $$, se tratan como no
#     analizables y frenan. También falsos positivos, y los dos últimos son SQL
#     inválido que no iba a aplicar igual.
#   - Lo que esta función NO decide es si la LISTA de patrones está completa.
#     La familia DROP POLICY / DROP FUNCTION / DROP TRIGGER / DROP SEQUENCE no
#     está y no va a disparar. En el caso de las policies es una decisión
#     tomada y no un olvido: recrear una policy (DROP + CREATE del mismo
#     nombre) es su forma normal, pero TODAS las policies de este repo se
#     llaman `tenant_aislamiento`, así que un emparejamiento por nombre —el
#     mismo truco que usan las constraints— dejaría pasar un DROP POLICY sobre
#     "clientes" emparejado con un CREATE POLICY sobre "articulos", y perder el
#     aislamiento de "clientes" en silencio. Un emparejamiento que además mire
#     la tabla es otro trabajo, no un patrón más en la lista.
#
# O sea: todo lo que el analizador no ENTIENDE cae del lado de frenar. Pero "no
# entender" y "no cubrir" son cosas distintas, y hay tres formas de que algo
# peligroso pase — leer la lista de patrones sólo muestra la primera:
#
#   1. Un patrón que falta en la lista de la etapa 3. Ésa sí se ve leyendo la
#      lista, y se arregla agregándolo.
#   2. El emparejamiento de constraints de la etapa 2, que empareja SÓLO por
#      nombre: no mira la tabla ni la definición. Un DROP CONSTRAINT "x" sobre
#      una tabla emparejado con un ADD CONSTRAINT "x" sobre OTRA, o con uno que
#      la recrea con otra definición, se lee aditivo. En este repo el riesgo es
#      chico porque Prisma nombra las constraints con la tabla adentro
#      (`posts_authorId_fkey`), pero eso es una convención de Prisma, no algo
#      que esta función verifique.
#   3. Las familias que quedaron afuera (DROP POLICY / FUNCTION / TRIGGER /
#      SEQUENCE, ver el punto de arriba). En el caso de las policies es una
#      decisión tomada y no un olvido, y tampoco se arregla sumando el patrón:
#      hace falta el emparejamiento que además mire la tabla.
#
# Antes de concluir que alcanza con sumar un patrón, conviene descartar que el
# caso no sea uno de los otros dos: ésos no se arreglan con un patrón más.
migracion_destructiva() {
  local sql="${1:-}"

  # El programa se lee con el builtin `read` y no con `$(cat <<...)`: la
  # función cuyo trabajo es no depender de binarios externos no debería sumar
  # uno para cargarse a sí misma. `read -d ''` sale 1 al llegar al fin del
  # heredoc sin encontrar un NUL, dejando la variable completa: el `|| true`
  # es esa mecánica y no un error tapado.
  local programa
  IFS= read -r -d '' programa <<'PERL' || true
use strict;
use warnings;

# Convención de salida: 0 = destructiva (y el motivo por stdout), 3 = limpia.
# Cualquier otro código es "el analizador no corrió", y del lado de bash eso
# frena el deploy. El 3 no es capricho: si "limpia" fuera 1, un perl que aborta
# por su cuenta (die, programa vacío, out of memory) también saldría con un
# código bajo y se leería como "no encontré nada".
sub no_analizable {
  print "SQL no analizable: $_[0]\n";
  exit 0;
}

my $sql = do { local $/; <STDIN> };
$sql = '' unless defined $sql;

# Etapa 1: sacar los comentarios sabiendo dónde empieza y termina cada literal.
# Un `--` adentro de un string NO abre un comentario, y esa distinción es todo
# el punto: sin ella el `--` se come el resto de la línea y con él cualquier
# DROP que viniera después. Prisma nunca escribe un `--` adentro de un literal,
# pero una migración de datos o una policy de RLS escrita a mano sí — y todo el
# aislamiento entre tenants de este proyecto son policies escritas a mano.
#
# Salen DOS textos del mismo recorrido, y la diferencia importa:
#   $limpio    conserva literales y cuerpos $$ tal cual.
#   $sin_texto los reemplaza por '' (dos comillas, no un espacio, para que el
#              blanqueo no pueda pegar dos tokens y fabricar una frase que no
#              estaba).
# La etapa 3 busca sobre $limpio, así que un texto que MENCIONA un DROP frena
# el deploy — falso positivo a propósito. La etapa 2 usa $sin_texto para el
# lado que DEJA PASAR (ver ahí abajo por qué sólo para ese lado).
my $limpio = '';
my $sin_texto = '';
my $n = length $sql;
my $i = 0;

while ($i < $n) {
  my $c  = substr($sql, $i, 1);
  my $c2 = substr($sql, $i, 2);

  # Comentario de bloque. En Postgres anidan, así que se cuenta profundidad.
  if ($c2 eq '/*') {
    my $prof = 1;
    $i += 2;
    while ($i < $n && $prof > 0) {
      my $t = substr($sql, $i, 2);
      if    ($t eq '/*') { $prof++; $i += 2; }
      elsif ($t eq '*/') { $prof--; $i += 2; }
      else               { $i++; }
    }
    no_analizable("comentario de bloque sin cerrar") if $prof > 0;
    $limpio .= ' ';
    $sin_texto .= ' ';
    next;
  }

  # Comentario de línea.
  if ($c2 eq '--') {
    $i += 2;
    $i++ while ($i < $n && substr($sql, $i, 1) ne "\n");
    $limpio .= ' ';
    $sin_texto .= ' ';
    next;
  }

  # Literal de string. Se conserva TAL CUAL, no se blanquea: si adentro dice
  # DROP TABLE preferimos frenar de más y que alguien lo mire, antes que borrar
  # texto y quedarnos sin ver lo que sí era código.
  if ($c eq "'") {
    # Sólo un literal con prefijo E interpreta el backslash como escape. Los
    # demás terminan en la primera comilla que no venga duplicada.
    my $escapes = ($i > 0
                   && substr($sql, $i - 1, 1) =~ /[Ee]/
                   && ($i < 2 || substr($sql, $i - 2, 1) !~ /[A-Za-z0-9_]/)) ? 1 : 0;
    my $j = $i + 1;
    my $cerrado = 0;
    while ($j < $n) {
      my $d = substr($sql, $j, 1);
      if ($escapes && $d eq "\\") { $j += 2; next; }
      # Un backslash pegado a una comilla en un literal SIN prefijo E es
      # ambiguo: sólo escapa si el servidor corre con
      # standard_conforming_strings en off, que dejó de ser el default en la
      # 9.1. No se adivina de qué lado está: no saber dónde termina el literal
      # es no saber qué es código, y eso frena el deploy.
      no_analizable("literal con \\' sin prefijo E (ambiguo)")
        if !$escapes && $d eq "\\" && substr($sql, $j + 1, 1) eq "'";
      if ($d eq "'") {
        if (substr($sql, $j + 1, 1) eq "'") { $j += 2; next; }
        $j++;
        $cerrado = 1;
        last;
      }
      $j++;
    }
    no_analizable("literal de string sin cerrar") unless $cerrado;
    $limpio .= substr($sql, $i, $j - $i);
    $sin_texto .= "''";
    $i = $j;
    next;
  }

  # Identificador entre comillas dobles. Se conserva porque los patrones lo
  # necesitan: ALTER COLUMN "x" TYPE se ancla justo ahí.
  if ($c eq '"') {
    my $j = $i + 1;
    my $cerrado = 0;
    while ($j < $n) {
      my $d = substr($sql, $j, 1);
      if ($d eq '"') {
        if (substr($sql, $j + 1, 1) eq '"') { $j += 2; next; }
        $j++;
        $cerrado = 1;
        last;
      }
      $j++;
    }
    no_analizable("identificador entre comillas sin cerrar") unless $cerrado;
    # El identificador va IGUAL en los dos: es el nombre de la constraint que la
    # etapa 2 tiene que poder leer.
    $limpio .= substr($sql, $i, $j - $i);
    $sin_texto .= substr($sql, $i, $j - $i);
    $i = $j;
    next;
  }

  # Dollar quoting ($$ ... $$ / $tag$ ... $tag$): el cuerpo de una función
  # plpgsql, que es como se escriben los triggers a mano. Se conserva como
  # código —adentro puede haber un DROP de verdad— y lo que importa acá es
  # reconocer dónde termina para no desincronizarse con el resto del archivo.
  if ($c eq '$' && substr($sql, $i) =~ /^(\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$)/) {
    my $tag = $1;
    my $fin = index($sql, $tag, $i + length($tag));
    no_analizable("bloque \$\$ sin cerrar") if $fin < 0;
    my $hasta = $fin + length($tag);
    $limpio .= substr($sql, $i, $hasta - $i);
    $sin_texto .= "''";
    $i = $hasta;
    next;
  }

  $limpio .= $c;
  $sin_texto .= $c;
  $i++;
}

$limpio =~ s/\s+/ /g;
$sin_texto =~ s/\s+/ /g;

# Etapa 2: un DROP CONSTRAINT emparejado con un ADD CONSTRAINT del MISMO nombre
# no es destructivo. Es lo que Prisma emite para cualquier cambio de relación
# (agregar onDelete: Cascade, volver opcional una FK): recrea la constraint, no
# la elimina, y el código anterior no depende de que exista entre un statement
# y el otro. Bloquearlo es justo el falso positivo que enseña a saltear el
# gate.
#
# Los dos lados NO leen el mismo texto, y es lo único que evita que un texto
# cualquiera desarme el gate:
#
#   - Los DROP se cuentan sobre $limpio (con literales y cuerpos $$ tal cual).
#     Ese lado sólo puede EXIGIR más emparejamientos, así que conservar el
#     texto sólo hace frenar de más. Y no perdemos el caso real de un DROP
#     CONSTRAINT adentro de un cuerpo $$, que sí es DDL que se va a ejecutar.
#   - Los ADD se leen de $sin_texto (literales y cuerpos $$ blanqueados). Ese
#     lado DEJA PASAR, así que su evidencia tiene que ser DDL de verdad y no
#     texto: un INSERT a una tabla de auditoría de DDL que guarde el string
#     'ALTER TABLE ... ADD CONSTRAINT "x" ...', o un EXECUTE adentro de una
#     función, alcanzaba para emparejar un DROP CONSTRAINT "x" real y que la
#     migración se leyera aditiva.
my @dropeadas = $limpio =~ /DROP[[:space:]]+CONSTRAINT[[:space:]]+"([^"]+)"/gi;
my $drops = () = $limpio =~ /DROP[[:space:]]+CONSTRAINT/gi;
# Un DROP CONSTRAINT cuyo nombre no se puede leer entre comillas no se puede
# emparejar. Prisma siempre cita identificadores; algo escrito a mano podría no
# hacerlo, y no poder verificar es motivo para frenar, no para seguir.
if ($drops > scalar @dropeadas) {
  print "DROP CONSTRAINT sin nombre entre comillas (no se puede verificar el emparejamiento)\n";
  exit 0;
}
if (@dropeadas) {
  my %agregadas = map { $_ => 1 } ($sin_texto =~ /ADD[[:space:]]+CONSTRAINT[[:space:]]+"([^"]+)"/gi);
  for my $nombre (@dropeadas) {
    next if $agregadas{$nombre};
    print "DROP CONSTRAINT \"$nombre\" sin ADD CONSTRAINT correspondiente\n";
    exit 0;
  }
}

# Etapa 3: los patrones, sobre el texto ya limpio y con los espacios plegados.
for my $patron (
  'DROP[[:space:]]+COLUMN',
  'DROP[[:space:]]+TABLE',
  'DROP[[:space:]]+SCHEMA',
  'DROP[[:space:]]+TYPE',
  'DROP[[:space:]]+INDEX',
  'DROP[[:space:]]+VIEW',
  'DROP[[:space:]]+DEFAULT',
  '\bTRUNCATE\b',
  'RENAME[[:space:]]+TO',
  'RENAME[[:space:]]+COLUMN',
  'RENAME[[:space:]]+VALUE',
  'SET[[:space:]]+NOT[[:space:]]+NULL',
  # Las dos grafías que Prisma emite de verdad para un cambio de tipo:
  # "SET DATA TYPE" para el caso común, y "TYPE" a secas adentro del bloque que
  # recrea un enum angostado. Anclado a las comillas del identificador para que
  # no matchee ni CREATE TYPE ni ALTER TYPE ... ADD VALUE.
  'ALTER[[:space:]]+COLUMN[[:space:]]+"[^"]+"[[:space:]]+(SET[[:space:]]+DATA[[:space:]]+)?TYPE[[:space:]]',
  # Este último NO responde al mismo criterio que los doce de arriba, y hay que
  # decirlo o el próximo lector lo va a leer como incoherente con el header y
  # lo va a sacar. Los otros son seguridad de ROLLBACK: el código anterior deja
  # de funcionar contra el schema nuevo. Éste es AISLAMIENTO: el código
  # anterior sigue funcionando perfecto, y justamente por eso devuelve filas de
  # OTROS tenants. Apaga el RLS de una tabla sin que aparezca un DROP en ningún
  # lado, y a diferencia de una policy recreada no tiene forma legítima
  # recurrente, así que no necesita emparejamiento ni arriesga falsos
  # positivos. ENABLE no matchea: la migración inicial está llena de ENABLE.
  #
  # Es un backstop barato, no la defensa real. La defensa real es el check de
  # query filtrada por tenant en el healthcheck, que CLAUDE.md tiene como
  # bloqueante #1 antes del primer tenant.
  'DISABLE[[:space:]]+ROW[[:space:]]+LEVEL[[:space:]]+SECURITY',
) {
  if ($limpio =~ /$patron/i) {
    print "$patron\n";
    exit 0;
  }
}

exit 3;
PERL

  # Dos detalles que parecen de estilo y no lo son:
  #
  #   - Sin `local motivo=$(...)`: `local` es un comando y pisa el $? del
  #     substitution, que es justo lo único que se mira acá.
  #   - Con `|| rc=$?` y no con `rc=$?` en la línea siguiente: si el script que
  #     sourcea esta lib corre con `set -e` (deploy.sh lo va a hacer) y llama a
  #     esta función suelta, una asignación que sale distinto de 0 aborta el
  #     script ahí mismo, sin el mensaje y sin el `return 0` de fallar cerrado.
  #     El `||` la vuelve un comando compuesto y errexit la deja pasar.
  local motivo rc=0
  motivo=$(printf '%s' "$sql" | perl -e "$programa") || rc=$?

  case "$rc" in
    0)
      # Destructiva SIEMPRE viene con motivo. Un 0 mudo no es una respuesta:
      # es lo que devolvería un `perl -e ""`, o sea el heredoc llegando vacío.
      if [[ -z "$motivo" ]]; then
        error "migracion_destructiva: el analizador salió 0 sin decir por qué; fallando cerrado"
        printf 'analizador incoherente (salió 0 sin motivo)\n'
        return 0
      fi
      printf '%s\n' "$motivo"
      return 0
      ;;
    3)
      return 1
      ;;
    *)
      # Todo lo que no sea 0 ó 3: perl ausente del PATH (127), un fork que no
      # entró en memoria, un die. No sabemos qué trae la migración, y no saber
      # es motivo para frenar.
      error "migracion_destructiva: el analizador no corrió (perl salió ${rc}); fallando cerrado"
      printf 'analizador de migraciones roto (perl salió %s)\n' "$rc"
      return 0
      ;;
  esac
}

# El cuerpo del tag anotado. Lleva lo que el SHA no dice: qué imagen se promovió
# y qué migraciones corrieron en ese deploy. Es lo primero que alguien quiere
# leer a las 11 de la noche.
mensaje_de_tag() {
  local sha="${1:-}" migraciones="${2:-}"
  [[ -n "$sha" ]] || { error "mensaje_de_tag necesita un sha"; return 1; }
  [[ -n "$migraciones" ]] || migraciones="(ninguna)"
  printf 'imagen: arandano-app:%s\nmigraciones: %s\n' "$sha" "$migraciones"
}

# Qué compose del repo le corresponde a cada objetivo.
#
# Existe para que el paso 3 pueda comparar el compose que el objetivo CORRE
# (`/srv/arandano/<objetivo>/docker-compose.yml`, copiado a mano) contra el que
# el repo DECLARA. Hasta el 2026-09-01 el gate sólo comparaba el Caddyfile, y
# el compose era la otra mitad de la configuración de producción que se copia a
# mano. No estaba del todo a ciegas: `verify-infra.sh env` ya lo comparaba — pero
# ese script no lo ejecuta nada solo, que es la misma nota que CLAUDE.md ya tenía
# escrita para el Caddyfile. Un detector que hay que acordarse de correr no es un
# gate.
#
# LO QUE COSTÓ ESE AGUJERO, para que nadie lo saque por parecer redundante: el
# ciclo del bot de WhatsApp declaró `BOT_HABILITADO_EN: wafflespro` en el
# `environment:` versionado de docker/compose.prod.yml, y el archivo nunca se
# copió — producción corría 112 líneas contra las 140 del repo. Como esa
# variable falla ABIERTO a propósito (ver lib/bot/habilitado.ts), el efecto no
# fue que el bot desapareciera sino lo contrario: quedó habilitado en TODOS los
# locales, que es exactamente lo que el gate de rollout existía para impedir. El
# deploy reportó 18/18 en verde. Y el `WHATSAPP_CONTACTO` de un ciclo anterior
# tampoco había llegado, así que la deriva no era de un día.
compose_del_repo() {
  local objetivo="${1:-}"
  case "$objetivo" in
    prod)   printf 'docker/compose.prod.yml\n' ;;
    ensayo) printf 'docker/compose.ensayo.yml\n' ;;
    *)      error "compose_del_repo: objetivo desconocido: '${objetivo}'"; return 1 ;;
  esac
}

# Que a producción no llegue un commit que no está en el main de origin.
#
# POR QUÉ EXISTE: v1.45.0 se publicó con 77 commits que main no tenía. Todo lo
# que se empezó después salió de una base vieja, y el deploy siguiente desde ese
# main habría sacado de producción cosas ya publicadas, como /registro.
#
# Uso: exigir_commit_en_main <objetivo> <saltear: true|false> <commit>
#   0  está en main, o no se exige (ensayo, salto de emergencia)
#   1  main no lo contiene
#   2  no se pudo comprobar (red, credenciales, clon superficial)
# El 1 y el 2 abortan igual, pero se arreglan distinto: por eso van separados.
exigir_commit_en_main() {
  local objetivo="${1:-}" saltear="${2:-}" commit="${3:-}" salida rc faltan

  # Sólo prod. Ensayo no publica ni tagea, y existe para probar ramas antes de
  # mergearlas: exigirle main le sacaría el uso.
  if [[ "$objetivo" != prod ]]; then
    log "  objetivo=$objetivo: no se exige que el commit esté en main"
    return 0
  fi

  # Sin consultar origin: que GitHub esté caído es una de las emergencias.
  if [[ "$saltear" == true ]]; then
    error "AVISO: --permitir-fuera-de-main — se publica $commit SIN comprobar que esté en main"
    return 0
  fi

  if [[ "$(git rev-parse --is-shallow-repository 2>/dev/null)" != false ]]; then
    error "no se pudo comprobar si $commit está en main: este clon es superficial (shallow) o no es un repo de git"
    error "para completarlo: git fetch --unshallow origin"
    return 2
  fi

  # Se trae el main de ahora: el origin/main guardado puede estar viejo. El
  # refspec va explícito para no depender de la configuración del clon, y
  # --no-tags para no cambiar de qué tag se deriva la próxima versión.
  # GIT_TERMINAL_PROMPT=0 y timeout: sin credenciales o sin red tiene que
  # fallar, no quedarse esperando.
  rc=0
  salida=$(GIT_TERMINAL_PROMPT=0 timeout 60 git fetch --quiet --no-tags origin \
             '+refs/heads/main:refs/remotes/origin/main' 2>&1 </dev/null) || rc=$?
  if [[ "$rc" -ne 0 ]]; then
    [[ "$rc" -eq 124 ]] && salida="git fetch no terminó en 60s"
    error "no se pudo comprobar si $commit está en main: falló la consulta a origin (exit $rc)"
    printf '%s\n' "$salida" >&2
    error "no quiere decir que main esté atrasado: revisar la red y las credenciales de git, y reintentar"
    return 2
  fi

  rc=0
  salida=$(git merge-base --is-ancestor "$commit" refs/remotes/origin/main 2>&1) || rc=$?
  case "$rc" in
    0) log "  $commit está en el main de origin"; return 0 ;;
    1) ;;
    *)
      error "no se pudo comprobar si $commit está en main (git merge-base salió $rc)"
      printf '%s\n' "$salida" >&2
      return 2
      ;;
  esac

  faltan=$(git rev-list --count "refs/remotes/origin/main..$commit") || faltan="?"
  error "$commit no está en el main de origin: a main le faltan $faltan commit(s) de esta versión"
  error "para resolverlo: pushear la rama, mergear su pull request a main, y deployar desde main actualizado (git checkout main && git pull --ff-only)"
  error "sólo en una emergencia: --permitir-fuera-de-main"
  return 1
}

# La inversa de mensaje_de_tag: de dónde saca rollback.sh a qué imagen volver.
imagen_de_tag() {
  local mensaje="${1:-}" sha
  sha=$(printf '%s\n' "$mensaje" \
        | sed -nE 's|^imagen: arandano-app:([0-9a-f]+)[[:space:]]*$|\1|p' \
        | head -1)
  if [[ -z "$sha" ]]; then
    error "el mensaje del tag no tiene una línea 'imagen: arandano-app:<sha>'"
    return 1
  fi
  printf '%s\n' "$sha"
}

# Sano es: status ok, AL MENOS un check, y NINGÚN check en false.
#
# Los tres a la vez, y no sólo el status: un `status: ok` con un check caído
# dejaría pasar un deploy con la app conectada como superusuario, que es
# exactamente lo que el check `rol` existe para atrapar. Y cero checks no es
# salud, es ausencia de evidencia.
health_ok() {
  local json="${1:-}"
  printf '%s' "$json" | jq -e '
    .status == "ok"
    and (.checks | length) > 0
    and ([.checks[] | select(.ok != true)] | length) == 0
  ' >/dev/null 2>&1
}

# El SHA que la app dice estar corriendo. deploy.sh lo compara contra el tag que
# promovió: sin eso, un healthcheck en 200 desde el contenedor VIEJO se lee como
# deploy exitoso.
sha_del_health() {
  local json="${1:-}" sha
  sha=$(printf '%s' "$json" | jq -re '.info.sha // empty' 2>/dev/null) || true
  if [[ -z "$sha" ]]; then
    error "el healthcheck no reportó info.sha"
    return 1
  fi
  printf '%s\n' "$sha"
}

# El token del objetivo, leído de su .env.
#
# En un subshell a propósito: ese archivo también tiene las credenciales de la
# base, y sourcearlo en el proceso principal las dejaría en el entorno de todo
# lo que el script ejecute después.
token_salud() {
  local dir="$1" token
  token=$(
    set -a
    # shellcheck disable=SC1091
    . "$dir/.env" 2>/dev/null || true
    set +a
    printf '%s' "${ARANDANO_SALUD_TOKEN:-}"
  )
  if [[ -z "$token" ]]; then
    error "falta ARANDANO_SALUD_TOKEN en $dir/.env — sin él el healthcheck responde anónimo, sin checks ni sha, y el gate lo rechaza"
    return 1
  fi
  printf '%s' "$token"
}

# Si BETTER_AUTH_SECRET está definida y no vacía en el .env del objetivo.
#
# Sin esta variable, Better Auth tira error al construir cualquier instancia
# por tenant (lib/auth/para-tenant.ts) — o sea que TODAS las páginas de
# tenant dan 500 en producción — y nada más del gate lo detecta: el
# healthcheck mira Postgres, el rol de conexión y el tenant canario, no
# autenticación; los smoke tests corren contra `arandano-stage`, que lleva el
# secreto INLINE en su compose (efímero, no en un `.env`), así que nunca
# ejercitan el camino de "falta en el .env real". Un deploy así promovería,
# tagearía y dejaría el gate en verde con el sitio roto para cualquier
# cliente.
#
# Mismo patrón que token_salud (arriba): subshell para no filtrar las
# credenciales de la base del `.env` al proceso principal, y a diferencia de
# esa función, ésta sólo informa presencia/ausencia — deploy.sh no necesita
# el VALOR del secreto en ningún momento, sólo que exista donde el contenedor
# lo va a leer.
secreto_auth_presente() {
  local dir="$1" secreto
  secreto=$(
    set -a
    # shellcheck disable=SC1091
    . "$dir/.env" 2>/dev/null || true
    set +a
    printf '%s' "${BETTER_AUTH_SECRET:-}"
  )
  [[ -n "$secreto" ]]
}

# Si KNOCK_API_KEY está definida y no vacía en el .env del objetivo. Mismo
# patrón que secreto_auth_presente (subshell, sólo presencia).
#
# `docker/compose.prod.yml` ya la pide con `:?`, así que sin ella prod no
# arranca; pero el primer `docker compose` contra prod del deploy es el de
# extraer_ca_caddy, que se traga el stderr, y el deploy frenaría con "no se
# pudo extraer la raíz de la CA interna de Caddy" — un mensaje que manda a
# buscar el problema en Caddy. Este chequeo va antes y dice cuál es. Sólo
# contra prod: es el único compose que la pide (dev usa la de Development,
# stage y el ensayo corren sin mail).
clave_knock_presente() {
  local dir="$1" clave
  clave=$(
    set -a
    # shellcheck disable=SC1091
    . "$dir/.env" 2>/dev/null || true
    set +a
    printf '%s' "${KNOCK_API_KEY:-}"
  )
  [[ -n "$clave" ]]
}

# La raíz de la CA interna de Caddy, del volumen del stack.
#
# Se valida el certificado en vez de usar `curl -k` porque es lo único que hace
# que el gate detecte que Caddy no logró aprovisionar el certificado — el modo
# de falla que el Caddyfile marca como indistinguible de un TLS roto del lado
# del cliente. Con -k, un deploy pasaría en verde con el sitio inaccesible para
# cualquier navegador.
extraer_ca_caddy() {
  local dir="$1" destino="$2"
  ( cd "$dir" && docker compose exec -T caddy \
      cat /data/caddy/pki/authorities/local/root.crt ) > "$destino" 2>/dev/null || true
  if [[ ! -s "$destino" ]]; then
    error "no se pudo extraer la raíz de la CA interna de Caddy desde $dir"
    return 1
  fi
}

# El cuerpo del healthcheck del objetivo, autenticado.
#
# Vive acá y no duplicada en deploy.sh y rollback.sh porque los dos tienen que
# hablar EXACTAMENTE el mismo dialecto: si uno manda el header y el otro no, el
# que no lo manda recibe la respuesta anónima —sin `checks`—, `health_ok` la
# rechaza, y un rollback que levantó perfecto reporta que no verificó.
consultar_salud() {
  local url="$1" token="$2" cacert="${3:-}"
  local args=(-sS --max-time 5 -H "X-Arandano-Salud: $token")
  [[ -n "$cacert" ]] && args+=(--cacert "$cacert")
  curl "${args[@]}" "$url/api/health" 2>/dev/null
}

# ¿El Postgres que escribió estos logs ya terminó su arranque en dos fases?
# El entrypoint de la imagen levanta un servidor TEMPORAL para correr sus
# scripts de init (crear el rol, la base), lo apaga, y recién ahí arranca el
# DEFINITIVO — y la línea "database system is ready to accept connections"
# aparece una vez por cada uno. `pg_isready` (y por lo tanto el healthcheck de
# `docker compose ... --wait`) puede responder OK contra el servidor TEMPORAL,
# así que confiar en la primera aparición deja una ventana real donde una
# conexión nueva se cae con "Connection refused" o "the database system is
# starting up" aunque compose ya haya marcado el contenedor healthy —
# reproducido en la práctica contra arandano-stage (ver task-8-report.md).
# Contar hasta la SEGUNDA aparición es la señal inequívoca: mismo criterio que
# ya usa a mano el paso 3 de deploy.sh (shadow database) y
# test/postgres-efimero.ts.
#
# Pura: recibe el texto de `docker logs` ya leído, no lo lee ella misma — eso
# es lo que la hace testeable sin Docker. El llamador (deploy.sh) es quien
# hace `docker logs` en un loop acotado y decide cuándo rendirse.
postgres_definitivo_listo() {
  local logs="${1:-}" n
  n=$(printf '%s' "$logs" | grep -c 'database system is ready to accept connections' || true)
  [[ "$n" -ge 2 ]]
}

# ¿`prisma migrate status` dice que el objetivo tiene migraciones pendientes,
# está al día, o algo raro? Devuelve por stdout una de tres palabras:
# `pendiente`, `al_dia` o `inseguro` — nunca falla, así que el llamador nunca
# necesita un `case` con una rama por defecto propia: la dirección segura
# ("no sé qué es esto, frenar") es una propiedad de ESTA función, no de quien
# la invoca.
#
# El paso 10 de deploy.sh vivía con esta lógica inline hasta que una revisión
# señaló que era la única decisión del gate sin test — anclada a texto en
# inglés que Prisma puede reformular en cualquier upgrade, y ejercitarla de
# verdad exige Docker más una base viva, así que nadie iba a volver a correr
# la matriz de cuatro estados en el próximo upgrade. Se extrae acá para que
# el mismo test que corre en milisegundos, sin Docker, sea lo que atrapa el
# día que el texto cambie.
#
# `migrate status` sale 1 tanto para "hay migraciones pendientes" (el estado
# ESPERADO en cualquier deploy que traiga una migración nueva) como para
# "una migración quedó a medio aplicar", una credencial inválida (P1000) o un
# host inalcanzable (P1001) — verificado contra una base real con las cinco
# salidas exactas que curan los tests de este archivo (ver el reporte de esta
# tarea). El texto es la ÚNICA forma de distinguir el caso seguro del resto,
# así que se ancla al inicio de línea con `^Following migrations? have not
# yet been applied:` — singular o plural, porque Prisma dice "migration" en
# singular incluso con una sola pendiente (no es un typo de este código, es
# lo que el CLI realmente emite) — Y se exige que la MISMA salida no traiga
# también una sección "have failed": no hay evidencia de que `migrate status`
# mezcle las dos secciones en una corrida real, pero no cuesta nada no
# asumirlo — mismo criterio de "lo que no se reconoce frena" que ya usa
# `migracion_destructiva`.
veredicto_migrate_status() {
  local salida="${1:-}" rc="${2:-}"
  if [[ "$rc" == 0 ]]; then
    printf 'al_dia\n'
    return 0
  fi
  if [[ "$rc" == 1 ]] \
     && grep -qE '^Following migrations? have not yet been applied:' <<<"$salida" \
     && ! grep -qE '^Following migrations? have failed:' <<<"$salida"; then
    printf 'pendiente\n'
    return 0
  fi
  printf 'inseguro\n'
  return 0
}

# De una lista de migraciones APLICADAS en el objetivo y una lista de
# migraciones que tiene el REPO (una por línea, nombres de carpeta de
# prisma/migrations/), ¿cuáles están aplicadas pero YA NO están en el repo?
# Es la dirección que `migrate status` no mira nunca (sólo compara "¿al
# objetivo le falta algo que el repo ya tiene?", nunca al revés) — verificado
# insertando una fila real en _prisma_migrations para un nombre ausente del
# repo: `migrate status` reportó "Database schema is up to date!", exit 0,
# invisible (ver el reporte de esta tarea). El bloqueante 9 de CLAUDE.md pide
# las dos direcciones.
#
# Pura a propósito: recibe las dos listas ya leídas y no toca ni psql ni
# find — eso es trabajo de deploy.sh, que es quien puede hablarle a Docker y
# al filesystem. `comm -23` es exactamente "lo que está en la primera lista
# y no en la segunda"; `sort -u` antes normaliza duplicados y evita que
# `comm` (que exige las dos entradas ordenadas) devuelva basura si alguna de
# las dos listas llega desordenada. Los nombres que sólo están en el repo
# (el caso normal: una migración nueva, todavía sin aplicar) NO se reportan
# acá — leerlos como "sobrante" convertiría el deploy normal en un abort.
migraciones_sobrantes() {
  local aplicadas="${1:-}" repo="${2:-}"
  comm -23 <(printf '%s\n' "$aplicadas" | sed '/^$/d' | sort -u) \
           <(printf '%s\n' "$repo" | sed '/^$/d' | sort -u)
}
