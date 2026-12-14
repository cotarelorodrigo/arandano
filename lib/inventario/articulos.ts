import { Prisma, type Moneda } from '@/generated/prisma/client'
import { enTransaccionDeTenant, type ClienteTx } from '@/lib/tenant/transaccion'
import { excedeEscala, ESCALA_DINERO, ESCALA_CANTIDAD } from '@/lib/ventas/totales'
import { exigirUsuario } from '@/lib/ventas/pertenencia'
import { ALICUOTAS } from '@/lib/facturacion/alicuotas'
import { ErrorDeInventario, traducirErrorDeBase } from './errores'
import { asegurarCategoria, ramaElegida, textoDeCategoria } from './categorias'
import { crearUnidadesEnTx, normalizarLista } from './unidades'

type Decimal = Prisma.Decimal

export type EntradaCrearArticulo = {
  tenantId: string
  // Quién lo dio de alta. Se usa para firmar el movimiento del stock inicial:
  // `MovimientoStock.usuarioId` es obligatorio, y con razón — un movimiento
  // sin autor no se puede auditar.
  usuarioId: string
  nombre: string
  tipo: 'PRODUCTO' | 'SERVICIO'
  precio: Decimal
  sku?: string
  // Sigue llegando como texto libre —"Accesorios · Protección", con el " · "
  // tipeado a mano por quien carga el artículo—, pero ya no se guarda sólo
  // como texto: `asegurarCategoria` lo parte y arma con él la rama del árbol
  // (tabla `categorias`), y el artículo queda apuntando a la hoja. El texto se
  // sigue escribiendo igual mientras dure el expand/contract — es lo que hace
  // que un rollback a la imagen anterior encuentre el dato. Nullable: la
  // mayoría de los artículos que ya existen no la tienen y ninguno se rompe
  // sin ella.
  categoria?: string | null
  /**
   * La rama ELEGIDA del árbol, que es como manda la pantalla desde que existe
   * el panel de categorías. Cuando llega, **gana sobre `categoria`**: el texto
   * pasa a derivarse del nombre de la rama en vez de crearla.
   *
   * Los dos caminos conviven a propósito y no es transitorio: `categoria`
   * (texto) lo sigue usando `scripts/sembrar-catalogo-dev.mts`, y un seed no
   * es una pantalla — pedirle que resuelva ids antes de sembrar sería
   * complicarlo por nada.
   */
  categoriaId?: string | null
  /**
   * En qué moneda está `precio`. Ausente vale pesos, que es lo que era todo
   * artículo antes de este ciclo. Opcional acá y REQUERIDO en `editarArticulo`
   * a propósito: el alta tiene un default sensato, y una edición que omita el
   * campo estaría dejando la moneda vieja sin que nadie lo haya decidido.
   */
  moneda?: Moneda
  /**
   * La alícuota de IVA del artículo, como texto de la lista de `ALICUOTAS`
   * (`'21'`, `'10.5'`). Ausente o `null` es "la del local": el artículo no
   * declara la suya y al facturar usa `ConfiguracionFiscal.alicuotaPorDefecto`.
   * Opcional acá y REQUERIDA en `editarArticulo` por la misma razón que
   * `moneda`: el alta tiene un default sensato, la edición no.
   */
  alicuotaIva?: string | null
  stockInicial?: Decimal | null
  costoUnitario?: Decimal | null
  /**
   * En qué moneda se pagó `costoUnitario` (ciclo del costo en dólares,
   * 2026-10-18). Ausente vale pesos, igual que en `ingresarStock` y por la
   * misma razón. NO sigue a `moneda`: la pantalla propone la del precio, pero
   * un artículo en dólares comprado en pesos es un caso real y la decisión es
   * de quien carga.
   */
  monedaCosto?: Moneda
  /**
   * El comprobante con el que entró la mercadería. No es una columna: va como
   * NOTA del movimiento de stock inicial, que es exactamente para lo que
   * `MovimientoStock.nota` existe y lo que el ingreso de mercadería de la
   * ficha ya hace.
   */
  facturaProveedor?: string | null
  /** Si el artículo se maneja por unidad identificada. Sólo PRODUCTO. */
  llevaSerie?: boolean
  /**
   * Los IMEI escaneados con los que nace, una parte —o todo, o nada— del
   * total. Con `llevaSerie` y `stockInicial` presente, éste último GOBIERNA
   * la cantidad; lo que la lista no cubre nace sin identificar, y una lista
   * más larga que el stock se rechaza (no se pueden identificar equipos que
   * no entraron). Sin `stockInicial`, la cantidad es la longitud de la
   * lista, que es el comportamiento de siempre.
   */
  imeis?: string[]
}

/**
 * El texto de categoría tal como se guarda.
 *
 * Vacío o sólo espacios va como NULL y no como cadena vacía: son la misma "no
 * hay categoría" y el listado y la ficha sólo tienen que chequear un caso, no
 * dos. Desde que existe el árbol, además NORMALIZA a la forma canónica de la
 * rama —ver `textoDeCategoria`—, así el texto y `categoria_id` nunca se
 * contradicen mientras los dos convivan.
 */
const limpiarCategoria = textoDeCategoria

/** La nota del movimiento de stock inicial, con el comprobante si lo hay.
 *  Concatenada y no en un campo propio: `MovimientoStock.nota` es texto libre
 *  a propósito, y el historial de la ficha ya lo muestra tal cual. */
function notaDelStockInicial(factura: string | null | undefined): string {
  const limpia = factura?.trim()
  return limpia ? `stock inicial · ${limpia}` : 'stock inicial'
}

// Cuántas veces se salta el correlativo antes de rendirse. Agotar cinco
// seguidos significa que alguien tipeó a mano una racha de códigos con esta
// misma forma, y ahí el mensaje de error es mejor respuesta que seguir
// contando para siempre.
const INTENTOS_SKU = 5

function exigirNombre(nombre: string): string {
  const limpio = nombre.trim()
  if (limpio === '') {
    throw new ErrorDeInventario('NOMBRE_VACIO', 'el artículo necesita un nombre')
  }
  return limpio
}

/**
 * La alícuota como la guarda la columna, o `null` si el artículo no declara la
 * suya. Contra `ALICUOTAS` y no sólo contra el CHECK de la base: el CHECK ya
 * impide un valor inválido, pero lo diría con un error de Postgres que ninguna
 * pantalla sabe mostrar.
 */
function exigirAlicuota(valor: string | null | undefined): Decimal | null {
  if (valor === null || valor === undefined) return null
  if (!(ALICUOTAS as readonly string[]).includes(valor)) {
    throw new ErrorDeInventario(
      'ALICUOTA_INVALIDA',
      `la alícuota de IVA tiene que ser una de: ${ALICUOTAS.join(', ')}`,
    )
  }
  return new Prisma.Decimal(valor)
}

function exigirPrecio(precio: Decimal): void {
  if (precio.lessThan(0)) {
    throw new ErrorDeInventario('PRECIO_INVALIDO', 'el precio no puede ser negativo')
  }
  if (excedeEscala(precio, ESCALA_DINERO)) {
    throw new ErrorDeInventario(
      'ESCALA_EXCEDIDA',
      `el precio tiene a lo sumo ${ESCALA_DINERO} decimales`,
    )
  }
}

/**
 * El correlativo del SKU. Un `UPDATE … RETURNING` y no un `count()` de
 * artículos: contar les daría el mismo número a dos altas concurrentes, y con
 * `desactivadoEn` en juego llegaría a repetir uno ya usado.
 *
 * **A propósito distinto de `proximoNumero` (lib/ventas/crear.ts), aunque el
 * `UPDATE … RETURNING` se vea igual.** `proximoNumero` corre DENTRO de la
 * transacción que crea la venta, y ahí eso es lo correcto: si la venta falla,
 * todo se deshace junto, número incluido, y `Venta.numero` nunca tiene
 * huecos — CLAUDE.md lo pide así porque la gente dice "la venta 123" por
 * teléfono. Acá, en cambio, el llamador (`crearArticulo`) ejecuta esta
 * función en SU PROPIA transacción, separada de la que hace el `INSERT` del
 * artículo, y la comitea antes de intentarlo. Es a propósito: si el `UPDATE`
 * viviera adentro de la transacción del `INSERT`, un choque de unicidad
 * abortaría las dos sentencias juntas —el avance del contador incluido— y el
 * reintento de `crearArticulo` volvería a pedir el mismo número para
 * siempre, en un bucle que no converge.
 *
 * La consecuencia que compra esa separación: **la secuencia de SKU puede
 * tener huecos.** Un número que ya comiteó se pierde igual si el alta falla
 * después por otra razón —un `USUARIO_INEXISTENTE`, un desborde, una
 * conexión caída—, porque para entonces ya no hay vuelta atrás posible sobre
 * el contador. Eso es aceptable acá y no en `proximoNumero` por lo que es
 * cada número: el SKU es un código opaco que nadie cuenta ni nombra por
 * teléfono, así que un hueco no cuesta nada; el número de venta si.
 * Armonizar las dos funciones —hacia cualquiera de los dos lados— rompe una
 * de las dos garantías.
 */
async function proximoSku(tx: ClienteTx, tenantId: string): Promise<string> {
  const filas = await tx.$queryRaw<{ proximo: number }[]>`
    UPDATE tenants
       SET proximo_sku_articulo = proximo_sku_articulo + 1
     WHERE id = ${tenantId}::uuid
    RETURNING proximo_sku_articulo - 1 AS proximo
  `
  // Cero filas significa que el tenant no existe, o que existe y RLS no lo deja
  // ver —que para el motor es lo mismo—. Sin este guard, `filas[0]` es
  // `undefined` y el llamador recibe un TypeError en vez de un
  // ErrorDeInventario, justo en la única línea que habla SQL crudo.
  if (filas.length === 0) {
    throw new ErrorDeInventario('TENANT_INEXISTENTE', `el tenant ${tenantId} no existe`)
  }
  return `A-${String(filas[0].proximo).padStart(4, '0')}`
}

/**
 * Si el error es la unicidad de `(tenant_id, sku)` y no otra cosa.
 *
 * `meta.target` NUNCA se puebla acá: `lib/db.ts` conecta SIEMPRE por
 * `@prisma/adapter-pg` (este archivo y producción, no hay otro motor), y con
 * ese adapter Prisma 7 arma el `meta` de un error del adapter como
 * `{ driverAdapterError }`, no con `target` como hace el motor nativo.
 *
 * El equivalente estructurado SÍ existe, un nivel más adentro: para `23505`
 * (unique_violation), `@prisma/adapter-pg` parsea el `DETAIL` que manda
 * Postgres y arma `cause.constraint = { fields: [...] }` con los nombres de
 * columna — el mismo dato que `meta.target`, a otra profundidad. Leer eso, y
 * no rasguñar un nombre de índice del mensaje de texto, es lo que no se
 * rompe en silencio si algún día cambia cómo Postgres o Prisma arman esa
 * frase.
 *
 * Bajo `arandano_app` —el único rol con el que `lib/db.ts` conecta, acá y en
 * producción— `cause.constraint.fields` está SIEMPRE ausente. No es un borde:
 * es la rama que corre en todos los casos, en este deploy. La causa es RLS,
 * no los `GRANT`: `arandano_app` sí tiene `SELECT` sobre `articulos`
 * (`scripts/setup-db-roles.sh` se lo otorga sobre todas las tablas), pero
 * Postgres retiene el `DETAIL` del error —y con él, `fields`— cuando la
 * policy de RLS aplica al rol que corre la consulta. Comprobado en vivo
 * contra `arandano-dev-postgres-1`: el mismo INSERT duplicado como
 * `arandano_app` no trae ningún `DETAIL` ni con `VERBOSITY verbose`; como
 * superusuario con `BYPASSRLS` sí lo trae.
 *
 * Así que lo que sostiene esta función, hoy, es el argumento de qué otras
 * unicidades pueden chocar adentro de esta transacción. `articulos` tiene UNA
 * sola (`@@unique([tenantId, sku])`) y `movimientos_stock` ninguna — pero
 * `unidades_articulo` SÍ tiene la suya, el índice parcial
 * `unidades_articulo_imei_libre`, y desde que el alta carga unidades
 * (`crearUnidadesEnTx`) esa tabla se escribe en esta misma transacción. Lo que
 * mantiene la premisa en pie no es que no haya una segunda unicidad: es que
 * **`crearUnidadesEnTx` traduce su propio P2002 a `IMEI_REPETIDO` antes de
 * relanzarlo**, así que el choque del IMEI nunca llega hasta acá como P2002.
 *
 * Esa dependencia es real y conviene tenerla escrita, porque es la que se
 * rompe sola: si alguna vez esa traducción se saca, un IMEI repetido vuelve a
 * llegar como P2002 con `fields` ausente, esta función devuelve `true` y el
 * alta reporta un choque de SKU que no ocurrió —con SKU autogenerado, además,
 * quemando los cinco intentos y sus números—. Es el defecto que tuvo esta rama
 * (hallazgo I2 de la review) y por el que la traducción vive donde vive.
 *
 * El chequeo de `campos` queda como red LATENTE, no activa: para el día que
 * aparezca una segunda unicidad en `Articulo`, o que esto corra bajo un rol no
 * sujeto a RLS —una migración, un script de mantenimiento—, donde `fields` sí
 * puede llegar poblado y discriminar de verdad.
 */
function esSkuRepetido(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') return false
  const campos = (
    e.meta as { driverAdapterError?: { cause?: { constraint?: { fields?: string[] } } } } | undefined
  )?.driverAdapterError?.cause?.constraint?.fields
  return campos === undefined || campos.includes('sku')
}

/**
 * Alta de artículo, con su stock inicial si lo tiene.
 *
 * **El reintento envuelve a la transacción entera y no vive adentro**, y eso no
 * es estilo: una violación de unicidad ABORTA la transacción en Postgres, así
 * que después del error ninguna sentencia más funciona sobre esa conexión.
 * Reintentar adentro fallaría con "current transaction is aborted".
 *
 * **Y el número del SKU se pide en SU PROPIA transacción, separada de la que
 * crea el artículo.** Si el `UPDATE` de `proximoSku` viviera en la misma
 * transacción que el `INSERT`, un choque de unicidad haría ROLLBACK de las dos
 * sentencias juntas —el avance del contador incluido—, porque eso es lo que
 * significa que la transacción entera se aborte. El reintento volvería a pedir
 * exactamente el mismo número, una y otra vez, hasta agotar los intentos sin
 * moverse nunca: el contador NO "ya avanzó" si la transacción que lo avanzó
 * nunca comiteó. Separar el `UPDATE` en su propia transacción, que comitea
 * apenas se ejecuta, es lo que hace que cada intento pida un número distinto.
 *
 * Sólo se reintenta el SKU AUTOGENERADO. Uno tipeado a mano que choca devuelve
 * `SKU_REPETIDO` sin más: cambiarle el código al que lo escribió sería decidir
 * por él.
 */
export async function crearArticulo(
  entrada: EntradaCrearArticulo,
): Promise<{ id: string; sku: string }> {
  const { tenantId, usuarioId, tipo, precio, stockInicial, costoUnitario, llevaSerie } = entrada
  const categoria = limpiarCategoria(entrada.categoria)

  const nombre = exigirNombre(entrada.nombre)
  exigirPrecio(precio)
  const alicuotaIva = exigirAlicuota(entrada.alicuotaIva)

  const skuTipeado = entrada.sku?.trim()

  // Los chequeos de unidades por IMEI, antes que cualquier otra cosa: un
  // artículo con serie no tiene un stock que se tipee, y uno sin serie no
  // tiene unidades que cargar. `normalizarLista` corre acá, no adentro de la
  // transacción de más abajo — un IMEI repetido falla sin siquiera pedir un
  // SKU.
  //
  // **`stockInicial` YA NO se prohíbe junto a `llevaSerie`** (Task 5 del
  // ciclo "unidades sin identificar"): pasa a ser el número que gobierna la
  // carga PROGRESIVA — el principio de este ciclo es que el IMEI se captura
  // cuando el equipo está en la mano, así que escanear menos que el stock es
  // el caso normal, no un error.
  if (llevaSerie) {
    if (tipo === 'SERVICIO') {
      throw new ErrorDeInventario(
        'SERVICIO_SIN_STOCK',
        'un servicio no puede llevar IMEI: no tiene stock que identificar',
      )
    }
  } else if (entrada.imeis !== undefined) {
    throw new ErrorDeInventario(
      'IMEIS_SIN_SERIE',
      'este artículo no se maneja por IMEI: prendé el switch antes de cargar unidades',
    )
  }
  // Normalizada ACÁ, fuera de la transacción: si hay un IMEI vacío o
  // repetido, el alta falla antes de pedir un SKU o tocar la base.
  const listaImeis = llevaSerie ? normalizarLista(entrada.imeis ?? []) : undefined

  if (stockInicial !== null && stockInicial !== undefined) {
    if (tipo === 'SERVICIO') {
      throw new ErrorDeInventario(
        'SERVICIO_SIN_STOCK',
        'un servicio no lleva stock: dejá el stock inicial vacío',
      )
    }
    if (stockInicial.lessThan(0)) {
      throw new ErrorDeInventario('CANTIDAD_INVALIDA', 'el stock inicial no puede ser negativo')
    }
    if (excedeEscala(stockInicial, ESCALA_CANTIDAD)) {
      throw new ErrorDeInventario(
        'ESCALA_EXCEDIDA',
        `el stock inicial tiene a lo sumo ${ESCALA_CANTIDAD} decimales`,
      )
    }
    // Con serie, el stock inicial es una cantidad de UNIDADES: mismo chequeo
    // que ya hace `ingresarStock` cuando llega la cantidad sin lista.
    if (llevaSerie && !stockInicial.equals(stockInicial.toDecimalPlaces(0))) {
      throw new ErrorDeInventario(
        'SERIE_STOCK_NO_ENTERO',
        'un artículo con IMEI necesita un stock inicial entero: es una cantidad de unidades',
      )
    }
  }
  if (costoUnitario !== null && costoUnitario !== undefined) {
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
   * Cuántas unidades nacen, con serie. El stock inicial —cuando llega— es el
   * que MANDA: gobierna el total, y los IMEI escaneados identifican una parte
   * de él (o todos, o ninguno). Sin `stockInicial`, la cantidad es la
   * longitud de la lista, que es el comportamiento de siempre.
   *
   * Más IMEI que stock inicial se rechaza: no se pueden identificar equipos
   * que no entraron.
   */
  let cantidadUnidades: Decimal | undefined
  if (llevaSerie) {
    const cantidadImeis = new Prisma.Decimal(listaImeis!.length)
    if (stockInicial !== null && stockInicial !== undefined) {
      if (cantidadImeis.greaterThan(stockInicial)) {
        throw new ErrorDeInventario(
          'SERIE_CONTEO_NO_COINCIDE',
          // El caso que más lo dispara no es un error de conteo sino un
          // celular dual SIM con sus dos IMEI escaneados (mundopcell,
          // 2026-09-15): el mensaje lo nombra, porque "no se pueden identificar
          // equipos que no entraron" no le dice nada a quien tiene UN equipo
          // en la mano.
          `la cantidad es ${stockInicial} y cargaste ${listaImeis!.length} IMEI. Cada equipo ` +
            'lleva un solo IMEI: si es dual SIM, cargá sólo el primero. Si de verdad entraron ' +
            `${listaImeis!.length} equipos, poné ${listaImeis!.length} en la cantidad`,
        )
      }
      cantidadUnidades = stockInicial
    } else {
      cantidadUnidades = cantidadImeis
    }
  }

  for (let intento = 1; intento <= INTENTOS_SKU; intento++) {
    // Transacción propia y ya comiteada al volver: si el INSERT de más abajo
    // choca, este número no se pierde con el rollback de esa otra transacción.
    const sku = skuTipeado && skuTipeado !== ''
      ? skuTipeado
      : await enTransaccionDeTenant(tenantId, (tx) => proximoSku(tx, tenantId))

    try {
      return await enTransaccionDeTenant(tenantId, async (tx) => {
        await exigirUsuario(tx, usuarioId)

        // Antes del create y en la MISMA transacción: si el alta se cae por
        // el choque de SKU de más abajo, la rama recién creada se va con el
        // rollback en vez de quedar colgando vacía en el árbol.
        //
        // Con `categoriaId` no se crea nada: la rama ya existe y sólo se toma
        // su nombre para el texto. Sin él, el texto libre la crea, que es el
        // camino que usa el seed.
        const rama = entrada.categoriaId
          ? await ramaElegida(tx, entrada.categoriaId)
          : { id: await asegurarCategoria(tx, tenantId, categoria), texto: categoria }

        const articulo = await tx.articulo.create({
          data: {
            tenantId, sku, nombre, tipo, precio,
            moneda: entrada.moneda ?? 'ARS',
            alicuotaIva,
            categoria: rama.texto,
            categoriaId: rama.id,
            llevaSerie: llevaSerie ?? false,
          },
        })

        // El stock inicial NO se escribe en la columna: nace como movimiento,
        // en esta misma transacción. La invariante del motor es que el stock
        // es la suma de sus movimientos, y un artículo que nace con 5 sin nada
        // que lo explique es justo la pregunta que la tabla append-only existe
        // para poder responder.
        //
        // Con `llevaSerie`, el stock nace de `cantidadUnidades` (arriba): el
        // stock inicial si llegó, o la longitud de la lista si no. Las
        // unidades que no llegaron identificadas nacen SIN IMEI —se completan
        // después, cuando el equipo está en la mano—, rellenando con `null`
        // hasta completar el total. Con cantidad cero —el caso normal: se
        // carga el modelo antes de que llegue la mercadería— no hay nada que
        // mover, ni unidades ni ingreso: el costo, si llegó, se guarda más abajo.
        let creoIngreso = false
        if (cantidadUnidades && cantidadUnidades.greaterThan(0)) {
          const faltan = cantidadUnidades.toNumber() - listaImeis!.length
          const imeisCompletos: (string | null)[] = [
            ...listaImeis!,
            ...Array.from({ length: faltan }, () => null),
          ]
          await crearUnidadesEnTx(tx, {
            tenantId, articuloId: articulo.id, imeis: imeisCompletos, usuarioId,
          })
          await tx.movimientoStock.create({
            data: {
              tenantId,
              articuloId: articulo.id,
              delta: cantidadUnidades,
              motivo: 'INGRESO',
              usuarioId,
              costoUnitario: costoUnitario ?? null,
              monedaCosto: entrada.monedaCosto ?? 'ARS',
              nota: notaDelStockInicial(entrada.facturaProveedor),
            },
          })
          await tx.articulo.update({
            where: { id: articulo.id },
            data: { stock: { increment: cantidadUnidades } },
          })
          creoIngreso = true
        } else if (!llevaSerie && stockInicial && stockInicial.greaterThan(0)) {
          await tx.movimientoStock.create({
            data: {
              tenantId,
              articuloId: articulo.id,
              delta: stockInicial,
              motivo: 'INGRESO',
              usuarioId,
              costoUnitario: costoUnitario ?? null,
              monedaCosto: entrada.monedaCosto ?? 'ARS',
              nota: notaDelStockInicial(entrada.facturaProveedor),
            },
          })
          await tx.articulo.update({
            where: { id: articulo.id },
            data: { stock: { increment: stockInicial } },
          })
          creoIngreso = true
        }

        // Producto con costo y sin nada que ingresar (el modelo se carga antes
        // de que llegue la mercadería): el costo no puede viajar en un INGRESO
        // que no existe, así que se guarda como movimiento COSTO de delta 0,
        // el mismo que usa `cargarCosto` después. Antes se perdía en silencio.
        // Un costo de 0 cuenta como costo: se compara con null, no se mira si
        // es "falso". Un servicio no lleva costo ni movimientos.
        if (tipo === 'PRODUCTO' && !creoIngreso && costoUnitario !== null && costoUnitario !== undefined) {
          await tx.movimientoStock.create({
            data: {
              tenantId,
              articuloId: articulo.id,
              delta: new Prisma.Decimal(0),
              motivo: 'COSTO',
              usuarioId,
              costoUnitario,
              monedaCosto: entrada.monedaCosto ?? 'ARS',
            },
          })
        }

        return { id: articulo.id, sku }
      })
    } catch (e) {
      if (!esSkuRepetido(e)) throw traducirErrorDeBase(e)
      // Tipeado a mano: es un choque real y quien lo escribió tiene que verlo.
      if (skuTipeado && skuTipeado !== '') {
        throw new ErrorDeInventario('SKU_REPETIDO', `el código ${skuTipeado} ya está usado`)
      }
      // Autogenerado: alguien tipeó a mano un código con esta forma. Se saltea
      // y se prueba con el siguiente; el contador ya avanzó.
      if (intento === INTENTOS_SKU) {
        throw new ErrorDeInventario(
          'SKU_REPETIDO',
          'no se pudo generar un código libre: escribí uno a mano',
        )
      }
    }
  }
  // Inalcanzable: el for de arriba retorna o tira. Existe para que TypeScript
  // vea un retorno en todos los caminos.
  throw new ErrorDeInventario('SKU_REPETIDO', 'no se pudo generar un código libre')
}

/**
 * El tipo NO está y no es un olvido: ver el comentario del test.
 *
 * **`categoriaId` es la rama ELEGIDA, y va requerido, no opcional.** Antes este
 * parámetro era `categoria?: string | null` —texto libre— y su `undefined`
 * significaba "no toques la categoría". Esa tri-estado existía por una sola
 * razón: era la forma de que alguien con `ARTICULOS_EDITAR` y sin `CATEGORIAS`
 * no creara ramas al vuelo tipeando. Desde que la categoría se ELIGE de un
 * árbol que ya existe no hay nada que crear, así que la distinción se quedó sin
 * motivo — y dejarla como opcional la traería de vuelta por la ventana: un
 * llamador que omitiera el campo por descuido no daría ningún error y no
 * tocaría la categoría en silencio. Requerido, `tsc` marca al que no lo diga.
 *
 * `null` vacía las dos columnas a la vez. Dejar `categoria_id` apuntando a la
 * rama vieja con el texto ya en null sería el peor de los dos mundos: la
 * pantalla diría "sin categoría" y el árbol lo seguiría contando adentro.
 */
export async function editarArticulo(entrada: {
  tenantId: string
  articuloId: string
  nombre: string
  sku: string
  precio: Decimal
  categoriaId: string | null
  /**
   * Requerida y no opcional, por la misma razón que `categoriaId`: un
   * llamador que la omitiera por descuido dejaría la moneda vieja sin que
   * nadie lo haya decidido, y sin ningún error que lo avise.
   */
  moneda: Moneda
  /**
   * Requerida y no opcional, por la misma razón que `categoriaId` y `moneda`:
   * un llamador que la omitiera por descuido dejaría la alícuota vieja sin que
   * nadie lo haya decidido —o, peor, si el default fuera `null`, la borraría en
   * silencio y el artículo pasaría a facturarse con la del local—. `null` es
   * "la del local", dicho a propósito. Un local que no es responsable inscripto
   * no ve el campo: su pantalla le pasa el valor ACTUAL del artículo, no `null`.
   */
  alicuotaIva: string | null
}): Promise<void> {
  const { tenantId, articuloId, precio, categoriaId, moneda } = entrada

  const nombre = exigirNombre(entrada.nombre)
  exigirPrecio(precio)
  const alicuotaIva = exigirAlicuota(entrada.alicuotaIva)

  const sku = entrada.sku.trim()
  if (sku === '') {
    // No se autogenera acá: el artículo ya tiene un código, y vaciar el campo
    // es más probablemente un error de la persona que un pedido de uno nuevo.
    throw new ErrorDeInventario('SKU_VACIO', 'el código no puede quedar vacío')
  }

  try {
    await enTransaccionDeTenant(tenantId, async (tx) => {
      // Adentro de la MISMA transacción que el update, igual que en
      // `crearArticulo`: `ramaElegida` valida que la rama exista en este tenant
      // —un id de otro tenant no resuelve a ninguna fila, RLS lo vuelve
      // invisible— y devuelve el texto canónico para la columna que sigue viva
      // hasta el contract.
      const rama: { id: string | null; texto: string | null } = categoriaId
        ? await ramaElegida(tx, categoriaId)
        : { id: null, texto: null }

      // `updateMany` y no `update`: con RLS, un id de otro tenant no existe
      // para esta conexión, y `update` tira P2025 — un error de Prisma sin
      // `codigo`. Contar filas afectadas deja decirlo con el error del módulo.
      const { count } = await tx.articulo.updateMany({
        where: { id: articuloId },
        data: { nombre, sku, precio, moneda, alicuotaIva, categoriaId: rama.id, categoria: rama.texto },
      })
      if (count === 0) {
        throw new ErrorDeInventario(
          'ARTICULO_INEXISTENTE',
          `el artículo ${articuloId} no existe en este tenant`,
        )
      }
    })
  } catch (e) {
    if (esSkuRepetido(e)) {
      throw new ErrorDeInventario('SKU_REPETIDO', `el código ${sku} ya está usado`)
    }
    throw traducirErrorDeBase(e)
  }
}

async function marcarBaja(tenantId: string, articuloId: string, valor: Date | null): Promise<void> {
  try {
    await enTransaccionDeTenant(tenantId, async (tx) => {
      const { count } = await tx.articulo.updateMany({
        where: { id: articuloId },
        data: { desactivadoEn: valor },
      })
      if (count === 0) {
        throw new ErrorDeInventario(
          'ARTICULO_INEXISTENTE',
          `el artículo ${articuloId} no existe en este tenant`,
        )
      }
    })
  } catch (e) {
    // Sin este catch, un articuloId sin forma de uuid (bajaArticulo y
    // reactivarArticuloAccion lo leen crudo del FormData) tira P2007 crudo:
    // el `updateMany` de arriba nunca llega a devolver `count`, así que el
    // ARTICULO_INEXISTENTE de este mismo bloque no lo atrapa. Mismo caso que
    // editarArticulo, un poco más abajo.
    throw traducirErrorDeBase(e)
  }
}

/** El artículo deja de ofrecerse. Su historial y sus ventas quedan intactos:
 *  las FKs son Restrict a propósito y borrarlo se llevaría lo que se vendió. */
export async function desactivarArticulo(entrada: {
  tenantId: string
  articuloId: string
}): Promise<void> {
  await marcarBaja(entrada.tenantId, entrada.articuloId, new Date())
}

export async function reactivarArticulo(entrada: {
  tenantId: string
  articuloId: string
}): Promise<void> {
  await marcarBaja(entrada.tenantId, entrada.articuloId, null)
}

export type ResumenDeBorrado = {
  movimientos: number
  unidades: number
  ventas: number
}

/**
 * Qué se lleva puesto el borrado, para que el diálogo diga números reales.
 *
 * `movimientos` y `unidades` salen de una sola consulta con `_count`
 * anidado: son dos subconsultas sobre la misma fila. `ventas`, en cambio, NO
 * puede salir de ahí como `_count.ventaItems` — eso cuenta LÍNEAS de venta, y
 * con un artículo con serie dos unidades vendidas en la misma venta son
 * siempre dos líneas (`crearVenta` exige cantidad 1 por línea con serie), así
 * que ese número diría "se vendió 2 veces" de una venta que fue una sola. El
 * diálogo necesita ventas DISTINTAS, y eso pide su propia consulta: un
 * `findMany` de `venta_items` con `distinct: ['ventaId']`.
 *
 * **Puede quedar vieja** entre que la pantalla se renderiza y alguien aprieta
 * Borrar, y está bien: la pantalla informa, la base decide. Ese reparto es lo
 * que justifica que el guard sea la FK de `venta_items` y no este número.
 */
export async function resumenDeBorrado(
  tenantId: string,
  articuloId: string,
): Promise<ResumenDeBorrado> {
  return enTransaccionDeTenant(tenantId, async (tx) => {
    const fila = await tx.articulo.findUnique({
      where: { id: articuloId },
      select: { _count: { select: { movimientos: true, unidades: true } } },
    })
    if (!fila) return { movimientos: 0, unidades: 0, ventas: 0 }
    const ventas = await tx.ventaItem.findMany({
      where: { articuloId },
      distinct: ['ventaId'],
      select: { ventaId: true },
    })
    return {
      movimientos: fila._count.movimientos,
      unidades: fila._count.unidades,
      ventas: ventas.length,
    }
  })
}

/**
 * El artículo desaparece, con su historial de stock y sus unidades.
 *
 * Es el acto opuesto a `desactivarArticulo`, no una versión más fuerte:
 * desactivar es para el artículo que se deja de vender —su historia importa y
 * queda—, y esto es para el que nunca debió existir, el duplicado cargado por
 * error, que no tiene historia que preservar.
 *
 * **El conteo de ventas de acá abajo NO es la garantía**: es para poder
 * escribir un mensaje que se entienda. La garantía es que
 * `venta_items.articulo_id` sigue siendo `ON DELETE RESTRICT`, así que si
 * alguien cobra el artículo entre el conteo y el DELETE, la base rechaza el
 * borrado igual. Mismo criterio que la idempotencia del cobro (el índice
 * único, no el `findFirst` previo) y que la carrera por una unidad (el
 * `updateMany` condicional).
 */
export async function borrarArticulo(entrada: {
  tenantId: string
  articuloId: string
}): Promise<void> {
  const { tenantId, articuloId } = entrada
  try {
    await enTransaccionDeTenant(tenantId, async (tx) => {
      // Ventas DISTINTAS, no líneas — mismo motivo que `resumenDeBorrado`
      // (ver su docblock): con un artículo con serie, dos unidades vendidas
      // en la misma venta son siempre dos líneas, así que `ventaItem.count`
      // diría "se vendió 2 veces" de una venta que fue una sola. Antes de
      // este ajuste (review de la rama) las dos funciones contaban distinto
      // el mismo hecho, y el diálogo y el error del servidor se
      // contradecían.
      const ventas = await tx.ventaItem.findMany({
        where: { articuloId },
        distinct: ['ventaId'],
        select: { ventaId: true },
      })
      if (ventas.length > 0) {
        throw new ErrorDeInventario('ARTICULO_CON_VENTAS', mensajeDeVentas(ventas.length))
      }

      // `deleteMany` y no `delete`, por lo mismo que `marcarBaja` usa
      // `updateMany`: un id de otro tenant no encuentra fila (RLS lo esconde) y
      // devuelve `count: 0` en vez de tirar un error de Prisma que nadie
      // atrapa. "No existe" y "no es tuyo" tienen que ser la misma respuesta.
      const { count } = await tx.articulo.deleteMany({ where: { id: articuloId } })
      if (count === 0) {
        throw new ErrorDeInventario(
          'ARTICULO_INEXISTENTE',
          `el artículo ${articuloId} no existe en este tenant`,
        )
      }
    })
  } catch (e) {
    // P2003 = FK violada. Se traduce ACÁ y no en `traducirErrorDeBase`, a
    // propósito: ahí un P2003 puede venir de cualquier otra FK del módulo —la
    // de categorías, por ejemplo— y significaría otra cosa. Un traductor que
    // conteste "tiene ventas" ante cualquier FK violada manda a buscar donde
    // no es. Acá, en cambio, la única FK Restrict que puede frenar este DELETE
    // es la de venta_items.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') {
      throw new ErrorDeInventario(
        'ARTICULO_CON_VENTAS',
        'este artículo se vendió: borrarlo se llevaría esas ventas.',
      )
    }
    throw traducirErrorDeBase(e)
  }
}

// Sin "Podés desactivarlo" (review de la rama, M2): el motor no sabe de
// permisos, y esa salida sólo es válida con ARTICULOS_EDITAR y con el
// artículo todavía activo — las mismas condiciones que decide `porQueNo` del
// lado del diálogo, que sí las conoce. Meter esa lógica acá rompería la capa:
// el mensaje del motor dice el hecho, no qué hacer con él.
function mensajeDeVentas(ventas: number): string {
  return ventas === 1
    ? 'este artículo se vendió 1 vez: borrarlo se llevaría esa venta.'
    : `este artículo se vendió ${ventas} veces: borrarlo se llevaría esas ventas.`
}
