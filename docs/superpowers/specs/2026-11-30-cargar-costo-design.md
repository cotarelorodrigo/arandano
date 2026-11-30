# Spec: cargar el costo después, y no vender sin costo

**Fecha**: 2026-11-30

**Origen**: audio de un dueño de local (2026-11-29): *"¿podremos poner para que
yo pueda modificar el costo de algún producto que ya haya sido cargado? Hay
veces que cargamos productos sin el costo porque los chicos no lo tienen o no
han mandado el remito al proveedor, entonces lo tengo que cargar después y no me
deja si no bajo la cantidad de unidades que ingresaron: tengo que poner que hay
cero y cargarlas de vuelta"*. Es la segunda mitad del feedback del 2026-08-28,
que quedó anotada como *La deuda del costo* en
`2026-08-28-categoria-en-la-ficha-design.md`, y el disparador que
`proximos-pasos.md` le había puesto —"que a un dueño le llegue a molestar de
verdad"— se cumplió.

**Cómo se decidió**: lo marcado **(dueño)** lo dijo el dueño del producto en la
conversación. Lo marcado **(llamada propia)** lo decidió quien escribió este
spec y el dueño lo revisa al leerlo.

## El problema

El único que escribe `MovimientoStock.costoUnitario` es `ingresarStock`, que
exige cantidad > 0, más el stock inicial del alta. Mercadería que entra sin
remito queda sin costo, y el único rodeo es corregir el stock a cero y
reingresar las unidades: dos movimientos falsos en el historial por cada remito
que llega tarde. Mientras tanto el producto se vende igual y la venta congela
`VentaItem.costoUnitario = NULL`, así que queda fuera del margen para siempre.

## Lo que cuenta como éxito

- El dueño abre la ficha de un producto ya ingresado, le carga o le corrige el
  costo sin tocar el stock, y lo ve en "Último costo", en la valuación y en el
  historial.
- Un producto que nunca tuvo costo no se puede cobrar, para nadie.
- Ninguna venta nueva de un producto nace sin costo conocido.

## Las decisiones

### 1. Bloqueo duro: un producto sin costo no se vende **(dueño)**

Para todos los roles, sin excepción para el empleado en el mostrador. El dueño
(o quien tenga `COSTOS`) carga el costo y recién ahí se vende. Costo aceptado,
dicho explícito: un producto nuevo ingresado por un empleado sin `COSTOS` no se
puede cobrar hasta que el dueño actúe.

Qué es "sin costo" **(llamada propia, sale del modelo)**:

- Es del **artículo**, no de la tanda: un `PRODUCTO` sin ningún movimiento con
  `costoUnitario` no nulo. Un producto que ya tuvo costo y recibe una tanda sin
  remito sigue vendible, al costo anterior.
- Los `SERVICIO` no se bloquean: no tienen ingreso de mercadería.
- Un costo en dólares cuenta como costo aunque la venta sea en pesos. Que ese
  cruce no se congele en `VentaItem` es el ciclo pendiente del costo en USD, no
  este.
- Costo `0` cuenta como cargado (mercadería bonificada). `validarCosto` ya lo
  acepta hoy.

### 2. El costo tardío es un movimiento nuevo, motivo `COSTO`, delta 0 **(dueño eligió A)**

Ver *Enfoques*. El movimiento lleva `costoUnitario`, `monedaCosto`, usuario y
fecha. El historial lo muestra como "Costo cargado: $ 7.400 c/u".

### 3. Sigue habiendo un solo costo por artículo, el último **(dueño)**

Cargar un costo revalúa **todas** las unidades en stock, no sólo las de la
última tanda; es lo que ya pasa hoy con un ingreso a costo distinto. Las ventas
ya cobradas no se tocan. Costo por tanda (FIFO, promedio ponderado) es otro
ciclo.

### 4. El precio de venta no entra **(dueño preguntó; ya existe)**

Se edita desde la ficha con `ARTICULOS_EDITAR`. Nada que construir.

### 5. Quién carga el costo: permiso `COSTOS` **(llamada propia)**

El mismo permiso que ya guarda ver y cargar costos en el ingreso. No se crea
uno nuevo.

## Enfoques

- **A. Movimiento `COSTO` en el historial — elegido.** Conserva el append-only
  y el `REVOKE UPDATE, DELETE` de `setup-db-roles.sh`. Un solo mecanismo cubre
  completar un costo faltante, corregir uno mal tipeado y cargar costo sin
  stock. Deja registro de cuándo y quién. Cuesta un valor de enum y tocar los
  lectores del último costo.
- **B. Editar la fila del ingreso.** Es lo que el dueño imagina y no toca
  lectores, pero rompe el append-only que justifica la tabla, obliga a reabrir
  `UPDATE` en la base y pierde el quién y el cuándo.
- **C. Costo como columna de `Articulo`.** Coincide con el modelo mental del
  dueño, pero deja dos fuentes de verdad (la columna y los ingresos, con
  moneda) y es el ciclo más grande.

## Qué se construye

1. **Migración aditiva**: `ALTER TYPE motivo_movimiento ADD VALUE 'COSTO'`.
   **Viaja sola, en un deploy anterior al del código** (patch, después minor):
   si el código y el valor salieran juntos y hubiera rollback con filas `COSTO`
   ya escritas, la imagen anterior no sabría leerlas.
2. **`cargarCosto`** en `lib/inventario/stock.ts`: crea el movimiento con
   delta 0, valida con `validarCosto`, sólo para `PRODUCTO`. No toca
   `Articulo.stock`. Acción de servidor detrás de `comoPuede('COSTOS')`.
3. **Una sola función para "último costo"**. Hoy son tres consultas casi
   iguales (tile de la ficha, `valuacionDelTenant`, `crearVenta`) y dos filtran
   `motivo: 'INGRESO'`. Pasan a una función compartida que busca el movimiento
   más reciente con `costoUnitario` no nulo, sea `INGRESO` o `COSTO`. Es la
   misma lección de las dos copias del selector de categoría: una fuente, no
   tres que haya que acordarse de sincronizar.
4. **El bloqueo en `crearVenta`**, adentro de la transacción donde ya busca el
   último costo: un ítem `PRODUCTO` sin costo conocido tira un error con nombre
   propio, que el mostrador traduce a "*<producto>* no tiene costo cargado".
   `crearVenta` es el único creador de ventas y `lib/ventas/editar.ts` no toca
   ítems, así que es el único punto.
5. **El mostrador avisa antes de cobrar**: en el buscador de `/vender` el
   producto sin costo aparece marcado "sin costo" y no se puede agregar. Quien
   tiene `COSTOS` ve el link a la ficha.
6. **La ficha**: botón "Cargar costo" (o "Corregir costo" si ya hay uno) junto
   al tile "Último costo", con monto y moneda. Visible sólo con `COSTOS`.
7. **El listado**: filtro "Sin costo" en `/inventario`, para que el dueño
   encuentre lo que tiene bloqueado. El pie del dashboard ("N artículos sin
   costo") linkea ahí.
8. **El historial y su CSV** muestran el movimiento `COSTO` sin un "+0" de
   cantidad.
9. **El bug del alta**: un alta con costo y sin stock inicial hoy pierde el
   costo en silencio. Pasa a escribir un movimiento `COSTO`.

## Fuera de alcance

- Costo por tanda o promedio ponderado.
- Completar el costo de ventas viejas que ya congelaron `NULL`.
- Congelar en la venta un costo en dólares.
- Órdenes de trabajo: llevan su propio `costo` y no pasan por `crearVenta`.

## Antes del deploy del código

Sin feature flags, el bloqueo llega a todos los locales a la vez. Antes:

- Contar, por tenant en producción, los `PRODUCTO` activos sin costo (consulta
  de sólo lectura). Si son pocos, se avisa a cada local; si son muchos, se
  decide con ese número en la mano antes de deployar.
- Revisar que los datos demo y `sembrar-catalogo-dev.mts` dejen todo producto
  con costo, para que un tenant nuevo pueda vender desde el primer minuto.

## Tests

En las dos direcciones: con costo se vende y sin costo no; un `COSTO` posterior
a un `INGRESO` gana como último costo y uno anterior no; un servicio se vende
sin costo; un empleado sin `COSTOS` no puede cargar costo; el alta con costo y
sin stock conserva el costo.

## Queda a criterio de quien implementa

Los textos exactos de la UI, el nombre del error y de la función compartida, y
si el filtro "Sin costo" es un chip o una opción del selector existente.
