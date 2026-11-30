import type { Prisma, Moneda } from '@/generated/prisma/client'
// `import type`, como en lib/inventario/valuacion.ts: sólo hace falta el tipo
// del cliente, y un import de valor arrastraría lib/tenant/prisma.ts al
// bundle de cliente (test/limite-cliente-servidor.test.ts).
export type UltimoCosto = { costoUnitario: Prisma.Decimal; monedaCosto: Moneda }

/** Lo mínimo que esta consulta usa del cliente. Estructural a propósito: el
 *  cliente extendido del tenant (`prismaParaTenant`) y el de una transacción
 *  (`ClienteTx`) tienen tipos distintos —la extensión cambia los genéricos de
 *  Prisma— y ninguno es asignable al otro, pero los dos cumplen esto. */
type LectorDeMovimientos = {
  movimientoStock: {
    findMany(args: {
      where: { articuloId?: { in: string[] }; costoUnitario: { not: null } }
      orderBy: { articuloId?: 'asc'; creadoEn?: 'desc'; id?: 'desc' }[]
      distinct: 'articuloId'[]
      select: { articuloId: true; costoUnitario: true; monedaCosto: true }
    }): PromiseLike<{ articuloId: string; costoUnitario: Prisma.Decimal | null; monedaCosto: Moneda }[]>
  }
}

/**
 * El movimiento con costo más reciente de cada artículo. Sin `articuloIds`,
 * todos los del tenant. Un artículo sin ningún costo no aparece en el `Map`.
 *
 * Es la única consulta de "último costo": la valuación del local, el costo que
 * congela cada venta y el tile de la ficha leen de acá, así que no pueden
 * discrepar. NO filtra por `motivo`: el costo lo escribe tanto un `INGRESO`
 * como un `COSTO` tardío (cargarCosto, delta 0), y gana el más reciente de los
 * dos.
 *
 * `distinct` sobre `articuloId` con `orderBy` descendente devuelve la fila más
 * reciente de cada artículo en UNA consulta, sin un query por artículo.
 * `{ articuloId: 'asc' }` va primero porque `distinct` compila a
 * `DISTINCT ON`, que exige que la clave líder del orden sea la misma que la
 * del distinct.
 *
 * Desempate por `id` (`uuid(7)`, ordenable por tiempo): dos movimientos de la
 * misma transacción —o de la misma corrida de un seed/import— pueden
 * compartir `creadoEn` hasta el milisegundo, y sin el tercer campo
 * `DISTINCT ON` elige entre ellos de forma arbitraria.
 *
 * El filtro es `costoUnitario: { not: null }` y no "el último movimiento": un
 * ingreso cargado sin costo no borra lo que se sabía del anterior.
 *
 * Y NO filtra por `monedaCosto`, a propósito: el último costo es el que vale
 * hoy sea cual sea su moneda (ciclo del costo en dólares, 2026-10-18).
 * Filtrar por pesos haría que un artículo que se empezó a comprar en dólares
 * congele en cada venta un costo en pesos viejo, de un precio de compra que
 * ya no existe. Lo que se descarta por moneda se descarta al armar la línea
 * de la venta.
 *
 * `db` es sólo lo que se usa de él, para que sirva el cliente del tenant y el
 * de una transacción (`crearVenta` la llama adentro de la suya).
 */
export async function ultimosCostos(
  db: LectorDeMovimientos,
  articuloIds?: string[],
): Promise<Map<string, UltimoCosto>> {
  const filas = await db.movimientoStock.findMany({
    where: {
      ...(articuloIds ? { articuloId: { in: articuloIds } } : {}),
      costoUnitario: { not: null },
    },
    orderBy: [{ articuloId: 'asc' }, { creadoEn: 'desc' }, { id: 'desc' }],
    distinct: ['articuloId'],
    select: { articuloId: true, costoUnitario: true, monedaCosto: true },
  })
  const mapa = new Map<string, UltimoCosto>()
  for (const f of filas) {
    // `not: null` ya lo garantiza; el chequeo es para el tipo.
    if (f.costoUnitario) mapa.set(f.articuloId, { costoUnitario: f.costoUnitario, monedaCosto: f.monedaCosto })
  }
  return mapa
}
