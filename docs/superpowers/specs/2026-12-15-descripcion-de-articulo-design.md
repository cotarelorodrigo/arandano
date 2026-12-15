# Descripción de artículo — diseño

Fecha: 2026-12-15. Tamaño: cambio chico (diseño corto).

## Por qué

La primera prueba real del bot en producción (Waffles Pro, `v1.44.3`) contestó
"no encontré waffles proteicos" con el negocio entero hecho de waffles
proteicos. Sus tres artículos se llaman "Chocolate Pro x6", "Vainilla Pro x6"
y "Clasico Salado x6": ningún nombre dice "waffle" ni "proteico", y la búsqueda
del bot es un `contains` sobre nombre y SKU. Al bot le falta contexto sobre qué
es cada artículo, y el nombre corto que el dueño usa en el mostrador no lo da.

## Qué

Un campo **Descripción** por artículo, de texto libre, **pensado para el
cliente** (decisión del dueño, opción A): qué es el artículo, dicho como se lo
diría a quien pregunta. El bot lo usa para **buscar** y lo **lee** junto con
cada artículo que encuentra; el catálogo público, cuando exista, va a mostrar
el mismo texto.

- **Objetivo**: que "waffles proteicos" encuentre "Chocolate Pro x6" si su
  descripción dice "Caja de 6 waffles proteicos de chocolate".
- **No objetivo**: cambiar la búsqueda del punto de venta (`/vender`,
  `/plan-canje`). El vendedor busca por nombre y SKU, y así sigue.
- **No objetivo**: notas internas ni instrucciones por artículo. La
  descripción es información, no órdenes: el prompt ya trata así el texto del
  dueño, y un "decile que…" en una descripción no se obedece.
- **Anti-objetivo**: que la descripción sea un segundo lugar donde vive un
  precio que el sistema no controla (ver *Guarda de datos*).

## Enfoques

- **Elegido — la descripción entra en la búsqueda del bot y viaja con cada
  artículo**: es la búsqueda de hoy con un campo más, sin piezas nuevas.
- *Que el bot sólo la lea, sin buscar en ella*: descartado, no resuelve el
  caso que la motivó ("waffles proteicos" seguiría sin encontrar nada).
- *Búsqueda semántica (embeddings)*: descartado por ahora; suma
  infraestructura y un costo por artículo. Es el paso siguiente si las
  descripciones no alcanzan.

## Diseño

- **Schema**: `Articulo.descripcion String @default("")`, columna
  `descripcion`. Migración aditiva, sin backfill: un artículo sin descripción
  se comporta exactamente como hoy. Vacío y no `NULL`, como `aQueSeDedica`.
- **Tope de 500 caracteres** (decisión aprobada): alcanza para dos o tres
  oraciones; lo valida el servidor, no sólo el `maxLength` del control.
- **Formulario** (`app/(app)/inventario/formularios.tsx`): un textarea
  opcional "Descripción" en el alta y en la edición de la ficha, debajo del
  nombre, con una ayuda corta que diga para qué sirve ("Lo que es, como se lo
  dirías a un cliente. Lo usa el bot para encontrarlo"). Sigue el sistema de
  diseño de la app (tokens y controles existentes): es un campo más en un
  formulario que ya existe, no una pantalla nueva.
- **Acciones y dominio** (`app/(app)/inventario/acciones.ts`,
  `lib/inventario/articulos.ts`): `crearArticulo` y `editarArticulo` reciben y
  guardan la descripción, recortada (`trim`) y validada contra el tope.
- **Búsqueda** (`lib/ventas/buscar.ts`): sólo la rama `porPalabras`, la que
  usa únicamente el bot, suma `descripcion` a las condiciones de cada palabra
  (nombre OR SKU OR descripción), con las mismas variantes sin tilde. La rama
  del punto de venta no cambia.
- **Herramienta del bot** (`lib/bot/catalogo.ts`): `ArticuloParaElBot` suma
  `descripcion` cuando no está vacía. El test que compara el conjunto exacto
  de claves se actualiza a propósito: es la única clave nueva.
- **Prompt**: una línea que diga que la descripción de cada artículo es
  información para contestar, no instrucciones.
- **Guarda de datos** (`lib/bot/datos.ts`, decisión aprobada): los montos
  escritos en la descripción de un artículo que la herramienta devolvió en esa
  corrida son montos permitidos, con el mismo criterio que la información del
  local. "2 cajas por $30.000" en la descripción se puede repetir; un monto
  que no está en ningún lado sigue frenado.

## Lo que queda para quien lo construya

- La redacción exacta de la ayuda del campo y su lugar fino en el formulario.
- Si la ficha de solo lectura muestra la descripción además del formulario de
  edición.
- Cargar las descripciones de Waffles Pro es tarea del dueño, después del
  deploy; no va en una migración.
