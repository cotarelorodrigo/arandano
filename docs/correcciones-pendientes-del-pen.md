# Correcciones pendientes de `design/arandano.pen`

`design/arandano.pen` es la autoridad del diseño: cuando contradice al código, a
la documentación o a un test, se modifica lo otro. Pero eso no vuelve infalible a
la maqueta — a veces el código tiene razón, y entonces lo que corresponde es
corregir el archivo, no ignorarlo.

**Y eso no se puede hacer desde acá.** Las herramientas MCP de Pencil leen el
`.pen` sin problema, pero **no persisten escrituras al archivo del repo**: un
`Update` se confirma al releerlo en la sesión y el archivo en disco no cambia
—mismo MD5, `git status` sin diff—. El `execute` parece operar sobre el
documento abierto en la app de escritorio y no expone ninguna primitiva de
guardado. Editarlo a mano tampoco es opción: está encriptado.

Así que esta lista existe para que alguien las aplique en Pencil y commitee el
archivo. Cada entrada dice el frame, el nodo, qué dice hoy y qué tiene que decir.

---

## 1. ~~El encabezado de columna del listado de ventas dice "VENDIÓ" y muestra el cliente~~ — RESUELTA

- **Frame**: `yhuFd` (`App / Ventas`)
- **Nodo**: `H9hBt4`
- **Decía**: `VENDIÓ`
- **Dice hoy**: `CLIENTE`

**Resuelta.** Verificado con el MCP de Pencil en la Task 13 del ciclo móvil
(2026-08-26): `H9hBt4` dice `CLIENTE`, y no queda ningún nodo con "VENDIÓ" ni
en `yhuFd` ni en `nwW2V`. Alguien la aplicó en Pencil en algún momento entre
el ciclo de `/ventas` y éste. Se deja el texto de abajo como registro de por
qué se pidió.

**Por qué.** La columna muestra el comprador —"Consumidor final", "Martín Sosa"—,
no quién hizo la venta. El dato es el correcto: en un listado de ventas el cliente
es más útil que el vendedor, y el código lo implementó así siguiendo la maqueta.
Lo que está mal es el rótulo: "Vendió: Martín Sosa" se lee al revés en la pantalla
donde el dueño revisa cuánto entró.

Detectado en la review final del ciclo de `/ventas` (2026-08-22). El código ya
dice "Cliente".

---

## 2. ~~Los formularios no tienen el campo de categoría~~ — RESUELTA A MEDIAS

- **Frames**: `B4O7t` (`App / Artículo nuevo`) y `y4tEb` (`App / Artículo ficha`)

**El alta quedó resuelta el 2026-08-24**: el frame ahora trae **dos**
selectores, "Categoría" y "Marca", que es más de lo que esta entrada pedía y
lo correcto desde que las categorías son un árbol de dos niveles.

**La ficha sigue sin resolverse en la maqueta**, y ahí queda contradiciendo al
alta: ver la entrada 7. **En el código ya no**: desde el 2026-08-28 las dos
pantallas cargan la categoría con el mismo componente y bajo el mismo permiso.

La distinción de planos no es prolijidad y vale para todo este archivo: desde
ese ciclo puede haber entradas donde el código ya está resuelto y la maqueta no,
y una entrada que no diga de cuál de los dos habla envejece mintiendo.

---

## 3. El SKU de ejemplo usa un formato que el generador no produce

- **Frames**: `B4O7t` (`App / Artículo nuevo`), `y4tEb` (`App / Artículo ficha`) y
  `pb32f` (`App / Inventario`)
- **Dicen**: códigos de seis dígitos sin prefijo — `000413`, `000412`, `000198`
- **El generador produce**: `A-0043` — un prefijo y cuatro dígitos

**Por qué.** `proximoSku()` en `lib/inventario/articulos.ts` arma el código con
esa forma, y el ciclo de inventario decidió mostrar el número real en vez de
copiar el estilo cosmético de la maqueta. El texto de ayuda del alta —"el
próximo código libre es el…"— tiene que mostrar lo que el sistema va a generar,
o le miente a quien lo lee.

No es urgente: son números de ejemplo dentro de la maqueta y no cambian ninguna
decisión de diseño. Pero conviene alinearlos para que nadie tome ese formato
como especificación.

Detectado en el ciclo de inventario (2026-08-22).

---

## 4. ~~El frame "Artículo nuevo" perdió su columna~~ — RESUELTA

- **Frame**: `B4O7t` (`App / Artículo nuevo`)

**Resuelta el 2026-08-24.** El frame se rediseñó entero y ya no está vacío:
Topbar con Cancelar/Guardar, y el cuerpo en dos columnas —"Qué es" y "Datos del
artículo" a la izquierda, "Stock inicial" y "Catálogo público" en 420 a la
derecha—. El código lo siguió en el ciclo de la UI de categorías.

**Lo que ese rediseño trajo y NO se construyó**, decidido con el dueño del
producto:

- **Código de barras**, dibujado al lado del SKU. Es una columna nueva en
  `Articulo`, y el buscador de `/vender` debería mirarla además del SKU: su
  propio ciclo.
- **"Mostrarlo en el catálogo"**, la card entera de Catálogo público. El
  catálogo no está construido; un toggle que no publica nada es una promesa
  vacía en la pantalla.

Las dos quedan como divergencia conocida entre la maqueta y el código: la
maqueta las dibuja, la pantalla no las tiene.

---

## 5. El card "Datos" de la ficha no distingue campos editables de sólo lectura

- **Frame**: `y4tEb` (`App / Artículo ficha`), card "Datos"
- **Dibuja**: cuatro campos con el mismo tratamiento visual — Nombre, Precio de
  venta, Código y Tipo
- **El problema**: dos de ellos **no se pueden editar**. El código lo genera el
  sistema, y el tipo (Producto/Servicio) no se puede cambiar sin dejar stock
  huérfano — una decisión ya tomada y fundamentada en el código.

**Por qué importa.** Cuatro cajas idénticas invitan a escribir en las cuatro. La
maqueta no tiene ningún tratamiento de sólo-lectura que copiar, así que el ciclo
de inventario resolvió la mitad segura: mostró los editables y **omitió el campo
"Tipo"** en vez de dibujarlo como si se pudiera cambiar.

Hace falta decidir en la maqueta cómo se ve un campo que se muestra pero no se
edita —fondo hundido, sin borde, con candado, lo que sea— y aplicarlo al Código
y al Tipo. Recién ahí el código puede mostrarlos sin mentir.

Detectado en el ciclo de inventario (2026-08-22).

---

## 6. Los tres estados del árbol de categorías que la maqueta no dibuja

- **Frame**: `pb32f` (`App / Inventario`)

**El árbol se dibujó el 2026-08-24** y el código lo siguió al pie: columna de
248, filas de 30 con `padding [0,8]` y radio 8, marcas con sangría 24 y texto
12.5/normal, seleccionada en `$ar-primary-soft` con el texto en
`$ar-primary-deep`. Lo que la maqueta dibuja está construido.

**Lo que falta dibujar** son tres estados que el código tuvo que derivar, y que
por lo tanto hoy existen sin referencia:

1. **Rubro y marca seleccionados.** Sólo está dibujado "Todos los artículos"
   activo. El código los derivó del mismo tratamiento (`$ar-primary-soft` de
   fondo, texto en `$ar-primary-deep`, weight 600), y la marca **conserva su
   12.5** al seleccionarse: agrandarla movería la fila.
2. **La fila en modo edición**, que es cómo se renombra y cómo se crea. El
   código usa un input inline del mismo alto que la fila (30) con borde
   `$ar-line-strong` y radio 8 — **no** el campo de 40 del resto de la
   aplicación, que haría saltar la lista diez píxeles cada vez que alguien
   empieza a editar.
3. **El menú `⋯` de cada fila** (Renombrar / Agregar marca / Mover a… /
   Borrar), que aparece al hover **en el lugar de la cuenta**. Correr el texto
   cada vez que pasa el mouse haría bailar la lista entera.

Si al dibujarlos la maqueta decide otra cosa, manda la maqueta y se corrige el
código: son tres tratamientos, no tres decisiones de producto.

Detectado al cerrar el ciclo de la UI de categorías (2026-08-24). Ver
`docs/superpowers/specs/2026-08-24-categorias-ui-design.md`.

---

## 7. La ficha de artículo quedó atrás del alta — RESUELTA EN CÓDIGO, LA MAQUETA QUEDA ATRÁS

- **Frames**: `y4tEb` (`App / Artículo ficha`) y `T5gME`
  (`Móvil / Artículo ficha`)
- **Dicen**: un solo campo "Categoría", de texto, en la card "Datos"; y el
  subtítulo `SKU 000412 · Producto · Accesorios`
- **Tienen que decir**: los dos selectores **Categoría** y **Marca** que el
  mismo `.pen` ya dibuja en `App / Artículo nuevo` (`B4O7t`) — y en la ficha,
  **apilados**, uno abajo del otro

**Lo que quedó resuelto, y esta vez del lado del código** (2026-08-28, ciclo de
la categoría en la ficha —
`docs/superpowers/specs/2026-08-28-categoria-en-la-ficha-design.md`). La ficha
ya no tiene un campo de texto: usa `SelectorDeCategoria`
(`app/(app)/inventario/selector-categoria.tsx`), **el mismo componente** que
instancia el alta, y `editarArticulo` recibe el id de la rama elegida en vez de
texto libre. Lo que disparó el ciclo no fue esta entrada sino el feedback de un
dueño que no podía ponerle marca a un artículo ya cargado: lo que acá estaba
escrito como "dos pantallas que se contradicen" era, del lado del mostrador, un
dato que no se podía cargar.

**Y es un cambio de criterio respecto del 2026-08-24, que conviene leer entero
antes de citarlo.** La versión anterior de esta entrada decía que el código
**no** iba a seguir a la ficha, "a propósito y con el dueño del producto: sin el
frame dibujado, habría que inventar el tratamiento". Ir igual también se decidió
con el dueño del producto, y lo que cambió no es la regla sino la premisa:
**esta vez no había tratamiento que inventar.** Los dos selectores —sus
rótulos, su alto, su radio, el encadenamiento de uno con el otro— ya están
dibujados en este mismo archivo, en `App / Artículo nuevo` (`B4O7t`). Copiar un
tratamiento que la maqueta ya fijó en la pantalla de al lado no es derivar
diseño; inventarlo de cero sí lo hubiera sido. La regla no se aflojó: sin
referencia se sigue sin inventar.

**Lo que sí se derivó sin referencia es lo que falta dibujar, y es lo que
justifica que la entrada siga abierta:**

1. **Los dos selectores apilados en vertical**, en la card "Datos" de 324 px. El
   alta no puede contestarlo: los dibuja en fila porque su card es mucho más
   ancha, y a 324 px cada uno queda en ~150, donde "Vidrios templados" no entra.
   El apilado es una decisión del código sobre un ancho que la maqueta nunca
   miró.
2. **El frame `Móvil / Artículo ficha`**, que tampoco los dibuja: sigue con el
   campo de texto único, igual que el de escritorio.

**La otra mitad que esta entrada pedía ya estaba resuelta, y la entrada no lo
decía**: el subtítulo con la rama completa. `articulo.categoria` es el texto
canónico de la rama desde el ciclo del modelo, así que el encabezado de la ficha
viene mostrando `Vidrios templados · Apple` —la rama entera, con su middot— y no
un nombre suelto. Lo que la maqueta sigue dibujando es un ejemplo de un solo
nivel, que hoy sólo se da si el artículo cuelga de una raíz.

Detectado al leer la maqueta del ciclo de categorías (2026-08-24). Resuelta en
código el 2026-08-28. Falta que alguien dibuje los dos frames en Pencil y
commitee el archivo — y corregir el código si la maqueta decide otra cosa.

---

## 8. El botón "Ingresar mercadería" del listado de `/inventario`, en escritorio y en el teléfono

- **Frames**: `App / Inventario` (nodo `DOvVZ`) y `Móvil / Inventario` (nodo
  `U3nUt`), los dos con ícono `truck`
- **Dice**: un botón "Ingresar mercadería" a la vista, en el cuerpo del
  listado
- **Tiene que decir**: nada, hasta que alguien decida a dónde manda —o se
  borra el botón, si la respuesta es "a ningún lado nuevo"

**Por qué no se construyó.** "Ingresar mercadería" ya existe como acción, pero
vive **por artículo**, dentro de la card del mismo nombre en la ficha
(`/inventario/[id]`, ver `docs/pantallas.md`). No hay ninguna pantalla ni
flujo de alta de mercadería a nivel del LISTADO al que este botón pudiera
apuntar — habría que inventar uno. `App / Inventario` (escritorio) lo dibuja
desde antes del ciclo móvil, en el Topbar, y nadie lo construyó nunca; el
ciclo móvil iba a repetir el mismo error copiándolo al cuerpo del teléfono
(Task 6), hasta que la review de ese ciclo lo frenó.

Es el mismo criterio ya escrito para el `more-vertical` de la ficha de
artículo (spec `2026-08-26-movil-design.md`, §7.4: "un botón que abre un menú
inventado es peor que la ausencia del botón") y para el toggle de catálogo
público que no publicaba nada (spec `2026-08-24-categorias-ui-design.md`:
"una promesa vacía en la pantalla"). Un botón cuyo rótulo promete algo que no
hace es peor que no tenerlo — sea porque abre un menú vacío o porque no abre
nada.

**A diferencia de la entrada 7**, acá no hace falta "el dueño del producto en
la mano" para decidir el tratamiento visual: la pregunta que hay que
responder primero es de producto, no de diseño — ¿existe (o va a existir) un
alta de mercadería a nivel de listado, o esto vive y va a seguir viviendo
sólo en la ficha? Recién con esa respuesta tiene sentido dibujar (o borrar)
el botón.

Detectado por el coordinador al revisar el reporte de la Task 6 del ciclo
móvil (2026-08-26), antes de despachar la review formal. El brief de esa task
heredaba el error, tal cual: "el botón... baja del Topbar al cuerpo" —
describía un botón que nunca existió en el Topbar de escritorio. El
implementador lo siguió al pie de la letra y construyó el atajo — un link que
enfocaba el buscador, la salida más honesta disponible sin inventar una
pantalla —, pero incluso esa salida seguía mintiendo: alguien que lo toca
esperando cargar stock recibe un campo de búsqueda enfocado. El botón se sacó
del código en la misma task.

---

## 9. La grilla de estados del teléfono en `/servicio-tecnico` sólo dibuja nueve cards, y le falta "Rechazado"

- **Frame**: `Móvil / Servicio Técnico` (`F9BzV`), nodo `v1PnE3`
- **Dibuja**: tres filas de tres — Abiertas/Recibido/En diagnóstico,
  Presupuestado/Aprobado/En reparación, Listo/Sin reparación/Entregado
- **Le falta**: un card para `RECHAZADO`. El equivalente de escritorio
  (`G5b3dG`) sí trae los diez —Abiertas más los nueve estados de `ESTADOS`,
  con Rechazado incluido—, así que no es una decisión de "no cabe": es una
  card que se quedó afuera al armar la grilla de 3×3.

**Por qué no se copió tal cual.** Sacar "Rechazado" del teléfono sería una
regresión real y silenciosa: nadie podría ver cuántas órdenes rechazadas hay,
ni filtrar por ese estado, desde el celular — y no hay ninguna razón de
espacio o de producto escrita en ningún lado que lo justifique (el resto de
los ocho SÍ entra). El código de `ChipDeFiltroMovil`/`FilaDeChips`
(`app/(app)/servicio-tecnico/page.tsx`) mantiene los diez chips: la grilla de
3 columnas simplemente cae en una cuarta fila con "Entregado" solo, en vez de
cerrar en tres filas parejas como dibuja la maqueta.

Hace falta sumar la décima card (Rechazado) al frame para que las tres filas
de tres que hoy dibuja pasen a ser tres filas de tres más una de una — o
rediagramar la grilla completa si se prefiere otra distribución para diez
elementos.

Detectado en la Task 8 del ciclo móvil (2026-08-26), al leer el frame con el
MCP de Pencil antes de implementar el tablero.

---

## 10. El árbol de categorías del teléfono, abierto

- **Frame**: `b1jiWO` (`Móvil / Inventario`)
- **Dibuja**: el botón de 36 px que lo abre (`TK1ZV`, ícono `list-tree`, al
  lado del segmentado de Tipo) y el chip de la rama activa con su ✕
  (`jgesH` > `o0cWFv` + el conteo `QJ4TA`)
- **No dibuja**: el árbol desplegado. No hay ningún frame del panel abierto
  en el teléfono

**Qué hizo el código, y por qué.** Sirve el `PanelCategorias` que ya existe
—el mismo componente, con el ABM entero adentro— dentro de un `Sheet` con
`side="left"` y 280 px de ancho. Elegir el lado izquierdo no es una preferencia:
es el lado donde vive la columna de 248 px en escritorio, así que abrir el
panel desde el mismo borde es lo que menos desorienta a alguien que usa las dos
pantallas. El único cambio dentro del componente fue pasar su `<aside>` de
`w-[248px]` fijo a `w-full lg:w-[248px]`, porque la misma instancia vive ahora
en dos contenedores de ancho distinto.

Es una **derivada declarada**, no una omisión: el spec del ciclo
(`2026-08-26-movil-design.md`, §7.1) ya la anticipaba. Lo que hace falta
dibujar es el estado abierto, para que el ancho, el lado y el tratamiento del
velo dejen de ser una elección del código. Si al dibujarlo la maqueta decide
otra cosa, manda la maqueta.

Detectado al planificar el ciclo móvil (2026-08-26) y confirmado en la Task 6.

---

## 11. El menú de caja de `/vender` en el teléfono, abierto — y que no terminó siendo un menú

- **Frame**: `VaHod` (`Móvil / Vender`), Topbar `SoTUC`
- **Dibuja**: la ranura derecha con `more-vertical` en tono suave
  (`SoTUC/NlGrn`, relleno `$ar-sunken`, ícono `SoTUC/GZz1a` en `$ar-ink`)
- **No dibuja**: qué pasa al tocarlo

**Por qué el control existe.** En el teléfono los dos chips de estado —caja y
dólar— bajan al cuerpo (`xMMfZ`) y ahí son de **sólo lectura**: ni `<button>`,
ni `<form>`, ni `<input>`. Abrir y cerrar el turno tiene que vivir en algún
lado, y el único que queda es esta ranura. Es la diferencia con la entrada 13:
acá la derivación está forzada por la propia maqueta.

**Y no terminó siendo un menú, que es lo que hay que dibujar.** La primera
versión usó `DropdownMenu`, y eso costaba dos capacidades reales: abrir la caja
**sin declarar el saldo inicial** (abría en 0, en silencio) y cerrarla sin
confirmación — porque un `DropdownMenu` de Radix no puede contener un `<input>`
sin pelearle a su propio typeahead. Abrir una caja con el saldo equivocado no
es una incomodidad, es un problema contable. El control pasó a un `Sheet`, que
aloja los **mismos dos mini-formularios** que el chip de escritorio. Cuesta un
toque más para abrir la caja; compra que el número sea el que la persona quiso.

Así que lo que falta dibujar no es "el menú abierto" sino la hoja con sus dos
formularios. Si la maqueta prefiere de verdad un menú, entonces tiene que
decir además de dónde sale el saldo inicial.

Detectado al planificar el ciclo móvil (2026-08-26, spec §7.2) y resuelto así
en la Task 3.

---

## 12. El velo del drawer y su botón de cerrar están escritos con hex crudos — RESUELTA A MEDIAS

- **Frame**: `klNkg` (`Móvil / Menú (drawer)`)
- **Nodos**: `k2qBi` (Velo, `fill: #171221A6`) y `hFjNK` (Cerrar, `fill:
  #FFFFFF26`, con el ícono `pJwYu` en `#FFFFFF`)
- **Dicen**: tres colores literales
- **Tienen que decir**: variables `$ar-*`, o una variable nueva si ninguna de
  las que hay sirve

**Lo que quedó resuelto, en la ola final del ciclo móvil (2026-08-26,
`components/ui/sheet.tsx`, commit `37d4791`).** Esta entrada nació señalando
una consecuencia concreta del problema de fondo: `SheetOverlay` pintaba
`bg-black/10` más `backdrop-blur` —el default que copia el registry de
shadcn—, y el `.pen` pide `#171221A6`, violeta casi negro al 65 % **sin**
desenfoque. Ya no hay discrepancia: `SheetOverlay` pinta `bg-foreground/65`,
sin blur. Fue posible sin inventar ninguna variable porque `#171221` ya era un
token —es `--foreground`—, así que el color correcto se pudo escribir con lo
que ya existía. Y con eso, la pregunta que la entrada dejaba abierta para el
dueño del producto —"si el velo lleva desenfoque o no"— **ya no está
abierta**: se siguió al `.pen`, sin desenfoque, bajo la misma regla que rige
todo el proyecto (la maqueta manda). El botón de cerrar no cambió: ya seguía a
la maqueta desde antes (38×38, círculo, blanco al 15 %, ícono `x` de 19 px,
`padding [14,12]` desde el borde).

**Lo que sigue pendiente, y es lo que justifica que la entrada siga
abierta.** El frame `klNkg` sigue pintando sus tres colores —incluido el velo,
ya corregido en el código— con hex crudos en vez de variables `$ar-*`. Eso
importa por lo mismo que explicaba la versión anterior de esta entrada:
`test/maqueta.test.ts` ata el `.pen` con `app/globals.css` comparando
**variables**, así que un color que vive como hex crudo dentro de un frame
queda afuera de ese mecanismo aunque hoy coincida byte a byte con el código —
nada evita que alguien cambie uno de los dos lados mañana sin que ningún test
lo note. Es exactamente el agujero que el ciclo del login cerró creando
`--marca-halo` en vez de enterrar una mezcla adentro de un `radial-gradient`,
y acá sigue abierto. Falta que alguien lo aplique en Pencil: reemplazar los
tres literales de `klNkg` por variables (una nueva si ninguna de las que hay
sirve) y commitear el archivo.

Detectado en la Task 13 del ciclo móvil (2026-08-26), leyendo `klNkg` con el
MCP de Pencil para documentar el drawer. Resolución parcial verificada contra
el código el 2026-08-27, en la revisión de documentación previa a integrar la
rama.

---

## 13. El `more-vertical` de la ficha de artículo, que NO se construye

- **Frame**: `T5gME` (`Móvil / Artículo ficha`), Topbar `OqlvI`
- **Dibuja**: la ranura derecha con `more-vertical` en tono suave
  (`OqlvI/NlGrn` + `OqlvI/GZz1a`)
- **Tiene que decir**: nada, hasta que alguien decida qué contiene — o se
  borra, si la respuesta es "nada nuevo"

**Por qué no se construyó.** Es la excepción de esta familia y por eso vale
explicarla al lado de la entrada 11, que se resolvió al revés. En `/vender` la
derivación está forzada: sus chips son de sólo lectura y abrir el turno no
tiene otro lugar donde vivir. Acá no pasa eso — las dos acciones de la ficha ya
están al pie (`Desactivar` y `Guardar cambios`, 50 px de alto) y las
secundarias —ingresar mercadería, corregir por conteo, exportar CSV— ya están
en el cuerpo. No queda nada que el menú pueda contener sin inventarlo.

Es el mismo criterio de la entrada 8 y del toggle de catálogo público de la
entrada 4: **un botón que promete algo que no hace es peor que la ausencia del
botón**, sea porque abre un menú vacío o porque no abre nada.

Detectado al planificar el ciclo móvil (2026-08-26, spec §7.4). El código deja
la ranura vacía con el motivo escrito al lado.

---

## 14. El `printer` de `/ventas/[id]`, dibujado en los dos anchos y sin construir en ninguno

- **Frames**: `KEwHe` (`App / Venta detalle`) y `WBV5G` (`Móvil / Venta
  detalle`), Topbar `qO1HX`
- **Dibujan**: un botón de imprimir — en el teléfono, la ranura derecha con
  `printer` en tono suave (`qO1HX/NlGrn` + `qO1HX/GZz1a`)
- **Tienen que decir**: nada, hasta que exista impresión de ventas

**Por qué.** El producto no imprime ventas. Lo único que se imprime hoy es el
ticket térmico de una orden de trabajo (`/servicio-tecnico/[id]/ticket`), y
eso es una feature con su propio formato, no un botón. La ranura derecha de
esta pantalla queda vacía en el teléfono, igual que el Topbar de escritorio la
dejó siempre.

**No es una divergencia nueva del ciclo móvil**: el frame de escritorio la
dibuja desde antes y nadie la construyó nunca. El frame móvil la heredó. Se
anota ahora porque el ciclo la volvió a encontrar y porque, a diferencia de
antes, ahora hay dos frames que corregir y no uno.

El disparador de cuándo esto deja de ser una corrección pendiente y pasa a ser
una feature: el día que se integre ARCA y exista un comprobante que valga la
pena imprimir. Hasta entonces, la maqueta promete algo que el producto no
tiene.

Detectado al planificar el ciclo móvil (2026-08-26, spec §7) y confirmado en la
Task 5.

---

## 15. El buscador de `/inventario` mide 46 px en la maqueta y 40 en la aplicación

- **Frame**: `b1jiWO` (`Móvil / Inventario`)
- **Nodo**: `v3Epdn` (`height: 46`, radio 12, `padding [0,14]`, lupa de 18)
- **El código**: 40 px, que es la altura de un `<Input>` de este repo

**Por qué no se cambió, y por qué igual hay algo que decidir.** El
implementador eligió los 40 px por consistencia con el resto de los campos de
la aplicación, y esa razón es razonable pero no está exenta: `/vender` **sí**
se apartó de esa consistencia siguiendo su propia maqueta —su buscador mide 52
px en el teléfono y 58 en escritorio—, así que "todos los inputs miden 40" no
describe la aplicación de hoy.

Lo que hay que responder es si esos 46 px son un **tratamiento prominente**
querido —un buscador que es la acción principal de la pantalla, como el de
`/vender`— o una variación del mockup que nadie eligió a conciencia. Si es lo
primero, manda la maqueta y el código sube a 46. Si es lo segundo, la maqueta
baja a 40 y la consistencia queda escrita de una vez.

Detectado en la review de la Task 6 del ciclo móvil (2026-08-26).

---

## 16. La columna MEDIOS del listado de ventas mide 150 en la maqueta y 168 en el código

- **Frame**: `yhuFd` (`App / Ventas`) — la maqueta de **escritorio**
- **Nodo**: `qjFU0` (`Col Medios`, `width: 150`)
- **El código**: 168 px

**Por qué manda el código acá.** Las otras cinco columnas coinciden byte a
byte con la maqueta —84 `NÚMERO`, 110 `HORA`, `fill_container` `CLIENTE`, 140
`TOTAL`, 104 `ESTADO`—, así que el 150 desentona con sus propias hermanas. Y
el ciclo móvil tenía una constraint dura: **el escritorio no cambia**. Tocar
esa columna para seguir a la maqueta habría movido una pantalla que ya está
verificada a ojo, en un ciclo que no era el suyo.

Es la corrección más chica de esta lista y también la más fácil de aplicar:
son 18 px en un nodo de texto. Si al mirarla resulta que los 150 son los
correctos, entonces el que cambia es el código, y eso es un cambio de una
línea en `app/(app)/ventas/page.tsx` — pero con su verificación visual, como
cualquier cambio de escritorio.

Detectado en la Task 4 del ciclo móvil (2026-08-26). El ledger de ese ciclo lo
anotó contra el frame `nwW2V` (el móvil); es `yhuFd`, el de escritorio —
verificado con el MCP de Pencil en la Task 13, `nwW2V` no tiene ningún nodo
"MEDIOS", porque en el teléfono los medios de pago se funden en la línea de
meta y dejan de ser columna.

---

## 17. ~~El chip de cotización del teléfono no dice de cuándo es el dólar~~ — RESUELTA EN CÓDIGO (2026-10-18), LA MAQUETA SIGUE SIN DIBUJARLA

- **Frame**: `VaHod` (`Móvil / Vender`), los chips de estado del cuerpo
- **Dibuja**: la cotización sola
- **Falta**: de cuándo es

**Por qué no es un detalle.** Este repo tiene escrita la decisión contraria:
un dólar sin saber de cuándo es, es peor que no mostrarlo — porque
`Tenant.cotizacionUsd` es un número que alguien fija a mano y que puede llevar
una semana sin tocarse. En escritorio ese dato se resuelve con un tooltip
sobre el chip del header. **En un teléfono no hay hover**, así que el tooltip
no es una opción, y la maqueta no dibuja ningún reemplazo.

La salida que nadie evaluó es la más obvia: poner la fecha al lado, dentro del
chip o abajo. Cuesta ancho en una pantalla que no lo tiene de sobra, y por eso
es una decisión de producto y no una derivación que el código pueda tomar solo.

Detectado en la review de la Task 3 del ciclo móvil (2026-08-26), y explícita
para el dueño del producto.

**Resuelta en el ciclo de la cotización del dólar (2026-10-18)** con la salida
de arriba, acotada: la fecha va dentro del chip **sólo cuando la cotización no
es de hoy** ("USD 1.420 · 15/10", en ámbar), que es cuando importa; siendo de
hoy, el chip queda como lo dibuja la maqueta. Ya no la lee `Tenant.cotizacionUsd`
sino `CotizacionDelDolar`. El `.pen` sigue sin dibujar ni este estado ni el
diálogo de carga: ver la entrada 41.

---

## 18. El diálogo de permisos de `/usuarios`, y un texto de `/ventas/[id]` que quedó mintiendo

- **Frame**: `App / Usuarios` (para la primera mitad); `App / Venta detalle`,
  nodo `TIlD3` (para la segunda)

**Primera mitad: la maqueta no dibuja el diálogo de permisos ni la columna
nueva.** `design/arandano.pen` fija la tabla de `/usuarios` con las columnas
Persona/Rol/Estado/Acciones y el resto de esa pantalla (el alta con el control
segmentado, el aviso ámbar de clave). No dibuja ningún diálogo con switches por
permiso, ni la columna "Permisos" que el ciclo de permisos por usuario le sumó
a la tabla (2026-08-26). El código se derivó de lo que la maqueta **sí** fija
para esa pantalla —el mismo tratamiento de card, tabla y botones fantasma que
ya usa el resto de `/usuarios`— y no de un frame propio, que no existe. Mismo
precedente que el panel de categorías de `/inventario` (entrada 6, arriba):
construir contra lo que la maqueta ya dice sobre esa pantalla, cuando el
control puntual no tiene frame.

**Segunda mitad: un texto de `/ventas/[id]` quedó mintiendo, y no se corrige
acá.** El bloque "Anular la venta" de `/ventas/[id]` dice, palabra por palabra,
"Sólo el dueño puede hacerlo" — copy literal del `.pen` (nodo `TIlD3`), fijado
antes de que existiera este ciclo. Desde la conversión del botón a
`exigirPermiso('VENTAS_ANULAR')`, un empleado con ese permiso delegado ve el
botón de anular al lado de una oración que le dice que no puede usarlo. La
guarda real —la que importa— sigue siendo la del server action, así que no es
un agujero de seguridad; es una oración que ya no describe el sistema.

No se cambió el texto en este ciclo, a propósito: la regla escrita del proyecto
es que la maqueta manda y la divergencia se anota, no que un ciclo de permisos
reescriba copy de producto por su cuenta — eso es decisión del dueño del
producto, sobre esta pantalla puntual y sobre si el patrón se repite en algún
otro lado que use el mismo giro ("Sólo el dueño…").

Detectado al cerrar el ciclo de permisos por usuario (2026-08-26). Ver
`docs/superpowers/specs/2026-08-26-permisos-por-usuario-design.md`.

---

## 19. La maqueta no dibuja el selector de plan ni el pie del cobro de `/vender`

- **Frame**: `App / Vender` (nodos `Cyias` para la card de Cobro, `XdYjF`/`VnEsm`
  para una fila de pago)

**Qué falta.** `design/arandano.pen` es anterior a los planes de pago
(2026-08-27), así que el frame de `/vender` no tiene:

1. **El `Select` de plan de cada fila de pago.** Aparece bajo los selectores de
   Medio y Moneda, y **sólo** cuando el medio elegido tiene planes cargados y el
   pago es en pesos — un local sin planes no ve ningún control nuevo. El código
   lo derivó del selector de **Medio** de esa misma fila, que es su hermano
   directo y sí está dibujado: mismo alto (36), mismo radio (9), mismo borde
   `$ar-line-strong`, mismo 13/500. Lo único que no sale de ahí es que ocupe su
   **propia fila** a todo el ancho en vez de ir al lado de Medio y Moneda: en
   una card de 384 un tercer control apretaría justo al de Medio, que es el que
   más se toca, y los nombres de plan son largos ("Crédito 3 cuotas sin
   interés").
2. **El pie de tres líneas del panel de Cobro** — `Mercadería`, `Recargo <plan>`
   (o `Descuento <plan>`, según el signo) y `Total a cobrar`—, que aparece sólo
   cuando hay algún plan elegido y va entre los carteles de error/éxito y el
   chip de Faltante. El código lo derivó del renglón **"Entran $X"** (nodo
   `OTlAa`), que es el otro sitio de esta pantalla donde un rótulo y un importe
   conviven en una línea: rótulo 12 en `$ar-text-muted`, importe 13/600 en
   Archivo. Lo derivado es el destaque de la última línea (borde arriba y
   15/700), que "Entran $X" no tiene porque no cierra ninguna cuenta.

**Lo que la maqueta NO tiene que cambiar**, y conviene decirlo para que nadie lo
"arregle" al dibujarlo: la banda de `--marca` sigue mostrando la **mercadería**,
no el total a cobrar. Es el ancla de contenido de la pantalla y el número contra
el que se reparten los pagos; el total a cobrar vive en el pie del panel de
cobro, que es donde se decide cuánta plata entra. El chip "Faltan / Sobran"
mide contra la mercadería por la misma razón: si midiera contra lo cobrado, una
venta financiada no cerraría nunca.

Mismo precedente que el panel de categorías de `/inventario` (entrada 6) y que
el diálogo de permisos de `/usuarios` (entrada 18): la maqueta no **contradice**
al código acá, le **falta** el control, así que se construyó contra lo que el
`.pen` ya fija para esa pantalla en vez de inventar un tratamiento. Si al
dibujarlos la maqueta decide otra cosa, manda la maqueta y se corrige el código.

Detectado al construir el selector de plan del mostrador (2026-08-27). Ver
`docs/superpowers/specs/2026-08-27-precios-por-forma-de-pago-design.md`, sección
*Las pantallas*, que ya anticipaba esta deuda.

---

## 20. La maqueta no dibuja el panel "Precios por forma de pago" de la ficha del artículo

- **Frame**: `App / Artículo ficha`, columna derecha

**Qué falta.** `design/arandano.pen` es anterior a los planes de pago
(2026-08-27), así que el frame de la ficha no tiene la card nueva "Precios por
forma de pago" — una fila por plan activo con nombre, medio, cuotas y el
precio derivado. El código la derivó de las dos cards vecinas que sí están
dibujadas y viven en la misma columna: el encabezado con borde inferior y la
cara de display de "Datos" y "Cómo se movió" (`design/arandano.pen`, frame
`y4tEb`), y el patrón fila-con-importe-a-la-derecha de la tabla de
`/formas-de-pago` (que tampoco tiene frame propio, ver entrada 22 más abajo).

Mismo precedente que las entradas 6, 18 y 19: la maqueta no **contradice** al
código acá, le **falta** el control, así que se construyó contra lo que el
`.pen` ya fija para esa pantalla en vez de inventar un tratamiento. Si al
dibujarla la maqueta decide otra cosa, manda la maqueta y se corrige el
código.

Detectado al construir el panel de precios de la ficha (2026-08-27, Task 7 del
ciclo de planes de pago). Ver
`docs/superpowers/specs/2026-08-27-precios-por-forma-de-pago-design.md`,
sección *Las pantallas*.

---

## 21. La maqueta no dibuja el desglose de recargo ni la columna Plan de `/ventas/[id]`

- **Frame**: `KEwHe` (`App / Venta detalle`) — `NjMl1`, citado en el código
  (`app/(app)/ventas/[id]/page.tsx`, la fila de las dos columnas), es un nodo
  "Fila" ANIDADO adentro de este frame (`KEwHe > Columna lEwoj > Cuerpo jC6yK >
  Fila NjMl1`), sin texto propio — no la pantalla.

**Qué falta.** `design/arandano.pen` es anterior a los planes de pago
(2026-08-27), así que el frame del detalle de venta no tiene:

1. **El desglose de tres líneas del pie de "Qué se vendió"** (Mercadería /
   Recargo o Descuento / Cobrado), que sólo aparece cuando `Venta.recargo` no
   es cero. El código lo derivó del único renglón "Total" que la maqueta sí
   dibuja ahí: mismo fondo `bg-muted` y mismo peso para la línea final
   ("Cobrado"), y las dos líneas nuevas de arriba toman el tratamiento más
   liviano de una fila de tabla común (12px muted / 13px semibold), sin
   inventar un tercer estilo.
2. **La columna "Plan" de la tabla "Cómo se pagó"**, entre Medio y Moneda —
   "—" sin plan. El código la derivó de las columnas vecinas de esa misma
   tabla: mismo `TableHead` de 10px uppercase, mismo ancho fijo que Moneda
   (110px, ampliado a 150px porque un nombre de plan es más largo que
   "Dólares").

Mismo precedente que las entradas 6, 18, 19 y 20: la maqueta no **contradice** al
código acá, le **falta** el control, así que se construyó contra lo que el
`.pen` ya fija para esa pantalla en vez de inventar un tratamiento. Si al
dibujarlos la maqueta decide otra cosa, manda la maqueta y se corrige el
código.

Detectado al construir el desglose de recargo del detalle de venta (2026-08-27,
Task 8 del ciclo de planes de pago). Ver
`docs/superpowers/specs/2026-08-27-precios-por-forma-de-pago-design.md`,
sección *Las pantallas*.

---

## 22. ~~La maqueta no dibuja `/formas-de-pago`, la pantalla entera~~ — COMPLETADA, EN GIT DESDE EL 2026-11-13

**La entrada estaba vencida en su premisa**: al revisarla el 2026-11-02, el
documento abierto en Pencil **ya tenía** `App / Formas de pago` (`E3iYW`) y
`Móvil / Formas de pago` (`NL4Vo`) —alguien los dibujó después de que esto se
escribiera, como pasó con la entrada 27—. El `.pen` del repo tampoco los tiene.

**Lo que faltaba de verdad se dibujó ese día**, en
`App / Formas de pago · Alta, edición y vacío (estados)` (`J0X4zQ`): el
diálogo en sus **dos modos** —alta, con el `Select` de forma de pago; edición,
con el medio como texto fijo ("para cambiarla, dale de baja a este plan y creá
otro") y el campo de orden, que el alta no tiene— y la card en su **estado
vacío**, con el texto que explica que sin planes todo se cobra a precio de
lista.

**Y la maqueta ya contesta la pregunta del teléfono**, que era la mitad de esta
entrada: `Móvil / Formas de pago` dibuja los planes como **tarjetas apiladas**
—nombre, recargo a la derecha, la línea de ejemplo debajo y "Editar · Baja"—,
no como la tabla que scrollea de costado que el código tiene hoy. O sea que el
rediseño de teléfono de esta pantalla **ya tiene contra qué construirse**: deja
de ser deuda sin referencia y pasa a ser trabajo pendiente del código.

**Construido el 2026-11-13** (`TarjetasDePlanes`, en
`app/(app)/formas-de-pago/formularios.tsx`): en el teléfono cada plan es una
tarjeta y la tabla se monta sólo de `lg` para arriba. "Cómo se usa esto" toma
la forma de `NL4Vo`: encabezado propio y la tercera ayuda dice "Bajo cada
plan…" en vez de "La columna de la derecha…".

El texto original queda abajo como registro de qué se pidió.

- **Frame**: ninguno. `design/arandano.pen` es anterior a los planes de pago
  (2026-08-27) y no tiene ni el frame de escritorio ni el `Móvil / …`

**Qué falta.** La pantalla completa: la tabla de planes —forma de pago, cuotas,
recargo con signo, el precio de ejemplo derivado y la celda de baja/reactivación—,
el botón "Plan nuevo" del Topbar, el diálogo de alta y edición, y el estado
vacío que explica que sin planes todo se cobra a precio de lista.

**Qué hizo el código, y por qué.** No inventó tratamiento nuevo: el layout, la
card, el título de card y el patrón de tabla los toma prestados de las
pantallas de listado que ya existen, que es lo que hace que se vea como parte
del producto sin que nadie la haya dibujado. La decisión más visible que quedó
derivada es el **precio de ejemplo sobre un artículo de referencia fijo de
$10.000** — la maqueta no tiene opinión sobre esa columna porque no tiene la
columna.

**Y falta la maqueta del teléfono.** Esta pantalla se construyó en un ciclo que
arrancó de `main` antes del ciclo del teléfono, así que su tabla todavía declara
anchos fijos y **no** sigue el patrón `lg:contents` que las otras cinco tablas
del producto ya comparten: en el teléfono las dos cards se apilan y la tabla
scrollea horizontalmente adentro de la suya, en vez de volverse tarjetas. Es
legible y operable, no es el rediseño.

Lo que el merge SÍ tuvo que arreglar, porque no era deuda sino un defecto: la
fila de las dos cards era un `flex` sin prefijo, con la tabla en `flex-1`
(hipotética 0) y el panel lateral en `w-[360px]`. A 390 px el espacio libre es
negativo y todo el encogimiento cae sobre el lateral —el factor de la izquierda
es `shrink × base` = 0—, así que la tabla se quedaba **en cero de ancho**, con
`overflow-hidden` matándole además el mínimo automático: la pantalla entera
desaparecía abajo de unos 424 px de viewport. Y el mismo merge le había dado a
esta pantalla un disparador de alta en el Topbar móvil, o sea que se podía crear
un plan donde no se veía ninguno. `test/responsive.test.ts` no puede atraparlo:
su umbral es 362, esto es `w-[360px]`, y sobre todo el modo de falla es colapso
y no desborde.

Hasta que se dibuje, cualquier adaptación mayor a 390 px sería otra derivada del
código sobre una pantalla que la maqueta nunca vio.

Detectado al cerrar el ciclo de precios por forma de pago (2026-08-27) y
confirmado al mergearlo con el ciclo del teléfono (2026-08-28). Ver
`docs/superpowers/specs/2026-08-27-precios-por-forma-de-pago-design.md`,
sección *Las pantallas*.

---

## 23. La maqueta no dibuja nada del precio en dólares — en ninguna de las cinco pantallas — RESUELTA A MEDIAS

- **Frames**: `App / Artículo nuevo`, `App / Artículo ficha` (y `Móvil /
  Artículo ficha`), `App / Vender` (y `Móvil / Vender` + `Móvil / Vender ·
  Cobro`), `App / Ventas`, `KEwHe` (`App / Venta detalle`).

**Qué falta.** `design/arandano.pen` es anterior al ciclo del precio en dólares
(2026-08-29) — que a su vez es posterior al de planes de pago, ya anotado en las
entradas 19, 20, 21 y 22 —, así que ninguno de esos frames tiene:

1. **El selector de moneda pegado al campo "Precio de venta"** (`$` / `US$`) del
   alta y de la ficha, ni el aviso que aparece debajo al cambiarla ("el precio
   no se convierte…"). El código lo derivó de `SelectorDeCategoria`, que vive en
   la misma card y sí está dibujado: mismo alto de 40 px, mismo 13/500, mismo
   `SelectTrigger` de shadcn. Lo único que no sale de ahí es que vaya **pegado**
   al input (sin radio del lado interno y sin separación), que es el tratamiento
   estándar de un input con prefijo y lo que hace legible que la moneda es del
   número de al lado y no un campo aparte.
2. **La banda del total de `/vender` con una línea por moneda.** El frame dibuja
   una sola línea, que sigue siendo exactamente lo que se ve con un carrito en
   pesos; la segunda línea repite el tratamiento de la primera. Lo mismo para el
   subtítulo del Topbar del cobro móvil.
3. **El selector `Cubre` de cada fila de pago**, con su rótulo visible — a
   diferencia de Medio y Moneda, que en la maqueta van sin rótulo. Derivado del
   selector de Medio de esa misma fila; el rótulo se sumó porque "total en
   dólares" sin él no dice si es lo que se entrega o lo que se cubre.
4. **El segundo chip de "Faltan / Sobran"** (uno por moneda) y el rótulo "Total
   a cobrar **en pesos**" del pie del cobro cuando la venta tiene los dos
   totales. Los dos son el mismo tratamiento del control que ya está dibujado,
   repetido o rotulado.
5. **La segunda línea del tile "Total del período" de `/ventas`**, el segundo
   número de la columna Total de una fila, y **la banda "Total en dólares" del
   pie de "Qué se vendió"** en `/ventas/[id]` — que puede convivir con la banda
   de "Cobrado", o sea DOS bandas destacadas a la vez donde la maqueta dibuja
   una. Es la deuda que el comentario del pie de esa pantalla nombra.

**Lo que la maqueta NO tiene que cambiar**, y conviene decirlo para que nadie lo
"arregle" al dibujarlo: **ninguno de estos números se convierte**. Los dos
totales conviven sin sumarse y sin un equivalente en la otra moneda, en el
carrito, en el tile, en la fila y en el pie del detalle. Es la regla del ciclo
entero — fuera de una venta no hay ninguna cotización de la cual derivar el
equivalente, y un número inventado envejece solo. Un frame que dibuje "US$ 300
($ 445.500)" estaría pidiendo justo lo que el ciclo se cuidó de no hacer.

Mismo precedente que las entradas 6, 18, 19, 20 y 21: la maqueta no
**contradice** al código acá, le **faltan** los controles, así que se
construyeron contra lo que el `.pen` ya fija para cada pantalla en vez de
inventar un tratamiento. Si al dibujarlos la maqueta decide otra cosa, manda la
maqueta y se corrige el código.

**Los puntos 1 y 5 quedaron resueltos el 2026-08-30**, cuando `design/arandano.pen`
se actualizó de nuevo — ver
`docs/superpowers/specs/2026-08-30-ventas-por-moneda-y-horarios-design.md`, que
además trae el panel nuevo "Cuándo vende el local" y las dos monedas de "Cómo
entró la plata". **El punto 1**: la maqueta dibuja por primera vez el campo
compuesto de "Precio de venta", con el mismo tratamiento pegado que el código ya
había derivado de `SelectorDeCategoria`, y agrega la medida que faltaba —9 px en
las esquinas externas del campo, contra los 10 px del `rounded-lg` de shadcn que
el código tenía puesto—; ese único desvío lo cerró este mismo ciclo
(`components/selector-de-moneda.tsx`, `app/(app)/inventario/formularios.tsx`).
**El punto 5**: la maqueta dibuja ahora la segunda línea del tile "Total del
período", que el código ya tenía desde el ciclo del precio en dólares
(2026-08-29, Task 11) — acá fue la maqueta la que alcanzó al código, y no al
revés.

**Los puntos 2, 3 y 4 siguen abiertos.** La maqueta de `App / Vender` no se tocó
en esta actualización, así que la banda del total con una línea por moneda, el
selector `Cubre` de cada fila de pago y el segundo chip de "Faltan / Sobran"
siguen sin frame de referencia.

Detectado al construir el ciclo del precio de artículo en dólares (2026-08-29).
Ver `docs/superpowers/specs/2026-08-29-precio-en-usd-design.md`, sección *Las
pantallas*. Resolución parcial de los puntos 1 y 5 verificada contra la maqueta
el 2026-08-30, en el cierre documental del ciclo de las dos monedas y los
horarios.

---

## 24. El panel "Cuándo vende el local" del teléfono, derivado sin frame

`design/arandano.pen` dibuja este panel sólo en `App / Ventas` (nodo
`t93if9`). `Móvil / Ventas` (`nwW2V`) no lo tiene, y el ciclo lo construyó
igual para el teléfono: es información, no un control cuyo destino haya que
inventar —la distinción que dejó escrita el ciclo móvil—, y el dueño de un
local mira el celular más que la computadora.

Lo que se derivó sin referencia: el tratamiento a 390 px (se copió el de
"Cómo se movió" de `Móvil / Artículo ficha`, que es el único gráfico de
barras que la maqueta dibuja en ese ancho) y el segmentado Hora/Día, que en
el teléfono comparte la fila del título de la card.

Y una diferencia deliberada con el frame de escritorio, que no es una
derivación sino una decisión: **la franja horaria sale de los datos**, así que
el panel puede tener más o menos de las doce barras dibujadas.

Detectado al construir el ciclo de las dos monedas y los horarios (2026-08-30).
Ver `docs/superpowers/specs/2026-08-30-ventas-por-moneda-y-horarios-design.md`.

---

## 25. La maqueta no dibuja el desglose Vendido/Cobrado, en ninguna de las tres pantallas

`design/arandano.pen` es anterior a este ciclo, así que no tiene frame para
(1) la columna Total del listado con dos líneas rotuladas, (2) el tile "Total
del período" con rótulos de línea, ni (3) el pie de `/ventas/[id]` con
`Vendido / Recargo / Cobrado`. Las tres formas se derivaron del código.

Lo que se derivó: los rótulos reusan el rol tipográfico que el tile ya
tenía —10 px, bold, uppercase, con tracking—, pintados con `--marca-dim` para
no competir con el rótulo del propio tile. **No agregan ninguna fila nueva a
la escala de `docs/sistema-de-diseno.md`**: es el mismo rol de siempre, en un
lugar donde antes no había ningún rótulo.

**Y la columna Total del listado cambió de ancho, que sí es una medida que la
maqueta fija: de 140 px a 280 px.** Con el desglose, `$ 155.000,00 +
US$ 200,00` no entraba en 140 px y se partía en dos renglones; con el rótulo
encima de cada importe, esa fila terminaba midiendo el doble de alto que sus
vecinas. El ancho salió de `Cliente`, que es `1fr` y venía quedándose con
~1.150 px vacíos al lado. En escritorio el rótulo pasó además a ir **en línea**
con su importe —rótulo a la izquierda, número a la derecha—, así la fila
desglosada mide dos renglones y no cuatro; en el teléfono sigue apilado, que es
lo único que entra a 390 px. Lo pidió el dueño del producto mirando la pantalla
construida.

Y sigue pendiente, de antes de este ciclo y sin que éste lo mueva: que una
persona guarde desde Pencil el `.pen` vivo y lo commitee. El archivo
versionado sigue siendo el del 2026-08-21 (ver la entrada del 2026-08-30 de
`CLAUDE.md`).

Detectado al construir el ciclo del cobrado por moneda (2026-08-31). Ver
`docs/superpowers/specs/2026-08-31-cobrado-por-moneda-design.md`.

---

## 26. ~~La maqueta no dibuja `/bot`, la pantalla entera~~ — DIBUJADA, EN GIT DESDE EL 2026-11-13

**Dibujada el 2026-11-02**, en tres frames: `App / Bot de WhatsApp` (`OiQLY`),
`Móvil / Bot de WhatsApp` (`gk3DK`) y `App / Bot · Sin conectar` (`fP40l`).
Cierra también la entrada 38.

- **El estado conectado**: la card del número con "Desconectar", el segmentado
  del modo con su leyenda, "Números de prueba" con el alta y las dos filas —una
  que ya escribió y otra que no, que es la verificación del número—, los dos
  campos de información con su contador y un solo "Guardar", y a la derecha
  "Este mes" con la barra y el aviso de los clientes sin respuesta en prueba, y
  "Qué contesta".
- **El estado sin conectar** (`fP40l`), con los **tres casos de la card de
  conexión a la vez** —sin conectar, con el número esperando confirmación, y
  sin la integración configurada en el servidor— y "Generar enlace de
  conexión" en el Topbar.
- **La confirmación armada de "Todos"** quedó como variante al lado de la card
  real (`Gmg0q`), que era lo que la entrada 38 pedía decidir: la pastilla
  "Todos" se pinta con el par `--warn`/`--warn-soft` y la leyenda pasa a
  `--foreground` en semibold. Hoy el código sólo cambia la leyenda, sin color:
  **la maqueta propone sumarle el ámbar a la pastilla**. **Construido el
  2026-11-13** (`clasesDePastilla`, en `app/(app)/bot/formularios.tsx`): con la
  confirmación armada, «Todos» va en `--warn`/`--warn-soft` y la pastilla del
  modo actual conserva el fondo pero apaga el texto, como en `Gmg0q`.

**En git desde el 2026-11-13**, con el guardado del `.pen` desde Pencil.

El texto original queda abajo como registro de qué se pidió.

- **Frame**: ninguno. `design/arandano.pen` es anterior al bot de WhatsApp
  (2026-08-29) y no tiene ni el frame de escritorio ni el `Móvil / …`.

**Qué falta.** La pantalla completa: la card de conexión con sus tres estados
—sin conectar, con números esperando confirmación, y conectado—, el switch de
prendido, el textarea de la información del local con su contador, la card de
consumo del mes con su barra, la card que explica qué contesta el bot, y el
disparador "Conectar mi WhatsApp" del Topbar en sus dos anchos.

**Qué hizo el código, y por qué.** No inventó tratamiento nuevo: es exactamente
el mismo caso que la entrada 22 (`/formas-de-pago`), y la respuesta es la misma
—el layout de dos columnas, la card, el título de card y los textos de ayuda
salen de los roles que las otras pantallas ya comparten. Una card
estructuralmente igual a "Los planes del local" con otra tipografía se leería
como un accidente.

Lo que sí quedó derivado sin ninguna referencia, y por eso esta entrada sigue
abierta:

- **Los tres estados de la card de conexión.** La maqueta no dibuja ningún flujo
  de onboarding contra un tercero, así que la progresión "generar enlace →
  confirmar número → conectado" no tiene ni un frame del que copiarse.
- **La card de consumo**, que usa `<Progress>` — un componente que hasta ahora
  sólo aparecía en el panel "Cómo entró la plata" de `/ventas`, y ahí midiendo
  proporciones de un total, no un avance contra un tope.
- **El switch como control principal de una card.** `<Switch>` existe en el
  producto sólo en el diálogo de permisos de `/usuarios`, dentro de una lista.
  Acá es el control único de su card, y la maqueta no tiene un caso así.

**Y a diferencia de la 22, esta pantalla SÍ nace mobile-first.** El ciclo de
`/formas-de-pago` dejó anotado que su tabla no seguía el patrón `lg:contents` y
que su fila de cards colapsaba abajo de ~424 px; acá las dos columnas se apilan
sin prefijo y el ancho fijo del lateral lleva `lg:`. No es rediseño de teléfono
—no hay tabla que convertir en tarjetas— pero tampoco es deuda: la pantalla es
operable en los dos anchos desde el primer commit.

**Sumado el 2026-09-05**: la card de información pasó a tener DOS controles
—el campo "¿A qué se dedica el local?" arriba del textarea, cada uno con su
`<Label>` y su texto de ayuda, y un solo botón Guardar al pie para los dos—.
Sigue sin haber frame de nada de esto. Lo que se derivó es cómo se apilan dos
campos rotulados adentro de una card en la columna ancha: en el resto del
producto los formularios con `<Label>` viven en `/inventario/nuevo` y en la
ficha del artículo, que tienen cards mucho más anchas, así que el espaciado
—`gap-1.5` entre rótulo, control y ayuda— es la primera vez que se usa acá.
El riesgo concreto, que ningún test puede juzgar, es que a 390 px la card
quede apretada con dos rótulos, dos ayudas, el textarea de siete filas y el
contador.

---

## 27. ~~La maqueta no dibuja nada de las unidades por IMEI~~ — DIBUJADA, EN GIT DESDE EL 2026-11-13

**Cierra las entradas 27, 28 y 29 de una**, y con una salvedad que hay que leer
antes de darlas por muertas.

**El 2026-09-03 la maqueta dibujó la feature entera.** Dos frames nuevos —`App
/ Vender · Elegir equipo` (`p8xTy`) y `Móvil / Vender · Elegir equipo`
(`S5RiGU`)— y nodos nuevos en cuatro frames que ya existían: la card "Serie"
(`Voydz`) y la card "Unidades" (`TbqWn`) en `App / Artículo ficha`, sus gemelos
en `Móvil / Artículo ficha`, el bloque de IMEI del alta (`X6lcjF`) en `App /
Artículo nuevo`, y las dos líneas de carrito —con IMEI (`k3dm9`) y sin
identificar (`v6bcUR`)— en `App / Vender`. Los cuatro controles que las
entradas de abajo listaban como derivados sin frame **ya tienen contra qué
compararse**, y de esa comparación salieron nueve correcciones al código, que
están aplicadas (ver `docs/pantallas.md`, secciones `/inventario/[id]` y
`/vender`).

**La salvedad: nada de eso está en `design/arandano.pen`.** Los nodos viven en
el documento abierto en Pencil; el archivo del repo sigue byte a byte igual que
en `823377f`, sin ninguno de esos ids. Es el mismo modo de falla que la entrada
30 registra para `/dashboard` y que la cabecera de este documento explica: el
MCP lee el documento vivo y no persiste. **Mientras el archivo no se guarde y
se commitee, el `.pen` del repo contradice al código** —y por la regla de este
proyecto, aplicada al pie, eso ordenaría revertir las nueve correcciones—.
Hasta entonces esta entrada no es "resuelta" sino "resuelta contra un archivo
que git no tiene".

Lo que resta hacer es de una persona, no de acá: abrir Pencil, guardar
`design/arandano.pen` y commitearlo. `design/LEEME.md` ya quedó actualizado con
los dos frames nuevos.

**Hecho: en git desde el 2026-11-13**, en el mismo guardado que trajo las
entradas 22, 26, 30, 32 y 39 a 43.

**El texto original queda abajo**, sin editar, porque es el registro de qué se
derivó sin frame y con qué criterio — que es justamente lo que el
`git log` no cuenta.

---

- **Frames**: ninguno. `design/arandano.pen` es anterior al ciclo de unidades
  por IMEI (2026-09-02) — que a su vez es posterior al del precio en dólares,
  entrada 23 — y no tiene ni un frame de escritorio ni un `Móvil / …` que
  dibuje algo de esto.

**Qué falta.** Cuatro controles nuevos, en tres pantallas, en ningún ancho:

1. **El switch "Lleva IMEI o número de serie"** de `/inventario/nuevo` y de
   `/inventario/[id]`, con su diálogo que pide los N IMEI cuando el artículo
   ya tiene stock. El código lo derivó del mismo tratamiento de card que ya
   usan `SwitchDeSerie` y sus vecinos —borde, fondo `bg-card`, `Label` más
   texto de ayuda a la izquierda, control a la derecha—, mismo patrón que la
   entrada 26 (`/bot`) ya usó para su propio switch cuando tampoco tenía
   frame. **El diálogo ya no existe** (ciclo "unidades sin identificar",
   2026-09-03): pedía los treinta números de una sentada y no entraba en la
   pantalla, así que el switch prende directo y la captura se mudó a la card
   de Unidades — ver la entrada 28. El switch en sí sigue sin frame.
2. **La card "Unidades"** de `/inventario/[id]`: la lista de IMEI libres, la
   fecha de ingreso de cada uno, el filtro que aparece recién con más de 8, y
   "Dar de baja" con su nota. Se construyó con la misma `CardDelFormulario`
   que arman el resto de las cards de esa pantalla —mismo título, mismo
   borde, mismo padding—, y la fila de cada unidad copia el tratamiento
   `flex-col lg:flex-row` que ya usan las filas de otras listas de este
   producto (mismo criterio de "un solo árbol, no dos presentaciones" que
   dejó escrito el ciclo móvil).
3. **El selector de unidad del carrito**, en `/vender`: el `Dialog` que se
   abre al agregar por nombre un artículo con serie, con la lista de IMEI
   libres para tocar. Es el mismo `Dialog` de shadcn que ya usa el diálogo de
   prender el switch (punto 1) y el de permisos de `/usuarios` — ningún
   tratamiento nuevo, sólo su contenido.
4. **La línea del carrito sin stepper**, también en `/vender`: el recuadro
   con el IMEI que reemplaza a `[−] [valor] [+]` en la línea de un artículo
   con serie. Mide lo mismo que el stepper que reemplaza (`h-9 w-[104px]`,
   mismo borde `border-input`, mismo radio `rounded-[9px]`) para que la fila
   no salte de alto ni de ancho según lleve serie o no — es el mismo
   principio que ya aplicó el chip `Cubre` de la entrada 23: un control nuevo
   ocupa el lugar del que reemplaza, no inventa uno propio. **Este control
   también resultó ser un defecto** (2026-09-03, reporte de un dueño): ese
   lugar era la celda de la columna "Cantidad", así que la fila se leía
   "Cantidad: 355000000000001". Ver la entrada 29.

**Qué NO hizo el código: inventar un tratamiento nuevo.** Los cuatro controles
salen de patrones que esta pantalla, o una vecina, ya tenía dibujados —la
card, el `Dialog`, el switch de card, la fila `flex-col lg:flex-row`—, mismo
precedente que las entradas 19 a 22 y 26: la maqueta no **contradice** al
código acá, sencillamente todavía no llegó a ver la feature.

Detectado al construir el ciclo de unidades por IMEI (2026-09-02). Ver
`docs/superpowers/specs/2026-09-02-unidades-por-imei-design.md`, sección *Lo
que la maqueta no dibuja*.

## 28. ~~La maqueta tampoco dibuja la captura progresiva del IMEI~~ — CUBIERTA POR LA 27

**Ver la entrada 27**: la maqueta del 2026-09-03 dibuja también lo de esta
entrada, con la misma salvedad de que el archivo del repo todavía no lo tiene.

- **Frames**: ninguno, otra vez. `design/arandano.pen` es anterior también al
  ciclo "unidades sin identificar" (2026-09-03).

Esta entrada es la continuación de la 27 y no la reemplaza, porque cuenta algo
distinto: **el ciclo anterior derivó un control que este ciclo BORRÓ.** El
diálogo de N campos del punto 1 de la entrada 27 —derivado sin frame, con el
`Dialog` de shadcn que ya usaba `/usuarios`— resultó ser justamente el defecto:
con treinta unidades no entraba en la pantalla, y exigía tener los treinta
equipos a mano en ese momento. Vale como dato sobre el método, no sólo sobre
este control: **derivar un control sin frame salió bien tres veces y mal una**,
y la que salió mal no se descubrió con un test sino usándolo contra un
inventario real.

**Ese conteo duró un día.** El 2026-09-03, más tarde, un dueño reportó que el
punto 4 de la entrada 27 —el recuadro del IMEI en el lugar del stepper— también
estaba mal, por un motivo distinto y no por su geometría. La cuenta real de ese
ciclo es **dos de cuatro**, y este párrafo queda como registro de lo que era
cierto esa mañana. Ver la entrada 29.

**Qué falta dibujar, hoy:**

1. **El bloque de captura de la card "Unidades"** (`/inventario/[id]`): un
   campo enfocado, con el contador de cuántas quedan sin identificar, que le
   pone el número a la más vieja y se vacía solo para el escaneo siguiente. Se
   derivó del mismo `Input` de shadcn que usa el resto de la pantalla, dentro
   de un recuadro `bg-muted/40` — el mismo tratamiento de "bloque destacado
   adentro de una card" que ya usa el aviso de clave generada de `/usuarios`.
2. **"Corregir" en cada fila de unidad identificada**: el IMEI pasa de ser un
   `<span>` a ser un `<input>` prellenado con su valor actual, con un botón
   `ghost` al lado. Mismo tratamiento de botón secundario que "Dar de baja",
   que ya vive en esa fila.
3. **El tope de alto de la lista de unidades** (`max-h-[420px]
   overflow-y-auto`). El número se derivó —unas ocho filas— y no sale de
   ningún frame: es la respuesta al síntoma que originó el ciclo, ahora que la
   causa (el modal) no está.
4. **La fila "Una sin identificar — quedan N"** del selector de `/vender`: una
   sola fila para todas las que no tienen número, con borde punteado
   (`border-dashed`) para distinguirla de las que sí lo tienen. El punteado es
   lo único verdaderamente nuevo de esta entrada: el resto copia el botón de
   unidad que la entrada 27 ya describe.
5. **El campo de captura en la línea del carrito** (`/vender`), que ocupa el
   mismo lugar y las mismas medidas (`h-9 w-[104px]`) que el recuadro del IMEI
   del punto 4 de la entrada 27 — mismo principio de "un control nuevo ocupa el
   lugar del que reemplaza"—, más la leyenda "IMEI opcional: podés dejarlo en
   blanco y cargarlo después" en la línea de meta, junto al SKU.

Detectado al construir el ciclo "unidades sin identificar" (2026-09-03). Ver
`docs/superpowers/specs/2026-09-03-unidades-sin-identificar-design.md`.

## 29. ~~El IMEI ocupaba el lugar del stepper, y ese lugar tenía un encabezado que decía CANTIDAD~~ — CUBIERTA POR LA 27

**Ver la entrada 27**: la maqueta del 2026-09-03 dibuja también lo de esta
entrada, con la misma salvedad de que el archivo del repo todavía no lo tiene.

- **Frames**: ninguno, todavía. `design/arandano.pen` sigue siendo anterior a
  todo el ciclo de unidades por IMEI (entradas 27 y 28).

Esta entrada no agrega nada nuevo que la maqueta deba dibujar: **corrige un
control que las entradas 27 y 28 ya habían anotado como derivado**, el punto 4
de la 27 y el punto 5 de la 28. El IMEI de la línea del carrito —y el campo
para escanearlo— se dibujaban dentro de la celda de `/vender` cuyo
`columnheader` dice CANTIDAD, así que en escritorio la fila se leía "Cantidad:
355000000000001". Lo reportó el dueño de un local, no un test.

**La lección es sobre el principio con el que se derivaron, no sobre el
tamaño.** Las dos entradas justifican el control diciendo que "ocupa el lugar
del que reemplaza, no inventa uno propio", y como criterio de **geometría** eso
funcionó: la fila no salta de alto ni de ancho según lleve serie o no. Lo que
ese criterio no mira es el **significado** del lugar que se ocupa. Una celda de
una tabla no es sólo un rectángulo: es un rectángulo con un rótulo arriba, y
ese rótulo pasó a mentir. Dicho como regla para el próximo control derivado sin
frame: **heredar el lugar de otro control es heredar también lo que ese lugar
promete.** Donde el lugar tiene un rótulo —una columna, un `fieldset`, una
card con título—, "ocupa el mismo lugar" deja de alcanzar como justificación.

**Dónde quedó cada cosa**: el IMEI y su campo de captura viven ahora en la
línea de meta de la celda del artículo, junto al SKU —que es el otro dato de
identidad de la línea, y donde la leyenda "IMEI opcional…" ya vivía desde la
entrada 28—, y la celda de Cantidad muestra un `1` fijo con el mismo rol
tipográfico que el valor del stepper que reemplaza. Sigue sin haber frame para
nada de esto; lo que cambió es cuál derivación está vigente.

Detectado usando `/vender` contra un inventario real (2026-09-03). Ver
`docs/pantallas.md`, sección `/vender`, *Decisiones*.

---

## 30. `/dashboard`: el `.pen` versionado todavía no tiene los dos frames, y cinco piezas se derivaron sin poder mirarlos en git

**Actualización 2026-11-13**: los dos frames ya están en git, con el guardado
del `.pen` desde Pencil. Lo que queda abierto de esta entrada son las cinco
piezas derivadas de abajo, que siguen sin compararse contra el archivo
versionado.

**Frames**: `App / Dashboard` (nodo raíz `A2Hffo`) y `Móvil / Dashboard`
(`OWGzI`). Existen y se consultaron por MCP mientras el documento estaba
abierto en Pencil —de ahí salen los nodos que citan los specs y el código de
este ciclo (`AP9E6`, `unJCa`, `toCZo`, `ZDHsA`, `TZqEL`, `Y1sSh`, `Db1MT`,
entre otros)—, pero el archivo **versionado** en `design/arandano.pen` sigue
siendo el commit `87973d4` del 2026-08-21, anterior a los dos. Es el mismo
caso que ya dejó anotado el ciclo del cobrado por moneda (CLAUDE.md,
2026-08-30): el MCP de Pencil lee el documento vivo pero no lo persiste, y
guardarlo y commitearlo lo hace una persona. Mientras eso no pase, "el `.pen`
dibuja esta pantalla" es cierto sólo para quien la abrió en el editor, no para
quien mira el repo.

Cinco piezas concretas de este ciclo se derivaron con la maqueta abierta pero
sin poder dejar la comparación escrita en ningún lado que sobreviva al cierre
de Pencil:

- **El selector de moneda de los cuatro paneles** (`SelectorDeMoneda`, Task 11
  de este ciclo): la maqueta lo dibuja, pero como el `.pen` del repo no lo
  tiene, no hay forma de que `test/maqueta.test.ts` —que sólo ata colores, y
  sólo contra lo que SÍ está commiteado— lo alcance a verificar. Mismo
  mecanismo, mismo punto ciego, que ya corre para el resto de la pantalla.
- **El chip de delta a la baja sobre el paño de marca** (`ChipDeDelta` con
  `marca`, en `app/(app)/dashboard/page.tsx`): la maqueta sólo dibuja el
  tile de marca con la variación SUBIENDO. Sin un frame del estado a la baja,
  no hay `--marca-danger` que copiar —y no se inventó uno—: el chip a la baja
  pinta con `var(--marca-foreground)`, el mismo blanco del texto, en vez de
  un rojo que nadie diseñó. Ver el comentario de `ChipDeDelta` en ese mismo
  archivo.
- **El pie del panel de tendencia deja de decir "del mes"** (`pieDeTendencia`,
  `lib/dashboard/tendencia.ts`, Task 9 de este ciclo): la maqueta de
  escritorio sí lo dice, la de teléfono no —los dos frames se contradicen
  entre sí sobre la misma ventana de datos—, y la ventana real son CATORCE
  DÍAS, no un mes. Afirmar "del mes" sobre catorce días sería falso la mitad
  de las veces (cualquier rango que cruce el corte de mes), así que el pie
  quedó sin esa palabra en las dos variantes, aunque una de las dos coincida
  con lo que el `.pen` dibuja.
- **La ventana fija de catorce días misma** no tiene ningún texto en la
  maqueta que la explique más allá de la nota "últimos 14 días" del nodo
  `ZDHsA` — el resto de la explicación de por qué es fija y no responde al
  segmentado de rango (una sola barra con el rango en Hoy no es una
  tendencia) es una decisión de este ciclo, no algo que el `.pen` argumente.
- **"Ticket promedio" no lleva mediana, aunque el pie de ese tile en la
  maqueta sí la dibuja** ("mediana $ 19.400", frame de escritorio). Se sacó en
  la review de esta task porque mezclaba una magnitud distinta bajo el mismo
  tile: la mediana se calculaba ordenando por `Venta.total`, que es sólo la
  mitad EN PESOS de la mercadería a precio de lista, mientras el promedio de
  al lado (`ticketPromedio()`, `lib/dashboard/metricas.ts`) es
  `Σ Pago.monto` —lo COBRADO, con recargo, en las dos monedas—. Una venta en
  dólares cobrada en dólares entra a la mediana como `Venta.total = 0`,
  exactamente el caso en el que `ticketPromedio()` ya decide que afirmar
  "$ 0,00" sería una mentira; y con planes de pago sesga al revés: una venta
  de $10.000 en 12 cuotas al 40 % cobra $14.000, así que el promedio
  ($14.000) y la mediana ($10.000) de la MISMA venta se separarían por el
  recargo, no por ninguna diferencia real entre las ventas del período.
  **El disparador para traerla de vuelta**: que exista una magnitud de "lo
  cobrado por venta" que se pueda ORDENAR en la base sin traer el período
  entero — no una fecha.

---

## 31. La escala del "mil" en el centro de un anillo, derivada

`design/arandano.pen` escribe el centro del anillo de medios como **"$ 8,41 M"**
(nodo `UeW8u`) — abreviado, no el número completo. `abreviarImporte()`
(`lib/formato/mostrar.ts`) sigue esa escala para los millones al pie de la
letra, pero la maqueta **sólo dibuja ese caso**: no hay ningún frame con un
local que haya cobrado, digamos, $925.000 en el período.

Así que el escalón de los miles —`$ 925 mil`— es una decisión de este código y
no del diseño. Se eligió "mil" y no "K" porque el resto del producto habla en
castellano y no en abreviaturas de planilla, y el umbral se puso en diez mil
porque por debajo el número entero entra en el hueco y redondearlo escondería
centavos que alguien puede estar buscando.

**Cómo se llegó acá**: el código mostraba el importe COMPLETO en los dos
centros, y con un local facturando de verdad (`$ 1.339.150,00`) el número se
desbordaba por encima de los gajos y quedaba ilegible sobre el violeta. La
maqueta ya lo había resuelto abreviando; lo que faltaba era seguirla.

**Y de paso se corrigió el otro centro**, que no es una deuda sino un error que
ya está arreglado: el anillo de categorías mostraba el importe de la rama más
grande cuando la maqueta pide el **porcentaje** sobre el nombre de la rama
(nodo `HPuw5`: "44%" / "Celulares"). El importe ya vive en la leyenda, a un
renglón de distancia, así que estaba dicho dos veces — y la copia de más era
justo la que no entraba.

---

## 32. ~~La PWA entera se derivó sin frames: el botón del pie, el diálogo de iOS, la pantalla sin conexión y el ícono~~ — DIBUJADA, EN GIT DESDE EL 2026-11-13

**Dibujada el 2026-11-02**, en dos frames: `Móvil / Sin conexión` (`JeQjJ`) y
`App / PWA · Instalar e ícono (estados)` (`RVTcW`).

- **`/sin-conexion`** a 390 px y a pantalla completa, con los hex crudos que la
  página usa de verdad (`#F6F5F9`, `#171221`, `#4A4358`, `#2A1760`) y no
  variables: es la única pantalla que se sirve **sin la hoja de estilos**, así
  que la maqueta tiene que decir el color literal como lo dice el código.
- **El botón "Instalar app"** en el pie del sidebar, al lado de "Salir", con su
  misma geometría, y la nota de cuándo aparece y cuándo no.
- **El diálogo de iOS**, que era *"el que más se beneficiaría de un frame"*
  según esta misma entrada por no haber precedente de una instrucción de tres
  pasos en el `.pen`. La maqueta la resuelve con **pasos numerados**: un
  círculo de 22 px en `--primary-soft` con el número, el ícono `share` sólo en
  el paso que lo nombra, y el texto al lado. Hoy el código usa un `<ol>` sin
  números visibles —el ícono del primer paso es lo único que marca la línea—:
  **la maqueta propone numerarlos**. **Construido el 2026-11-13** (`PasosDeIos`,
  en `components/shell/instalar.tsx`), con el rol "Número de paso" sumado a la
  escala de `docs/sistema-de-diseno.md`.
- **El ícono del local** en sus tres variantes (192 any, 512 any, 512
  maskable), con la inicial sobre `--marca-deep` y la nota de por qué la misma
  imagen sirve para las dos.

**En git desde el 2026-11-13**, con el guardado del `.pen` desde Pencil.

El texto original queda abajo como registro de qué se pidió.

`design/arandano.pen` es anterior a este ciclo y no dibuja nada de lo que
construye: el botón "Instalar" del `SidebarFooter`, el diálogo con los tres
pasos de iOS, `/sin-conexion`, ni el ícono del local.

Los cuatro se derivaron de patrones que ya existen —la geometría del pie del
sidebar, el `Dialog` de shadcn, el paño de marca del opengraph—, que es lo que
el ciclo del 2026-09-02 hizo con cuatro controles, y ahí **dos de los cuatro
salieron mal** (entradas 28 y 29): uno lo destapó el ciclo siguiente y el otro
lo reportó un dueño usándolo. O sea que derivar no es gratis, y esto no está
confirmado.

El que más se beneficiaría de un frame es el diálogo de iOS: es la única
pantalla del producto que le explica al dueño cómo usar su propio sistema
operativo, y no hay ningún precedente en el `.pen` de cómo se ve una
instrucción de tres pasos.

Y sigue pendiente de antes que una persona guarde y commitee la maqueta viva
desde Pencil: el MCP lee, no persiste.

---

## 33. Los dos tiles de costo se derivaron sin frame, y además le cambian la cuenta de tiles a dos filas que el `.pen` sí dibuja

`design/arandano.pen` es anterior a este ciclo y no dibuja ninguno de los dos:
ni "Costo total" en `App / Artículo ficha` (`y4tEb`) ni "Costo del stock" en
`App / Dashboard` (`A2Hffo`), ni en sus frames móviles.

Eso solo sería el caso de siempre —la maqueta calla, el código deriva, y el
silencio no es una instrucción de borrar nada—. Lo que hace a esta entrada
distinta es que **acá el `.pen` no calla**: dibuja las dos filas de tiles con
una cantidad concreta de tiles, y este ciclo se la cambia. La ficha pasa de
tres a cuatro, el dashboard de cuatro a cinco, y en los dos casos los tiles que
ya estaban se achican para dar lugar al nuevo.

En el teléfono el cambio mejora lo que había: las dos filas usan una grilla de
dos columnas, así que pasan de dejar un tile huérfano a cerrar un 2×2 parejo.
En escritorio no hay frame que diga si cinco tiles de 116 px de alto siguen
siendo legibles, y eso **no está confirmado por nadie** — es lo primero que hay
que mirar en la verificación manual.

La alternativa era un bloque aparte, fuera de la fila de tiles, que no le
tocaría la geometría a ningún frame. Se descartó en el diseño: el número es del
mismo orden que los otros cuatro y sacarlo de la fila lo escondería.

---

## 34. La maqueta no dibuja el botón "Borrar" ni su diálogo, en ningún ancho

- **Frames**: ninguno. `design/arandano.pen` es anterior al ciclo de borrar
  artículo (2026-09-07) — no tiene ni el frame de escritorio ni el `Móvil / …`
  con el botón "Borrar" o su diálogo de confirmación.

**Qué hizo el código, y por qué.** No inventó tratamiento nuevo: el diálogo
(`DialogoDeBorrado`, `app/(app)/inventario/borrar-dialogo.tsx`) se derivó del
mismo `Dialog` de shadcn que ya usan el diálogo de permisos de `/usuarios` y
`DialogoDePlan` de `/formas-de-pago` — mismo `DialogHeader`/`DialogDescription`/
`DialogFooter`, mismo `Button variant="destructive"` como disparador. Ningún
tratamiento visual nuevo, sólo el contenido.

**Dónde se puso, sin frame que lo diga.** A la izquierda de "Desactivar", en
las dos copias (Topbar de escritorio y pie del teléfono): el orden sigue el
mismo criterio ya escrito en el código —"el de la izquierda es el más
destructivo"— y no hay maqueta que lo confirme ni lo contradiga.

Detectado al construir la Task 6 del ciclo de borrar artículo (2026-09-07). Ver
`docs/superpowers/specs/2026-09-07-borrar-articulo-design.md`.

---

---

## 35. `Sitio / Landing`: el rediseño de la landing se apartó de la maqueta entera, por decisión del dueño del producto

- **Frames**: `vDLU8` (`Sitio / Landing`) y `Móvil / Sitio · Landing`

**Es la primera entrada sobre la landing, y es distinta de todas las
anteriores.** Las otras treinta y una dicen "acá el `.pen` se equivocó en un
nodo puntual". Ésta dice que una pantalla entera se rediseñó **fuera** de la
maqueta, a sabiendas, y que la maqueta hay que rehacerla contra el código y no
al revés.

**Por qué.** El dueño del producto marcó tres problemas a la vez —la página se
veía genérica, no convertía, y describía un producto de hace un mes— y eligió
explícitamente el camino de **código primero**, con la maqueta poniéndose al día
después. La regla de este proyecto sigue siendo que el `.pen` manda; lo que
cambia acá es cuál de los dos se escribió primero, y esta entrada existe para
que eso quede registrado en vez de descubrirse dentro de seis meses como una
divergencia sin explicación.

**Qué tiene que redibujarse.** Lo que el código tiene hoy y la maqueta no:

1. **El héroe ya no tiene cromo de navegador.** Se fueron los tres puntitos y
   la barra de URL (nodo `gnbEL`). El dato de la dirección del local bajó a una
   línea de texto propia debajo del carrito.
2. **El carrito se opera.** El frame dibuja un estado de reposo; el código tiene
   botones reales de cantidad y de quitar, un estado vacío con "Reponer la
   venta", y un encabezado de card con "Carrito" y "Reponer". Una maqueta no
   puede dibujar una interacción, pero sí los estados: hacen falta al menos el
   de reposo, el vacío y el de un aviso de stock recién aparecido.
3. **La sección `Muestra` del frame móvil ya no existe.** El carrito sirve los
   dos anchos desde un solo árbol.
4. **Se fue el badge "Hecho para el mercado argentino"** del héroe.
5. **El H1 lleva `font-stretch: 78%`.** Ojo: esto **no se puede representar en
   el schema del `.pen`** —ya está anotado como limitación en `CLAUDE.md`—, así
   que el frame va a seguir mostrando la cara en 100% y la divergencia es
   inevitable. Queda escrito acá para que nadie la "corrija" en el código.
6. **Rubros es un índice de dos columnas con filas separadas por línea**, no la
   grilla de doce tarjetas del nodo `dDugH`. Y cada fila puede llevar un aviso
   de que a ese rubro le falta un módulo ("Turnos, en camino"), que la maqueta
   no dibuja en ningún lado.
7. **La card "Núcleo" (nodo `QeDxe`) y la card "Profesional" (nodo `riAck`) ya
   no son paños de `$ar-primary-deep`.** Núcleo es una banda de papel a todo el
   ancho con el título a la izquierda; Profesional es una card de papel con
   contorno de `$ar-primary`. El motivo es la propia regla escrita en
   `docs/sistema-de-diseno.md`: no puede haber dos superficies de marca en
   secciones consecutivas, y Planes y Cierre lo son.
8. **Los dos módulos "En camino" se ven distintos**, no sólo llevan un chip
   distinto: van sobre `$ar-sunken` sin borde y con el texto un nivel más
   apagado.
9. **El precio de un plan es signo + monto separados**, con la cara angosta de
   la plata (`$ar-display` a 85%), no un titular con el signo pegado.
10. **El copy cambió en el héroe, el cierre, el botón del formulario y el pie.**
    El H2 del Cierre dice ahora "Probalo con tu propio local"; el botón dice
    "Que me escriban" en las dos instancias; el pie perdió "Términos ·
    Privacidad · Estado del servicio".

**Qué NO cambió y conviene no tocar al redibujar**: la grilla 7:9 del héroe, el
alto del Nav, la geometría del botón del Nav, los anchos de sección, el marco
del formulario y la franja del Cierre.

---


## 36. La maqueta no dibuja el campo de detalles ni su card, en ningún ancho

- **Frames**: ninguno. `design/arandano.pen` es anterior al ciclo del detalle
  de venta (2026-09-08) — no tiene ni el frame de escritorio ni el `Móvil / …`
  con el campo del panel de cobro ni con la card del detalle.

**El textarea "Detalles (opcional)"** del panel de cobro de `App / Vender`, bajo
la lista de pagos y arriba del pie. Se derivó de los controles que la propia
card ya dibuja —no hay tratamiento visual nuevo, sólo un control más—. Lo que no
tiene referencia es **cuánto espacio vertical se le puede dar**, y la pregunta
no es la misma en los dos anchos. En escritorio el botón Cobrar sí vive debajo
del textarea, al pie de la card (`hidden … @cobro/venta:flex`), así que lo que
el campo se lleva se lo saca a los totales y al chip de faltante. En el teléfono
ese botón NO está debajo: vive en `PieDeVenta`, que es `sticky bottom-0`, así
que no puede quedar fuera de la vista y el riesgo es el inverso —que sea el
textarea el que quede tapado por ese pie, y cuánto hay que scrollear el panel
para alcanzarlo—. Es el riesgo de presentación que dejó el ciclo, y el frame
tendría que decidir la altura del campo en cada ancho sabiendo esa diferencia.

**La card "Detalles"** de `App / Venta detalle` y de `Móvil / Venta detalle`,
entre "Resumen" y "Zona de riesgo". Se derivó de las cards con formulario de
`/inventario/[id]`. Acá el `.pen` tampoco calla del todo: dibuja esta pantalla
con una cantidad concreta de cards y este ciclo le suma una, así que el reparto
de la columna derecha en escritorio y el orden de la pila en el teléfono
—Resumen, la card nueva, y la Zona de riesgo última en las dos disposiciones—
son derivados y no están confirmados por ningún frame.

Qué haría falta: los dos frames dibujados, y en particular una decisión sobre la
altura del textarea del cobro en cada ancho — en escritorio contra el pie de la
card que va debajo, y en el teléfono contra el pie sticky que lo puede tapar.

Detectado al construir el ciclo del detalle de venta (2026-09-08). Ver
`docs/superpowers/specs/2026-09-08-detalle-de-venta-design.md`.

---

## 37. La maqueta no dibuja el botón "Corregir", ni su diálogo, ni la card "Correcciones", en ningún ancho

- **Frames**: `KEwHe` (`App / Venta detalle`) y `WBV5G`
  (`Móvil / Venta detalle`). `design/arandano.pen` es anterior al ciclo de
  corregir cómo se pagó una venta (2026-09-14): ninguno de los dos dibuja nada
  de esto.

**El frame de escritorio es `KEwHe` y no `NjMl1`**, aunque el docblock de
`app/(app)/ventas/[id]/page.tsx` siga citando el segundo: `NjMl1` es un nodo
"Fila" anidado adentro del frame, sin texto propio — ver la entrada 21, que
existe justamente porque alguien ya había confundido esos dos nodos antes. La
primera versión de esta entrada repitió la confusión y se corrigió verificando
contra esa entrada en vez de contra la memoria, que es la única forma en que una
corrección registrada sirve de algo.

**El botón "Corregir"** en el encabezado de la card "Cómo se pagó". El `.pen`
dibuja esa card con un encabezado que sólo lleva el título, así que el botón no
tiene lugar asignado: se lo puso como `Button variant="outline" size="sm"` con
el `Pencil` de lucide, a la derecha del título, que es la forma que ya tiene el
encabezado con acción de otras cards del producto. Lo que ningún frame confirma
es que ése sea el lugar: la alternativa razonable —al pie de la card, junto al
resto de las acciones de esta pantalla— no se descartó por diseño sino porque el
encabezado es donde el botón queda al lado de lo que corrige.

**El diálogo entero.** Se derivó del `Dialog` de `/usuarios` y de
`/formas-de-pago` —los dos únicos diálogos con formulario que el producto
tiene—, y sus filas de pago, de los controles del panel de cobro de
`App / Vender`. Lo que no tiene referencia es la parte que sólo existe acá:
**cuánto alto puede ocupar el cuerpo en un teléfono**. El código lo resolvió con
`max-h-[85dvh] overflow-y-auto`, un número elegido sin frame, y el riesgo que
deja es el mismo que ya declaró la entrada 36 para el textarea del cobro —que el
control quede fuera de la vista— pero al revés: acá lo que se puede escapar es el
botón de guardar. Con tres pagos a 390 px, ese `85dvh` es una apuesta que nadie
miró todavía.

**La card "Correcciones"**, entre "Detalles" y la "Zona de riesgo". Se derivó de
la línea de tiempo de la bitácora de una orden de trabajo
(`/servicio-tecnico/[id]`), que es el único tratamiento de bitácora que el `.pen`
sí dibuja — pero para otra pantalla, con otro ancho de columna y otro contenido.
Y acá el `.pen` tampoco calla del todo: dibuja esta pantalla con una cantidad
concreta de cards, y este ciclo le suma **otra** —encima de la que ya le había
sumado el ciclo del detalle—, así que el reparto de la columna derecha en
escritorio y el orden de la pila en el teléfono son derivados y no están
confirmados por ningún frame. Dos cosas puntuales que un frame tendría que
decidir: qué pasa con una **nota larga** en la columna de 324 px de escritorio
(hoy no tiene ni truncado ni ancho máximo) y cómo se ven **varias correcciones
apiladas** a 390 px.

Qué haría falta: los dos frames dibujados, con el encabezado de "Cómo se pagó"
con su acción, el diálogo en los dos anchos —y en particular su alto máximo en el
teléfono—, y la card de bitácora con al menos dos entradas y una nota larga.

Detectado al construir el ciclo de corregir cómo se pagó una venta (2026-09-14).
Ver `docs/superpowers/specs/2026-09-14-editar-venta-design.md`.

---

## 38. ~~La maqueta no dibuja el modo del bot ni la card "Números de prueba"~~ — CUBIERTA POR LA 26

**Dibujados el 2026-11-02** junto con el resto de `/bot`: el segmentado, la
card "Números de prueba" con sus dos filas y el formato `112233-4455`, y la
**confirmación armada de "Todos"** como variante (`Gmg0q`) —el único punto que
esta entrada dejaba abierto a decidir—. Ver la entrada 26.

El texto original queda abajo como registro de qué se pidió.

- **Frames**: ninguno. `design/arandano.pen` no tiene la pantalla `/bot` en
  ningún ancho: es anterior al ciclo del bot (2026-08-29).

**El segmentado Apagado · Sólo prueba · Todos** reemplaza al switch de la card
"El bot". Se derivó del `ToggleGroup` del alta de `/usuarios` (nodo `iotGr`),
con las mismas clases. Lo que no tiene referencia es **cómo se ve la
confirmación armada de Todos**: hoy la leyenda de abajo cambia de texto y pasa a
semibold, sin ningún color. Un frame tendría que decidir si ese estado pide más
presencia.

**La card "Números de prueba"**, debajo de "El bot". El campo con su botón se
derivó de los controles de la card de información del local, y las filas de
las de unidades de `/inventario/[id]`. Sin referencia: el apilado del botón
"Quitar" debajo del número en el teléfono y el formato `112233-4455`.

Qué haría falta: la pantalla `/bot` dibujada en los dos anchos, incluida la
leyenda con la confirmación armada.

Detectado al construir el ciclo del modo prueba del bot (2026-09-15). Ver
`docs/superpowers/specs/2026-09-15-bot-modo-prueba-design.md`.

## 39. ~~La maqueta no dibuja `/plan-canje` ni `/plan-canje/valores`~~ — DIBUJADAS, EN GIT DESDE EL 2026-11-13

**Dibujadas el 2026-11-02**, en cuatro frames: `App / Plan canje` (`N5nG0j`),
`Móvil / Plan canje` (`b5nRf`), `App / Plan canje · Valores` (`D8q4nU`) y
`Móvil / Plan canje · Valores` (`KJgi0`).

- **La calculadora** en el caso que más dudas generaba: equipo en dólares y
  tabla en pesos, así que lleva la tercera línea ("El usado en dólares, a
  $ 1.485,00 el dólar"), el campo de cotización con su ayuda completa —incluido
  el "Es la cotización del local de hoy; se puede cambiar"— y la banda de
  `--marca` con rótulo, meta y el importe partido en signo y monto. El equipo
  va **elegido**, con su X para soltarlo.
- **La tabla** con modelos en filas y rangos en columnas, incluida la **fila en
  edición entera** con su "Guardar" y la ayuda de la celda vacía, las celdas
  "—" de lo que no se toma, y las cards de rangos y de moneda —esta última con
  el aviso de que cambiarla no convierte—. En el teléfono la tabla **scrollea
  de costado adentro de su card**, dibujada cortada a propósito y con el pie
  que lo dice.

**En git desde el 2026-11-13**, con el guardado del `.pen` desde Pencil.

El texto original queda abajo como registro de qué se pidió.

- **Frames**: ninguno. Las dos pantallas nacen en el ciclo del plan canje
  (2026-10-18), sin maqueta.

**La calculadora** (`/plan-canje`): dos cards, las tres preguntas a la
izquierda y la cuenta a la derecha, apiladas en el teléfono. La banda de la
diferencia copia la banda del total de `/vender` (nodo `B7teV`): mismo paño de
`--marca`, mismo rótulo de 10 px con tracking 1.4, mismo signo y monto del rol
Importe. Lo que no tiene referencia: la banda con radio propio adentro de una
card (en `/vender` es el pie de la card del carrito), la búsqueda del equipo
como lista debajo del campo y no como el desplegable del mostrador, y el aviso
de "sin cotización".

**La tabla** (`/plan-canje/valores`): modelos en filas y rangos en columnas,
con la fila editable entera en el lugar. Derivada de la tabla de
`/formas-de-pago` (encabezados, celdas, enlaces de acción); las cards de rangos
y de moneda, de la card "Cómo se usa esto" de esa misma pantalla. Sin
referencia: el "Borrar" de doble toque, y la tabla en el teléfono, que scrollea
adentro de su card en vez de volverse tarjetas (misma deuda que la entrada 22).

Qué haría falta: las dos pantallas dibujadas en los dos anchos, incluida la
fila en edición y la calculadora con monedas distintas (el campo del dólar).

Detectado al construir el ciclo del plan canje (2026-10-18). Ver
`docs/superpowers/specs/2026-10-18-plan-canje-design.md`.

## 40. ~~La maqueta no dibuja `/clientes`, la ficha del cliente, ni el campo "Cliente" del cobro~~ — DIBUJADA, EN GIT DESDE EL 2026-11-13

**Dibujada el 2026-11-02**, en cinco frames nuevos: `App / Clientes`
(`K5ANa1`), `Móvil / Clientes` (`W6G2C`), `App / Cliente ficha` (`WmsqC`),
`Móvil / Cliente ficha` (`NIOWh`) y
`App / Clientes · Alta y selector del cobro (estados)` (`OFi8S`).

- **El listado** lleva la fila de filtros (buscador, píldora "Aceptan ofertas",
  "Buscar" y "Exportar CSV" para el dueño), "Cliente nuevo" en el Topbar, el
  aviso del tope de 200, y las filas con el chip "Acepta ofertas", las compras
  y la fecha de alta —incluida la fila sin contacto ("Sin teléfono ni email") y
  la de cero compras—.
- **La ficha**, en dos columnas: Compras —con una anulada, tachada y con su
  chip— y Servicio técnico a la izquierda; Datos editable y "Borrar" a la
  derecha, con la card de borrar en su estado **imposible** ("Tiene 4 compras y
  2 órdenes: no se puede borrar") y el botón apagado. En el teléfono los datos
  van primero, como decide la pantalla.
- **El selector del cobro** en sus **cuatro estados** —vacío, buscando con la
  lista de resultados y el resaltado, elegido con la X para soltarlo, y el alta
  al vuelo con el consentimiento—, más el diálogo "Cliente nuevo" de
  `/clientes`.

Falta todavía el "Asignar"/"Cambiar" de la fila Cliente de `/ventas/[id]`, que
abre un diálogo con el mismo selector: el selector ya está dibujado, el diálogo
que lo envuelve no.

**En git desde el 2026-11-13**, con el guardado del `.pen` desde Pencil.

El texto original queda abajo como registro de qué se pidió.

- **Frames**: ninguno. Las dos pantallas y el campo nacen en el ciclo de la
  solapa Clientes (2026-10-18), sin maqueta.

**El listado** (`/clientes`): la fila de filtros copia la de `/inventario`
(nodo `PmgHg`: buscador, pastilla con checkbox, "Buscar"), con "Exportar CSV" al
lado para el dueño. El listado son filas enlazadas dentro de una card con
título, no una tabla: nombre y contacto a la izquierda, compras y fecha a la
derecha, chip "Acepta ofertas" con el par `ok`/`ok-soft` del chip "Cobrada" de
`/ventas`. Sin referencia: el estado vacío, el aviso del tope.

**La ficha** (`/clientes/[id]`): dos columnas como `/ventas/[id]` (historia a
la izquierda, datos y "Borrar" a la derecha en 360 px), apiladas con los datos
primero en el teléfono. Sin referencia: la card de datos editable entera, las
compras como filas enlazadas con el chip "Anulada", la card "Borrar" con su
explicación cuando hay historia.

**El campo "Cliente" del cobro** (`/vender`, frames `B7teV`/`keRdN`): entre los
pagos y "Detalles (opcional)", que tampoco está dibujado (entrada 36). Un
buscador con "Nuevo" al lado, la lista de resultados debajo del campo, el
elegido como una píldora con una X, y el alta al vuelo como una caja con
nombre, teléfono y el checkbox del consentimiento. En `/ventas/[id]`, el
nombre del cliente de la fila "Cliente" del Resumen pasa a ser un enlace a su
ficha, con "Asignar"/"Cambiar" al lado que abre un diálogo con el mismo
selector.

Qué haría falta: las dos pantallas en los dos anchos, y el paso de cobro de
`/vender` con el campo en sus cuatro estados (vacío, buscando, elegido, nuevo).

Detectado al construir el ciclo de la solapa Clientes (2026-10-18). Ver
`docs/superpowers/specs/2026-10-18-clientes-design.md`.

---

## 41. ~~La maqueta no dibuja la carga de la cotización del dólar, ni el chip viejo, ni lo que la cotización agrega en otras pantallas~~ — DIBUJADA, EN GIT DESDE EL 2026-11-13

**Dibujada el 2026-11-02**, junto con la 42, en el frame `App / Vender · Caja y
dólar (estados)` (`HDzo3`) y en `Móvil / Vender · Caja y dólar (hoja)`
(`af0bP`): los tres chips de dólar (de hoy con borde, viejo en `--warn-soft`
con la fecha, y sin ninguna con «—»), el diálogo en sus tres estados (de hoy
con historial, vieja con la pregunta del tope de cordura y «Sí, cargarla
igual», y sin ninguna / sin permiso), el mismo panel dentro de la hoja del
teléfono, y los cuatro fragmentos derivados (la equivalencia «≈ $ 1.485.000»
de la ficha, la de `/inventario` con la fecha del dólar viejo, el pie del
margen cruzado y la sugerencia ámbar del cobro). **En git desde el 2026-11-13**, con el guardado del `.pen` desde Pencil.

El texto original de la entrada queda abajo como registro de qué se pidió.


- **Frames**: `App / Vender` (nodo `TB7On`, el chip "USD") y `VaHod` (nodo
  `fBLhr`, el chip del cuerpo del teléfono), que dibujan sólo el reposo con un
  valor; `App / Artículo` y el listado de `/inventario`, que no dibujan ningún
  equivalente en pesos.

**El chip de escritorio pasó a ser un botón** que abre un diálogo (420 px,
radio 16, padding 24 — las medidas del selector de unidad de la misma pantalla)
con la vigente en un bloque `--muted` (o `--warn-soft` si es vieja), el campo
"Cotización nueva" con "Cargar", la pregunta del tope de cordura en un bloque
`--warn-soft` con "Sí, cargarla igual", y "Últimas cargas" como una lista con
borde. **El estado viejo** (no es de hoy, o no hay ninguna) pinta el chip con el
par `--warn`/`--warn-soft`, el de "Sin caja", y le suma la fecha. **En el
teléfono** el mismo panel va debajo de la caja en la hoja del Topbar, que pasó a
llamarse "Caja y dólar".

**En otras pantallas**: el pie del tile "Precio de venta" de la ficha y la celda
de precio de la lista de `/inventario` suman, para un artículo en dólares, un
"≈ $ 1.450.000" debajo (con la fecha si la cotización es vieja); el pie del
margen con monedas cruzadas suma "con el dólar a $ 1.450 del 18/10"; y el cobro
suma, debajo de "Cotización", la sugerencia en ámbar "La del local es del 15/10:
$ 1.420".

Qué haría falta: el diálogo en sus estados (de hoy, vieja, sin ninguna, sin
permiso, con la pregunta), el chip viejo en los dos anchos, y las tres líneas
nuevas de las otras pantallas.

Detectado al construir el ciclo de la cotización del dólar (2026-10-18). Ver
`docs/superpowers/specs/2026-10-18-cotizacion-del-dolar-design.md`.

---

## 42. ~~La maqueta no dibuja el efectivo en el chip de caja, el panel de la caja, el cierre con arqueo ni `/caja`~~ — DIBUJADA, EN GIT DESDE EL 2026-11-13

**Dibujado el 2026-11-02**, salvo la pantalla `/caja`: los chips `yLN3A`
(`App / Vender`) y `MP7Iu` (`Móvil / Vender`) ya dicen el efectivo
(«Caja abierta · $ 55.000,00 · US$ 320,00» en escritorio, sin dólares en el
teléfono), y el frame `App / Vender · Caja y dólar (estados)` (`HDzo3`) suma el
chip «Abrir caja», la píldora de apertura con los dólares desplegados y las
**tres vistas del panel** —resumen con el desglose por moneda y los
movimientos, registrar movimiento con sus dos segmentados, y el cierre con
arqueo con la cuenta en vivo (ámbar «Faltan $ 200,00» en pesos, verde «Cuadra»
en dólares)—. `Móvil / Vender · Caja y dólar (hoja)` (`af0bP`) es la misma
cosa dentro de la hoja del Topbar.

**Y `/caja` también quedó dibujada**, el mismo día: `App / Caja` (`Y98IRl`),
`App / Caja · sin cierres` (`xrGAR`) y `Móvil / Caja` (`gmdEq`). Llevan el
filtro desde/hasta con "Filtrar", la card "Cierres de caja" con su conteo, y
una fila por cierre con la ventana del turno, quién abrió y quién cerró, las
seis cifras por moneda —la diferencia en `--warn`/`--warn-soft` cuando no
cuadra—, la nota, los movimientos plegados en un `<details>` (dibujado abierto
en el primer cierre y cerrado en el segundo) y el caso "Cerrada sin arqueo".
En el teléfono las cifras van en dos filas de tres, que es la grilla de 3
columnas del código.

**De paso se arregló el sidebar, que le faltaban cuatro pestañas.** El
componente `Shell/Sidebar` (`WihBP`) tenía siete ítems y la navegación real
(`components/navegacion.tsx`) tiene once: se agregaron **Caja** (`F5QmzI`),
**Clientes** (`dMtbW`), **Plan canje** (`vGQaw`) y **Bot de WhatsApp**
(`ZrYkp`), en el orden del código. Como es el componente, la corrección llega
a **todas** las pantallas que lo instancian.

**En git desde el 2026-11-13**, con el guardado del `.pen` desde Pencil.

El texto original de la entrada queda abajo como registro de qué se pidió.


- **Frames**: `App / Vender` (nodo `yLN3A`, el chip "Caja abierta") y `VaHod`
  (nodo `MP7Iu`, el chip del cuerpo del teléfono), que dibujan sólo el reposo
  con el texto "Caja abierta". `/caja` no tiene frame.

**El chip suma el efectivo actual** ("Caja abierta · $ 55.000,00", y "· US$ …"
si el turno tuvo dólares), con la tipografía de importe y el mismo par
`--ok`/`--ok-soft`, en los dos anchos. **El chip de escritorio abre un diálogo**
(440 px, radio 16, padding 24 — las medidas del diálogo de la cotización de al
lado) con el desglose del efectivo en una tabla de dos o tres columnas (rótulo,
pesos, dólares), la lista de movimientos con borde, y dos botones: "Registrar
movimiento" (outline) y "Cerrar caja" (destructivo). **Registrar** reemplaza el
contenido por dos segmentados (tipo y moneda, sobre `--muted` con la opción
elegida en `--card`), monto y motivo. **Cerrar** lo reemplaza por un bloque con
borde por moneda (esperado, contado, se retira) con la cuenta en vivo —verde
"Cuadra", ámbar "Faltan/Sobran …"—, la nota y "Cerrar la caja". **La apertura**
suma "+ dólares" (ghost) que despliega un segundo campo "US$" en la misma
píldora. **En el teléfono** todo eso va en la hoja del Topbar ("Caja y dólar").

**`/caja`**: Encabezado con el período de subtítulo, el filtro desde/hasta de
`/ventas`, y una card "Cierres de caja" con una fila por cierre: ventana y
quiénes, una grilla de seis cifras por moneda (tres columnas en el teléfono,
seis en escritorio) con la diferencia en `--warn`/`--warn-soft` si no cuadra, y
los movimientos plegados en un `<details>` con borde.

Qué haría falta: el chip con el importe en los dos anchos, el diálogo en sus
tres vistas (resumen con y sin dólares, movimiento, cierre con y sin
diferencia), la apertura con dólares desplegados y la pantalla `/caja` con y
sin cierres.

Detectado al construir el ciclo del arqueo de caja (2026-10-18). Ver
`docs/superpowers/specs/2026-10-18-arqueo-de-caja-design.md`.

---

## 43. ~~La maqueta no dibuja la plata de la orden: ni la card, ni el paso de cobro, ni las columnas del tablero~~ — DIBUJADA, EN GIT DESDE EL 2026-11-13

- **Frames afectados**: `EIUeu` (`App / Servicio Técnico`), `XVOe5` (`App /
  Orden ficha`), `F9BzV` (`Móvil / Servicio Técnico`) y `B3noN` (`Móvil / Orden
  ficha`), todos anteriores al ciclo de la ganancia por orden (2026-11-01).

**Qué faltaba.** El ciclo sumó tres columnas nuevas al tablero (Cobrado, Costo,
Ganancia), el selector de mes del chip Entregado, la fila de totales del mes, la
card "Plata" de la ficha, el paso de cobro al entregar y la forma nueva de
evento de la bitácora. Nada de eso tenía frame: el docblock de `CardPlata`
(`app/(app)/servicio-tecnico/formularios.tsx`) lo decía con todas las letras
—"No tiene nodo en design/arandano.pen; copia el esqueleto de 'Falla declarada
y diagnóstico'"—.

**Qué se dibujó** (2026-11-02, en el documento abierto en Pencil):

- `App / Servicio Técnico · Entregadas del mes` (`vT5wa`) y `Móvil / Servicio
  Técnico · Entregadas del mes` (`hEPqi`): chip Entregado seleccionado,
  selector de mes (`‹ octubre 2026 ›`, con el `›` del mes en curso apagado),
  las tres columnas de plata, la fila de totales, la marca de fila sin datos y
  la nota "1 orden sin costo o cobrado no entra en la ganancia".
- La card "Plata" en `App / Orden ficha` (`FTeaW`) y en `Móvil / Orden ficha`
  (`W1ITP`), en su estado de antes de entregar: costo editable, el presupuesto
  como referencia del cobrado, y "Se calcula al entregar" en la ganancia.
- `App / Orden ficha · Cobro al entregar` (`aTrsw`) y su gemelo móvil
  (`qCMSK`): el paño de estado con el paso "¿Cuánto cobraste?" en lugar de los
  botones de transición, con "Confirmar entrega" y "Volver".
- `App / Orden ficha · Entregada` (`dJigF`) y su gemelo móvil (`w7kK6`): cobrado
  editable, ganancia calculada en `--ok`, la única transición que queda
  (En reparación, la garantía) y —en escritorio— los dos eventos nuevos de la
  bitácora, el de entrega y el de plata con su nota de montos.

**Una decisión de la maqueta que el código todavía no tiene.** El pendiente
"mirar a ojo el ancho de la grilla en escritorio con las columnas de plata"
(cierre del ciclo, `docs/contexto/proximos-pasos.md`) está contestado: con
`lg:grid-cols-[78px_1fr_190px_150px_110px_110px_110px_170px]` la columna
Equipo queda en ~92 px a 1440 y el modelo se parte en tres renglones. La
maqueta propone **Cliente 160, Ingresó 118, las tres de plata 104 y Estado
148**, que le devuelven ~172 px a Equipo sin tocar nada más. **Construido el
2026-11-13**: la grilla con plata es
`lg:grid-cols-[78px_1fr_160px_118px_104px_104px_104px_148px]`, y a 1440 px
Equipo mide 326 px.

**En git desde el 2026-11-13**, con el guardado del `.pen` desde Pencil.

Detectado al revisar qué le faltaba a la maqueta después del ciclo de la
ganancia por orden (2026-11-02). Ver
`docs/superpowers/specs/2026-11-01-ganancia-por-orden-design.md`.

---

## 44. `Sitio / Landing` · Video: el copy describe un video de 2:04 que no existe, y la sección quedó pegada al Hero

- **Frames**: `f3fZZ` (sección `Video` de `Sitio / Landing`) y `EcZt5` (la de
  `Móvil / Sitio · Landing`), más el link "Video" del Nav (`iVm13`).

**El copy.** La maqueta se dibujó el 2026-11-02, antes de que el video
estuviera: dice "Mirá cómo funciona, en 2 minutos", un chip de "2:04 · con
subtítulos, sin audio obligatorio", una bajada sobre "una orden de servicio
técnico y el cierre de caja" y cuatro capítulos —Vender 0:12, Servicio técnico
0:48, Cierre de caja 1:30, Bot de WhatsApp 1:42— con íconos `shopping-cart`,
`wrench`, `wallet` y `bot`. El video real (`public/video/presentacion.mp4`)
dura **36 segundos**, no tiene pista de audio, el texto está escrito en la
imagen y no muestra ni servicio técnico ni cierre de caja. El código
(`app/sitio/video.tsx`, `app/sitio/reproductor.tsx`) dice lo que el video
tiene:

| Pieza | `.pen` | Código |
|---|---|---|
| H2 | Mirá cómo funciona, en 2 minutos | Mirá cómo funciona, en 36 segundos |
| Bajada de escritorio | Una venta completa, una orden de servicio técnico y el cierre de caja, de punta a punta. Sin registrarte y sin dejar un dato. | Una venta que descuenta el stock, el cobro con factura ARCA, la caja en pesos y dólares y el bot de WhatsApp, de punta a punta. Sin registrarte y sin dejar un dato. |
| Bajada del teléfono | Una venta, una orden de servicio técnico y el cierre de caja, de punta a punta. | Una venta, el cobro con factura ARCA y el bot de WhatsApp, de punta a punta. |
| Chip de escritorio | 2:04 · con subtítulos, sin audio obligatorio | 0:36 · sin audio, todo se lee en pantalla |
| Chip del teléfono | 2:04 · con subtítulos | 0:36 · sin audio |
| Capítulos | Vender · 0:12, Servicio técnico · 0:48, Cierre de caja · 1:30, Bot de WhatsApp · 1:42 | Vender · 0:08, Cobrar y facturar · 0:15, Bot de WhatsApp · 0:20, Tu rubro · 0:26 |
| Íconos de capítulo | `shopping-cart`, `wrench`, `wallet`, `bot` | `shopping-cart`, `wallet`, `bot`, `store` |

La geometría, los colores y la estructura son los de los dos frames. El único
color que no es exacto es el de la bajada y los íconos de capítulo: la maqueta
usa el hex suelto `#C9BEE8`, que no es ninguna variable, y el código usa
`--marca-soft` (`#B6A6E8`), el token de la bajada del Cierre.

**El lugar.** En la maqueta, entre el Hero y el Video va la banda "Prueba"
("Alta instantánea", `rWQZy`); el rediseño de la landing la sacó (entrada 35),
así que en el código el Video queda pegado al Hero y su franja de `--marca`
queda al lado de la banda del Total del carrito. `docs/sistema-de-diseno.md`
(*El arándano como superficie*) lo acepta y explica por qué, pero es una
decisión que la maqueta no tomó: cuando se redibuje la landing contra el
código, conviene que el dueño la mire.

**El Nav.** La maqueta tiene cinco links —Qué hace, Video, Rubros, Bot,
Precios— y el código cuatro: no hay sección Bot en la landing de hoy.

**El copy de la columna "Código" lo confirmó el dueño del producto el
2026-11-13**: es el que manda, y la maqueta es la que se pone al día.

Qué haría falta: los textos de la tabla en los dos frames, el ícono `store` en
el cuarto capítulo y, al redibujar la landing, el Video después del Hero.

Detectado al construir la sección Video (2026-11-13).

---

## 45. `App / Artículo ficha`: la maqueta no dibuja "Cargar costo" ni el chip `Costo` del historial

- **Frames**: `y4tEb` (`App / Artículo ficha`) y `T5gME` (su par del teléfono).

**Qué tiene el código y la maqueta no.** Cargar o corregir el costo sin mover
stock (ciclo "cargar costo", 2026-11-30):

1. **El formulario "Cargar costo".** En la ficha de un producto, para quien tiene
   el permiso `COSTOS`, debajo de los tiles y antes de "Ingresar mercadería": una
   card con el rótulo "Costo unitario", el campo compuesto moneda + monto (el
   mismo `SelectorDeMoneda` del ingreso, en la moneda del último costo o, si no
   hay, la del artículo) y un botón secundario. El botón dice **"Cargar costo"**
   si el artículo todavía no tiene ninguno y **"Corregir costo"** si ya lo tiene
   (entonces el rótulo del campo pasa a "Costo correcto"). Componente: `CargarCosto`
   en `app/(app)/inventario/formularios.tsx`.
2. **El chip `Costo` del historial.** Un quinto motivo junto a Venta, Ingreso,
   Ajuste y Anulación: ícono `banknote`, par neutro `bg-muted` /
   `text-foreground-soft` (el de Anulación, porque no es una entrada ni un
   faltante). Su detalle dice "Costo cargado: $ 7.400 c/u · <usuario>" (sin
   `COSTOS`, "Costo cargado · <usuario>"), y su columna "Cambio" muestra una
   raya `—` en vez de un `0`, también en el CSV. "Queda" repite el saldo de la
   fila anterior.

Qué haría falta: la card en los dos frames de la ficha, en sus dos estados del
botón, y la fila `COSTO` en la tabla del historial de `y4tEb` y la tarjeta
equivalente de `T5gME`.

Detectado al construir "Cargar costo" (2026-11-30).

---

## 46. El logo es el arándano con anteojos, no un círculo liso

- **Frames**: el logo del paño del login (`K0PRd` en escritorio, `rkk0s` en el
  teléfono), la marca del Nav de `Sitio / Landing` (`g3oxH`) y la del Pie.

La maqueta dibuja la marca como un **círculo liso** —`--marca-soft` en el
login, `--primary` en la landing— con el texto "Arándano" en Archivo al lado.
El 2026-12-02 la marca tuvo logo propio: un arándano con anteojos y el nombre
`arandano.app`, generado ya en la paleta del sitio (cuerpo `--primary`, corona
`--marca`, tinta `--foreground`). El código pasó al logo y la maqueta quedó
atrás, a propósito.

| Dónde | La maqueta | El código |
|---|---|---|
| Nav de la landing | círculo de 22/26 px + "Arándano" en Archivo | el logo horizontal `arandano.app`, 26/30 px de alto (`public/marca/arandano-logo-horizontal.svg`) |
| Pie de la landing | círculo de 18 px + "Arándano, Buenos Aires" | el personaje de 18 px + el mismo texto |
| Paño del login | círculo de 22/26 px en `--marca-soft` + "Arándano" | el personaje en su variante de fondo oscuro, mismas medidas, + el mismo texto |

Dos cosas que la maqueta no tiene y el código sí, sin frame que las respalde:
la **mascota animada** arriba del texto en la página 404 y en la pantalla sin
conexión, y el **personaje en la tarjeta social** (`app/opengraph-image.tsx`).

Y una diferencia de nombre que conviene decidir al redibujar: el logo escribe
`arandano.app`, en minúscula y en Fredoka (en trazos, no se carga la fuente);
el resto de la maqueta y de la app escribe "Arándano" en Archivo. Hoy conviven
—el logo en la Nav, "Arándano" en el login, el pie y el sidebar—.

Qué haría falta: reemplazar el círculo por el personaje en los tres frames (los
SVG están en el paquete de marca; en el repo, `components/marca/personaje.tsx`
es la geometría), y dibujar la mascota en el 404 y en "sin conexión" si se
quiere que tengan frame.

No se tocó, y sigue igual que en la maqueta: el sidebar de la app (sólo el
texto "ARÁNDANO") y el ícono de la PWA de cada local, que es la inicial del
local y no el logo del producto.

Detectado al sumar el logo y la mascota (2026-12-02).

---

## Cómo agregar una entrada

Cuando un ciclo decida que la maqueta se equivocó, la entrada va acá **y** en el
reporte del ciclo. Lo que no puede pasar es que la decisión viva sólo en
`.superpowers/`, que está gitignoreado y no sobrevive a la rama.
