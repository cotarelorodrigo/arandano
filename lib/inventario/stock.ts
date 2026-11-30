import { Prisma, type Moneda } from '@/generated/prisma/client'
import { enTransaccionDeTenant, type ClienteTx } from '@/lib/tenant/transaccion'
import { excedeEscala, ESCALA_CANTIDAD, ESCALA_DINERO } from '@/lib/ventas/totales'
import { exigirUsuario } from '@/lib/ventas/pertenencia'
import { crearUnidadesEnTx, normalizarLista } from './unidades'
import { ErrorDeInventario, traducirErrorDeBase } from './errores'

type Decimal = Prisma.Decimal

/**
 * El artículo, validado para mover stock.
 *
 * Interna del módulo, no exportada: la Task 4 (`articulos.ts`) escribe su
 * propio camino de alta, que crea el artículo y no lo busca.
 *
 * Devuelve la fila porque `corregirStock` necesita el stock del momento, y ya
 * lo tiene acá adentro de la misma transacción: no hay motivo para pedírselo
 * a Postgres una segunda vez.
 */
async function exigirArticuloConStock(tx: ClienteTx, articuloId: string) {
  const articulo = await tx.articulo.findUnique({ where: { id: articuloId } })
  if (!articulo) {
    throw new ErrorDeInventario(
      'ARTICULO_INEXISTENTE',
      `el artículo ${articuloId} no existe en este tenant`,
    )
  }
  // Un servicio no tiene stock: `lib/ventas/crear.ts` filtra por `esProducto`
  // y no le genera movimientos al venderlo. Darle stock por otra vía crearía
  // un número que después nadie descuenta nunca.
  if (articulo.tipo === 'SERVICIO') {
    throw new ErrorDeInventario(
      'SERVICIO_SIN_STOCK',
      `${articulo.nombre} es un servicio y no lleva stock`,
    )
  }
  return articulo
}

/**
 * Las dos escrituras que todo movimiento hace, juntas y en el mismo orden.
 *
 * Recibe el cliente transaccional en vez de abrir la transacción: es lo que
 * permite que `corregirStock` lea el stock y escriba el movimiento adentro de
 * la misma, que es de donde sale que el delta se calcule contra el número real
 * y no contra el que la pantalla dibujó hace un minuto.
 *
 * El UPDATE es RELATIVO (`increment`) y no absoluto, incluso cuando el llamador
 * conoce el valor final: `SET stock = stock + $1` deja que dos movimientos
 * simultáneos del mismo artículo no se pisen. Un `SET stock = $contado`
 * perdería la venta que haya comiteado en el medio.
 */
async function aplicarMovimiento(
  tx: ClienteTx,
  datos: {
    tenantId: string
    articuloId: string
    delta: Decimal
    motivo: 'AJUSTE' | 'INGRESO'
    usuarioId: string
    nota?: string
    costoUnitario?: Decimal | null
    monedaCosto?: Moneda
    unidadId?: string
  },
): Promise<void> {
  await tx.movimientoStock.create({
    data: {
      tenantId: datos.tenantId,
      articuloId: datos.articuloId,
      delta: datos.delta,
      motivo: datos.motivo,
      usuarioId: datos.usuarioId,
      nota: datos.nota,
      costoUnitario: datos.costoUnitario ?? null,
      // Ausente vale pesos: el default de la columna, escrito acá para que
      // el criterio se lea sin ir al schema. En un movimiento sin costo no
      // significa nada.
      monedaCosto: datos.monedaCosto ?? 'ARS',
      unidadId: datos.unidadId,
    },
  })
  await tx.articulo.update({
    where: { id: datos.articuloId },
    data: { stock: { increment: datos.delta } },
  })
}

/** El costo tiene que ser un número que la columna pueda guardar, o nada. */
function validarCosto(costoUnitario: Decimal | null | undefined): void {
  if (costoUnitario === null || costoUnitario === undefined) return
  if (costoUnitario.lessThan(0)) {
    throw new ErrorDeInventario('COSTO_INVALIDO', 'el costo no puede ser negativo')
  }
  if (excedeEscala(costoUnitario, ESCALA_DINERO)) {
    throw new ErrorDeInventario(
      'ESCALA_EXCEDIDA',
      `el costo tiene a lo sumo ${ESCALA_DINERO} decimales`,
    )
  }
}

/**
 * El movimiento crudo, con su delta y su motivo. Mudada desde
 * `lib/ventas/anular.ts`, donde había quedado por ser la misma task que la
 * escribió — no tiene nada que ver con anular una venta.
 *
 * Sigue pública porque es la vía de escape para un movimiento que las dos
 * funciones de arriba no modelan.
 */
export async function ajustarStock(entrada: {
  tenantId: string
  articuloId: string
  delta: Decimal
  motivo: 'AJUSTE' | 'INGRESO'
  usuarioId: string
  nota?: string
}): Promise<void> {
  const { tenantId, articuloId, delta, motivo, usuarioId, nota } = entrada

  // El tipo de `motivo` sólo protege a los llamadores tipados. Uno que venga de
  // un body JSON ya parseado pasa 'VENTA' sin que TypeScript se entere, y crea
  // un movimiento con motivo VENTA y `ventaId` null: eso rompe la invariante
  // sobre la que está construido el filtro de `anularVenta`
  // (`{ ventaId, motivo: 'VENTA' }`), que da por hecho que todo movimiento
  // VENTA pertenece a una venta.
  if (motivo !== 'AJUSTE' && motivo !== 'INGRESO') {
    throw new ErrorDeInventario(
      'MOTIVO_INVALIDO',
      `ajustarStock sólo acepta AJUSTE o INGRESO, no ${motivo}`,
    )
  }
  if (excedeEscala(delta, ESCALA_CANTIDAD)) {
    throw new ErrorDeInventario(
      'ESCALA_EXCEDIDA',
      `el delta tiene a lo sumo ${ESCALA_CANTIDAD} decimales`,
    )
  }

  try {
    await enTransaccionDeTenant(tenantId, async (tx) => {
      await exigirUsuario(tx, usuarioId)
      await exigirArticuloConStock(tx, articuloId)
      await aplicarMovimiento(tx, { tenantId, articuloId, delta, motivo, usuarioId, nota })
    })
  } catch (e) {
    throw traducirErrorDeBase(e)
  }
}

/**
 * Recibir mercadería. Escribe `costoUnitario` junto con el stock que entra;
 * cargar o corregir el costo SIN mover stock es `cargarCosto`.
 *
 * En un artículo con serie, decir CUÁNTOS entran es obligatorio; decir
 * CUÁLES son, no. Por eso acepta `cantidad` o `imeis`, nunca las dos juntas:
 * con la lista las unidades nacen identificadas, con la cantidad nacen sin
 * identificar y se completan después —cuando aparezca la caja, o al
 * venderlas, que es cuando el equipo está en la mano—. Aceptar las dos a la
 * vez y elegir una dejaría que una pantalla desactualizada suba stock por dos
 * caminos a la vez, que es justo la ambigüedad que este chequeo evita.
 *
 * En un artículo SIN serie, `imeis` directamente no tiene sentido: esa regla
 * no cambia.
 *
 * `monedaCosto` es en qué moneda se pagó `costoUnitario`, y NO se deriva de la
 * del artículo: el formulario la propone, la persona decide. Ausente vale
 * pesos —un formulario cacheado de antes del ciclo del costo en dólares
 * (2026-10-18) manda el costo sin moneda, y lo que quería decir es pesos—.
 * Nunca se convierte.
 */
export async function ingresarStock(entrada: {
  tenantId: string
  articuloId: string
  cantidad?: Decimal
  imeis?: string[]
  usuarioId: string
  costoUnitario?: Decimal | null
  monedaCosto?: Moneda
  nota?: string
}): Promise<void> {
  const { tenantId, articuloId, cantidad, imeis, usuarioId, costoUnitario, monedaCosto, nota } =
    entrada

  validarCosto(costoUnitario)

  try {
    await enTransaccionDeTenant(tenantId, async (tx) => {
      await exigirUsuario(tx, usuarioId)
      const articulo = await exigirArticuloConStock(tx, articuloId)

      // Decir CUÁNTOS entran es obligatorio; decir CUÁLES son, no. Con la
      // lista nacen identificadas; con la cantidad, sin identificar y se
      // completan cuando aparezcan las cajas —o al venderlas, que es cuando
      // el equipo está en la mano.
      if (articulo.llevaSerie) {
        if (imeis !== undefined && cantidad !== undefined) {
          throw new ErrorDeInventario(
            'SERIE_REQUIERE_IMEIS',
            `${articulo.nombre}: mandá la lista de IMEI o la cantidad, no las dos`,
          )
        }
      } else if (imeis !== undefined) {
        throw new ErrorDeInventario(
          'IMEIS_SIN_SERIE',
          `${articulo.nombre} no se maneja por IMEI`,
        )
      }

      const listaNormalizada = imeis ? normalizarLista(imeis) : undefined

      // Un artículo sin serie no exige `imeis` (ver el `else if` de arriba), pero
      // eso deja pasar el llamador que no manda NINGUNO de los dos campos —el
      // tipo lo permite, porque los dos son opcionales de forma independiente,
      // y este chequeo es precisamente para el llamador que TypeScript no ve:
      // un body JSON armado a mano. Sin esto, `cantidadEfectiva` queda
      // `undefined` y el `.lessThanOrEqualTo` de abajo revienta con un
      // `TypeError` crudo, sin código, en una función donde toda otra entrada
      // inválida sale como `ErrorDeInventario`. Mismo espíritu que el
      // `filas.length === 0` de `proximoNumero` en `lib/ventas/crear.ts`.
      if (listaNormalizada === undefined && cantidad === undefined) {
        throw new ErrorDeInventario(
          'CANTIDAD_INVALIDA',
          'hay que decir cuántas unidades entran',
        )
      }

      const cantidadEfectiva = listaNormalizada
        ? new Prisma.Decimal(listaNormalizada.length)
        : (cantidad as Decimal)

      if (cantidadEfectiva.lessThanOrEqualTo(0)) {
        throw new ErrorDeInventario(
          'CANTIDAD_INVALIDA',
          'la cantidad que ingresa tiene que ser mayor que cero',
        )
      }
      if (excedeEscala(cantidadEfectiva, ESCALA_CANTIDAD)) {
        throw new ErrorDeInventario(
          'ESCALA_EXCEDIDA',
          `la cantidad tiene a lo sumo ${ESCALA_CANTIDAD} decimales`,
        )
      }

      if (listaNormalizada) {
        await crearUnidadesEnTx(tx, {
          tenantId, articuloId, imeis: listaNormalizada, usuarioId,
        })
      } else if (articulo.llevaSerie) {
        // Vino la cantidad, no la lista: las unidades nacen sin identificar,
        // una por cada una que entra. La lista no necesita este chequeo —su
        // cantidad de elementos ya es un entero por construcción—, pero acá
        // no hay ninguna lista que contar: sin esto, `Array.from({ length: 2.5
        // })` trunca a 2 unidades mientras el movimiento de abajo suma 2.5 al
        // stock, y la invariante (stock = unidades libres) queda rota en
        // silencio y para siempre, sin más reparo que un UPDATE a mano.
        if (!cantidadEfectiva.equals(cantidadEfectiva.toDecimalPlaces(0))) {
          throw new ErrorDeInventario(
            'SERIE_STOCK_NO_ENTERO',
            `${articulo.nombre} se maneja por IMEI: la cantidad que entra tiene que ser un ` +
              'número entero de unidades',
          )
        }
        await crearUnidadesEnTx(tx, {
          tenantId, articuloId, usuarioId,
          imeis: Array.from({ length: cantidadEfectiva.toNumber() }, () => null),
        })
      }

      await aplicarMovimiento(tx, {
        tenantId,
        articuloId,
        delta: cantidadEfectiva,
        motivo: 'INGRESO',
        usuarioId,
        nota,
        costoUnitario,
        monedaCosto,
      })
    })
  } catch (e) {
    throw traducirErrorDeBase(e)
  }
}

/**
 * Cargar o corregir el costo de un producto sin tocar su stock: el dueño se
 * acuerda del costo después de recibir la mercadería, o se equivocó al
 * tipearlo.
 *
 * Es una fila nueva de `MovimientoStock` con motivo COSTO y delta 0, no un
 * UPDATE: la tabla es append-only y el último costo se lee del movimiento más
 * reciente que lo trae, así que corregir es agregar otro y el anterior queda
 * como historia. Por eso NO pasa por `aplicarMovimiento`, que además
 * incrementa `Articulo.stock` —acá no corresponde— y no se le agrega una rama
 * para esto.
 *
 * El costo es obligatorio (cargar "nada" no es una operación) y se guarda en
 * la moneda en que se pagó, sin convertir nunca. A diferencia de ingresar
 * stock, acepta artículos dados de baja: `exigirArticuloConStock` no mira
 * `desactivadoEn`, y corregir el costo de algo que ya no se vende sigue
 * teniendo sentido porque el historial lo lee.
 */
export async function cargarCosto(entrada: {
  tenantId: string
  articuloId: string
  usuarioId: string
  costoUnitario: Decimal
  monedaCosto: Moneda
}): Promise<void> {
  const { tenantId, articuloId, usuarioId, costoUnitario, monedaCosto } = entrada

  validarCosto(costoUnitario)

  try {
    await enTransaccionDeTenant(tenantId, async (tx) => {
      await exigirUsuario(tx, usuarioId)
      await exigirArticuloConStock(tx, articuloId)
      await tx.movimientoStock.create({
        data: {
          tenantId,
          articuloId,
          delta: new Prisma.Decimal(0),
          motivo: 'COSTO',
          usuarioId,
          costoUnitario,
          monedaCosto,
        },
      })
    })
  } catch (e) {
    throw traducirErrorDeBase(e)
  }
}

/**
 * El recuento: la persona dice cuánto hay, no cuánto falta.
 *
 * El delta se calcula ADENTRO de la transacción. Pedirle el delta al llamador
 * obligaría a leer el stock en la pantalla y restarlo en el navegador, y entre
 * que la pantalla se dibuja y alguien aprieta el botón puede haber pasado una
 * venta: la corrección se calcularía contra un número viejo y dejaría el
 * inventario peor de como estaba.
 */
export async function corregirStock(entrada: {
  tenantId: string
  articuloId: string
  stockContado: Decimal
  usuarioId: string
  nota?: string
}): Promise<void> {
  const { tenantId, articuloId, stockContado, usuarioId, nota } = entrada

  if (stockContado.lessThan(0)) {
    throw new ErrorDeInventario(
      'CANTIDAD_INVALIDA',
      'no se pueden contar menos de cero unidades',
    )
  }
  if (excedeEscala(stockContado, ESCALA_CANTIDAD)) {
    throw new ErrorDeInventario(
      'ESCALA_EXCEDIDA',
      `el conteo tiene a lo sumo ${ESCALA_CANTIDAD} decimales`,
    )
  }

  try {
    await enTransaccionDeTenant(tenantId, async (tx) => {
      await exigirUsuario(tx, usuarioId)
      const articulo = await exigirArticuloConStock(tx, articuloId)

      if (articulo.llevaSerie) {
        throw new ErrorDeInventario(
          'SERIE_SIN_CONTEO',
          `${articulo.nombre} se maneja por IMEI: no alcanza con decir cuántos quedan, hay ` +
            'que dar de baja las unidades que faltan desde la ficha del artículo',
        )
      }

      const delta = stockContado.minus(articulo.stock)
      // Un conteo que confirma lo que ya había no es un evento del inventario.
      // Escribir un movimiento de delta cero ensuciaría el historial que este
      // ciclo construye justamente para poder leerlo.
      if (delta.isZero()) return

      await aplicarMovimiento(tx, {
        tenantId, articuloId, delta, motivo: 'AJUSTE', usuarioId, nota,
      })
    })
  } catch (e) {
    throw traducirErrorDeBase(e)
  }
}

/**
 * Una unidad que sale sin venderse: se robó, se rompió, fue a garantía, estaba
 * mal cargada.
 *
 * Reemplaza a la corrección por conteo para artículos con serie: ahí no alcanza
 * con decir "quedan 4", hay que decir CUÁL se fue.
 *
 * La condición viaja DENTRO del UPDATE, no en un `if` sobre lo que devolvió un
 * `findUnique`: leer y después decidir deja una ventana entre las dos
 * sentencias, y bajo READ COMMITTED dos bajas simultáneas de la misma unidad la
 * leen libre las dos y las dos descuentan. Es el mismo recurso que usa
 * `anularVenta` contra su propia carrera.
 */
export async function darDeBajaUnidad(entrada: {
  tenantId: string
  unidadId: string
  usuarioId: string
  nota?: string
}): Promise<void> {
  const { tenantId, unidadId, usuarioId, nota } = entrada

  try {
    await enTransaccionDeTenant(tenantId, async (tx) => {
      await exigirUsuario(tx, usuarioId)

      const unidad = await tx.unidadDeArticulo.findUnique({ where: { id: unidadId } })
      if (!unidad) {
        throw new ErrorDeInventario(
          'UNIDAD_INEXISTENTE',
          `la unidad ${unidadId} no existe en este tenant`,
        )
      }

      const bajadas = await tx.unidadDeArticulo.updateMany({
        where: { id: unidadId, ventaId: null, bajaEn: null },
        data: { bajaEn: new Date(), bajaNota: nota ?? null, bajaPorId: usuarioId },
      })
      if (bajadas.count !== 1) {
        // Cero filas significa que la unidad ya salió: por una venta o por otra
        // baja. Las dos son "ya no está en la vitrina" y se resuelven igual.
        throw new ErrorDeInventario(
          'UNIDAD_NO_DISPONIBLE',
          `el equipo ${unidad.imei} ya no está en stock`,
        )
      }

      await aplicarMovimiento(tx, {
        tenantId,
        articuloId: unidad.articuloId,
        delta: new Prisma.Decimal(-1),
        motivo: 'AJUSTE',
        usuarioId,
        nota,
        unidadId,
      })
    })
  } catch (e) {
    throw traducirErrorDeBase(e)
  }
}
