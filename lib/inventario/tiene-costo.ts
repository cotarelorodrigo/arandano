/** Lo mínimo que esta consulta usa del cliente. Estructural por la misma razón
 *  que en lib/inventario/ultimo-costo.ts: el cliente extendido del tenant y el
 *  de una transacción tienen tipos distintos, pero los dos cumplen esto. */
type LectorDeMovimientos = {
  movimientoStock: {
    findMany(args: {
      where: { articuloId: { in: string[] }; costoUnitario: { not: null } }
      select: { articuloId: true }
    }): PromiseLike<{ articuloId: string }[]>
  }
}

/**
 * De los artículos pedidos, los que tienen al menos un movimiento con costo
 * —un `INGRESO` con costo o un `COSTO` tardío—. Un costo 0 cuenta, y uno en
 * USD también: la pregunta es si alguien cargó el costo, no cuánto vale.
 *
 * Existe aparte de `ultimosCostos` por el bot. La búsqueda del mostrador
 * (`buscarArticulosVendibles`) necesita saber si un producto tiene costo para
 * marcarlo `sinCosto`, y esa misma búsqueda es la superficie de datos del bot
 * de WhatsApp (lib/bot/catalogo.ts). Con `ultimosCostos` el monto llegaba a la
 * memoria del proceso en cada búsqueda del bot, aunque nadie lo mapeara; acá el
 * costo aparece sólo en el `where` y el `select` pide nada más que
 * `articuloId`. Eso lo fija test/tiene-costo.test.ts.
 *
 * Con la lista vacía no consulta: un `in: []` es una ida a la base para nada.
 *
 * Sin `distinct`: en esta versión de Prisma (7.9) no se traduce a SQL —trae
 * todas las filas y deduplica en memoria (ver lib/inventario/ultimo-costo.ts)—,
 * así que no ahorraba ni una fila; el `Set` ya deduplica. El SQL que sale es
 * `SELECT id, articulo_id … WHERE articulo_id IN (…) AND costo_unitario IS NOT
 * NULL` (el `id` lo agrega Prisma por su cuenta): el costo, sólo en el WHERE.
 */
export async function articulosConCosto(
  db: LectorDeMovimientos,
  articuloIds: string[],
): Promise<Set<string>> {
  if (articuloIds.length === 0) return new Set()
  const filas = await db.movimientoStock.findMany({
    where: { articuloId: { in: articuloIds }, costoUnitario: { not: null } },
    select: { articuloId: true },
  })
  return new Set(filas.map((f) => f.articuloId))
}
