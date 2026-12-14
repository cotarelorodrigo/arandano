import type { Sesion } from '@/lib/auth/sesion'
import { funcionesDelRequest } from '@/lib/planes/del-request'
import { puertoArca } from './arca'
import { configuracionFiscal } from './configuracion'
import type { CondicionEmisor } from './puerto'

/**
 * Si el local de la sesión puede emitir un comprobante NUEVO ahora: las tres
 * condiciones juntas (decisión 11 del spec de funciones por plan y decisión 2
 * del de facturación).
 *
 * 1. La facturación está encendida en Arándano (`puertoArca() !== null`).
 * 2. El plan del local incluye `arca`.
 * 3. La configuración fiscal del local está VERIFICADA.
 *
 * Es una pregunta y no una guarda: no tira. La pantalla la usa para decidir si
 * ofrece "Facturar", y la action la vuelve a hacer en el servidor, porque lo
 * que llega en el `FormData` no prueba nada. Reintentar o conciliar un
 * comprobante que YA existe no pasa por acá: eso sólo pide el puerto.
 *
 * El tenant sale de la sesión, nunca de un dato del formulario.
 */
export async function facturacionDisponible(
  sesion: Pick<Sesion, 'tenant'>,
): Promise<{ disponible: false } | { disponible: true; condicionEmisor: CondicionEmisor }> {
  if (puertoArca() === null) return { disponible: false }
  if (!(await funcionesDelRequest(sesion.tenant)).tiene('arca')) return { disponible: false }
  const config = await configuracionFiscal(sesion.tenant.id)
  if (!config || config.estado !== 'VERIFICADA') return { disponible: false }
  return { disponible: true, condicionEmisor: config.condicion }
}
