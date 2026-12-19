import { Prisma } from '@/generated/prisma/client'
import { enTransaccionDeTenant } from '@/lib/tenant/transaccion'
import { exigirUsuario } from './pertenencia'
import { tieneFacturaViva } from './facturada'
import { ErrorDeVenta, traducirErrorDeBase } from './errores'

export async function anularVenta(entrada: {
  tenantId: string
  ventaId: string
  usuarioId: string
}): Promise<void> {
  const { tenantId, ventaId, usuarioId } = entrada

  try {
    await enTransaccionDeTenant(tenantId, async (tx) => {
      // Antes del UPDATE, porque el UPDATE escribe `anulada_por_id`: dejarlo
      // para después sería escribir la FK ajena que este chequeo existe para
      // impedir.
      await exigirUsuario(tx, usuarioId)

      // El lock de la fila de la venta, ANTES de leer nada más. Es el mismo
      // que toma `facturarVenta` antes de crear su factura, y es lo que hace
      // confiable el chequeo de la factura de más abajo: una factura que se
      // está armando en este momento ya comiteó cuando el lock se suelta, y
      // una que todavía no empezó espera a que esta anulación termine (y
      // entonces ve la venta anulada y no factura).
      //
      // También serializa dos anulaciones simultáneas de la misma venta.
      // Bajo READ COMMITTED —el nivel por defecto, que `enTransaccionDeTenant`
      // no cambia— un `FOR UPDATE` que esperó vuelve a leer la versión
      // comiteada de la fila, así que la segunda ve `anulada_en` ya puesto y
      // sale por el camino idempotente sin compensar nada. Un doble click en
      // "anular" no duplica la devolución de stock.
      //
      // La policy de `ventas` es FOR ALL y `enTransaccionDeTenant` setea el
      // tenant para toda la transacción: la venta de otro negocio no se
      // bloquea, sencillamente no aparece.
      const bloqueadas = await tx.$queryRaw<{ anulada: boolean }[]>`
        SELECT anulada_en IS NOT NULL AS anulada FROM ventas WHERE id = ${ventaId}::uuid FOR UPDATE
      `
      if (bloqueadas.length === 0) {
        throw new ErrorDeVenta(
          'VENTA_INEXISTENTE',
          `la venta ${ventaId} no existe en este tenant`,
        )
      }

      // Idempotente: el reintento de un click es más probable que la mala
      // intención, y anular dos veces no puede duplicar la devolución de stock.
      //
      // Va ANTES del chequeo de la factura a propósito: una venta que ya está
      // anulada y además tiene una factura viva (datos de antes de que
      // existiera este chequeo) no tiene nada que anular, y re-anularla tiene
      // que seguir siendo el no-op de siempre y no un error. Lo que falta en
      // ese caso —la nota de crédito— no lo resuelve rechazar el click.
      if (bloqueadas[0].anulada) return

      // Una venta con factura viva no se anula sin su nota de crédito: en
      // ARCA quedaría facturada una venta que en Arándano no existe. Hasta que
      // la nota de crédito exista (plan 3 de ARCA), no se anula.
      if (await tieneFacturaViva(tx, ventaId)) {
        throw new ErrorDeVenta(
          'VENTA_FACTURADA_SIN_NC',
          'Esta venta tiene factura ARCA. Anularla tiene que emitir su nota de crédito, y eso todavía no ' +
            'está disponible: por ahora no se puede anular.',
        )
      }

      // La condición `anulada_en IS NULL` sigue DENTRO del UPDATE aunque el
      // lock de arriba ya la garantiza: es la misma salvaguarda que tenía
      // antes de que existiera el lock, y no cuesta nada. Si algún día alguien
      // saca el `FOR UPDATE`, dos anulaciones simultáneas siguen sin poder
      // compensar las dos: la segunda espera el lock de la fila en el UPDATE,
      // vuelve a evaluar el `WHERE` y se lleva cero filas.
      //
      // `now()` acá es el reloj de POSTGRES, mientras que el `creadoEn` de los
      // movimientos compensatorios de más abajo sale del `@default(now())` de
      // Prisma, que lo resuelve en NODE. Son dos relojes distintos y no están
      // sincronizados: en esta misma máquina da lo mismo, pero no hay que deducir
      // de una comparación de timestamps que un movimiento pasó antes o después
      // de la anulación que lo generó. Lo que los ata es la transacción, no la hora.
      const marcadas = await tx.$queryRaw<{ id: string }[]>`
        UPDATE ventas
           SET anulada_en = now(), anulada_por_id = ${usuarioId}::uuid
         WHERE id = ${ventaId}::uuid AND anulada_en IS NULL
        RETURNING id
      `
      if (marcadas.length === 0) return

      // Se compensan LOS MOVIMIENTOS QUE LA VENTA GENERÓ, no los ítems.
      // Recorrer los ítems de nuevo daría distinto si el tipo del artículo cambió
      // de PRODUCTO a SERVICIO desde entonces; derivarlo de los movimientos
      // garantiza que las dos mitades coincidan siempre.
      //
      // El `orderBy` no es cosmético: el `update` de abajo toma el lock de la
      // fila del artículo (y, con serie, el `update` de la unidad toma el de
      // esa fila), y sin un orden fijo dos anulaciones que compartan artículos
      // los toman en orden distinto y se deadlockean (`40P01`), que sale como
      // error crudo de Prisma. El empate por `unidadId` hace falta porque con
      // serie una venta puede traer VARIAS líneas del MISMO artículo (una por
      // unidad), y `anularVenta` —a diferencia de `crearVenta`— no toma ningún
      // lock de tenant antes de llegar acá, así que es el escritor que de
      // verdad puede interleavearse con otro.
      //
      // Es el mismo orden de ITERACIÓN que usa `crearVenta` en `paraStock`
      // (`articuloId`, y en el empate `unidadId`), y NO el mismo orden de
      // RECURSOS: acá el bucle hace movimiento → artículo → unidad, o sea que
      // toma el lock del artículo ANTES que el de la unidad, y `crearVenta`
      // los toma al revés —todas las unidades primero, todos los artículos
      // después—. Decir que "es el mismo orden" a secas sería falso, y lo que
      // impide el ciclo es otra cosa: los CONJUNTOS son disjuntos. Esta
      // función sólo toca unidades VENDIDAS (las de la venta que se anula),
      // mientras `crearVenta` y `darDeBajaUnidad` sólo tocan unidades LIBRES
      // —sus dos `updateMany` llevan `ventaId: null, bajaEn: null` en el
      // WHERE—, así que nunca hay una fila de `unidades_articulo` que dos de
      // estos escritores se disputen en direcciones opuestas. Si algún día
      // esta función pasara a tocar una unidad libre, o alguno de los otros
      // dos a tocar una vendida, esa disjunción se cae y hay que igualar el
      // orden de recursos de verdad.
      //
      // (El `orderBy` de acá lo resuelve Postgres, donde un `unidad_id` NULL
      // ordena ÚLTIMO en un ASC, mientras el `sort` de `crearVenta` usa `?? ''`
      // y lo pone primero. Esa diferencia no importa por lo mismo de arriba:
      // el orden entre líneas del mismo artículo sólo decide el orden de los
      // locks de unidad —y ésos no se disputan entre estos dos escritores—,
      // porque el lock del artículo es la MISMA fila para todas ellas.)
      const movimientos = await tx.movimientoStock.findMany({
        where: { ventaId, motivo: 'VENTA' },
        orderBy: [{ articuloId: 'asc' }, { unidadId: 'asc' }],
      })

      for (const m of movimientos) {
        await tx.movimientoStock.create({
          data: {
            tenantId,
            articuloId: m.articuloId,
            unidadId: m.unidadId,
            delta: m.delta.negated(),
            motivo: 'ANULACION_VENTA',
            ventaId,
            usuarioId,
          },
        })
        await tx.articulo.update({
          where: { id: m.articuloId },
          data: { stock: { increment: m.delta.negated() } },
        })

        // La unidad vuelve a la vitrina. Va DENTRO del mismo bucle que
        // compensa el stock —y no en un update aparte— porque las dos mitades
        // tienen que moverse juntas o no moverse: una unidad libre con el stock
        // sin devolver es exactamente la desincronización que el invariante
        // existe para impedir.
        //
        // Es idempotente por el guard de arriba: si la venta ya estaba anulada,
        // el UPDATE de `ventas` se llevó cero filas y no llegamos acá.
        if (m.unidadId !== null) {
          await tx.unidadDeArticulo.update({
            where: { id: m.unidadId },
            data: { ventaId: null },
          })
        }
      }
    })
  } catch (e) {
    // El caso de borde real: mientras la venta estuvo viva, el local RECOMPRÓ
    // el mismo equipo y lo cargó de nuevo. Liberar el vendido dejaría dos
    // unidades libres con el mismo IMEI, que es justo lo que el índice parcial
    // impide. Sin esta traducción sale un P2002 crudo —un 500 sin `codigo`— en
    // lugar de un cartel que dice qué pasó.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new ErrorDeVenta(
        'UNIDAD_NO_DISPONIBLE',
        'no se puede anular: uno de los equipos de esta venta volvió a cargarse en el ' +
          'stock. Dalo de baja desde la ficha del artículo y anulá de nuevo.',
      )
    }
    throw traducirErrorDeBase(e)
  }
}
