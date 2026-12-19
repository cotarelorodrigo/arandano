import type { FuncionesDelLocal } from '@/lib/planes/funciones'
import { puertoArcaSiSePuede } from './arca'
import { facturacionParaCobrar } from './comprobantes'

/**
 * Si una pantalla ofrece facturar: el cobro de /vender y la tarjeta
 * "Comprobante" del detalle de una venta. Las dos lo preguntan en cada
 * render, así que:
 *
 * - ARCA en el plan va primero: sin eso no se toca ni el entorno de ARCA.
 * - El puerto sale de `puertoArcaSiSePuede`, que no lanza: un `.env` mal
 *   armado deja la facturación apagada, no la pantalla caída
 *   (lib/facturacion/en-pantalla.test.ts).
 */
export async function facturacionEnPantalla(
  tenantId: string,
  funciones: Pick<FuncionesDelLocal, 'tiene'>,
): ReturnType<typeof facturacionParaCobrar> {
  const arca = funciones.tiene('arca') ? puertoArcaSiSePuede() : null
  return facturacionParaCobrar(tenantId, { arca, funciones })
}
