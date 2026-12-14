import type { Sesion } from '@/lib/auth/sesion'
import { log } from '@/lib/observabilidad/log'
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
 * Es una pregunta y no una guarda, pero PUEDE tirar: `puertoArca()` lanza con
 * `ARCA_ENVIRONMENT=production` fuera del stack de producción (`entorno.ts`,
 * a propósito) o con un PEM que la librería no acepta, y la lectura de la
 * configuración puede fallar. Una action la llama adentro de su `try`; una
 * página usa `facturacionDisponibleParaLaPantalla`, que no tira. La pantalla
 * la usa para decidir si ofrece "Facturar", y la action la vuelve a hacer en
 * el servidor, porque lo que llega en el `FormData` no prueba nada. Reintentar o conciliar un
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

/**
 * `facturacionDisponible` para una página: si la pregunta tira, la respuesta
 * es "no disponible" y el error va al log (sólo el id del local). Sin esto,
 * un `.env` mal armado deja /vender en 500, o sea el local sin poder COBRAR
 * por algo que sólo decide si se ofrece facturar. La falla no queda
 * escondida: `log.error` llega a PostHog, y la action, que pregunta de nuevo
 * al facturar, no la traga.
 */
export async function facturacionDisponibleParaLaPantalla(
  sesion: Pick<Sesion, 'tenant'>,
): Promise<Awaited<ReturnType<typeof facturacionDisponible>>> {
  try {
    return await facturacionDisponible(sesion)
  } catch (e) {
    log.error('[facturacion] no se pudo saber si el local factura', { tenant_id: sesion.tenant.id }, e)
    return { disponible: false }
  }
}
