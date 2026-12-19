import type { ClienteTx } from '@/lib/tenant/transaccion'
import { VIVAS } from '@/lib/facturacion/comprobantes'

/**
 * Si la venta tiene una factura ARCA viva: la que ocupa el lugar de "la"
 * factura (`VIVAS`, los mismos estados del índice parcial
 * `comprobantes_una_factura_viva`). Una RECHAZADA o CERRADO_SIN_EMITIR no
 * cuenta: ARCA no tiene nada que contradiga un cambio de la venta.
 *
 * Sólo tiene sentido con el lock de la fila de la venta ya tomado
 * (`SELECT … FOR UPDATE`), el mismo que toma `facturarVenta` antes de crear
 * su fila: sin él, esta lectura no ve una factura que otra transacción está
 * armando en ese momento y el llamador cambia una venta que sale facturada.
 */
export async function tieneFacturaViva(tx: ClienteTx, ventaId: string): Promise<boolean> {
  const viva = await tx.comprobante.findFirst({
    where: { ventaId, tipo: 'FACTURA', estado: { in: VIVAS } },
    select: { id: true },
  })
  return viva !== null
}
