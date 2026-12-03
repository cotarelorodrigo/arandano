import { tenantDelRequest } from '@/lib/tenant/desde-request'
import { configuracionMercadoPago } from '@/lib/suscripcion/configuracion'
import { firmaMercadoPagoValida } from '@/lib/suscripcion/firma'
import { puertoMercadoPago } from '@/lib/suscripcion/mercadopago'
import { procesarNotificacion } from '@/lib/suscripcion/notificacion'
import { ErrorDeMercadoPago } from '@/lib/suscripcion/puerto'
import { log } from '@/lib/observabilidad/log'

/**
 * Por acá entran las notificaciones de Mercado Pago sobre las suscripciones de
 * los locales (spec 2026-12-02-suscripcion-mercado-pago, *El webhook*).
 *
 * - **Sólo en el ápex** (`https://arandano.app/api/mercadopago`): Mercado Pago
 *   configura una sola URL por aplicación, así que el local no sale del `Host`
 *   sino del id del PreApproval (lib/suscripcion/notificacion.ts).
 * - **Todo rechazo es un 404 genérico**, como en
 *   app/api/whatsapp/webhook/route.ts: un 401 confirmaría que existe un modo
 *   autenticado y que vale insistir.
 * - **Si Mercado Pago falla al devolvernos el recurso, 500**: es la única
 *   respuesta que hace que reintente. Todo lo demás, procesado o ignorado,
 *   es 200.
 * - La firma va SIN ventana de antigüedad (ver lib/suscripcion/firma.ts):
 *   Mercado Pago reintenta durante horas con la firma original, y como el
 *   recurso siempre se vuelve a pedir, un replay no gana nada: los cobros son
 *   idempotentes por `mp_authorized_payment_id`, y las 48 h provisorias se
 *   dan sólo en el paso a `authorized` (lib/suscripcion/notificacion.ts), no
 *   cada vez que llega una notificación que lo diga.
 */

// Un webhook cacheado no es un webhook.
export const dynamic = 'force-dynamic'

function nada(): Response {
  return new Response('no encontrado', { status: 404 })
}

/** `data.id` y `type` del query string, que es lo que firma Mercado Pago; si
 *  falta, del cuerpo. Es lo ÚNICO que se toma de la notificación. */
function idYTipo(url: URL, crudo: string): { dataId: string | null; tipo: string | null } {
  let dataId = url.searchParams.get('data.id')
  let tipo = url.searchParams.get('type')
  if (!dataId || !tipo) {
    try {
      const cuerpo = JSON.parse(crudo) as { type?: unknown; data?: { id?: unknown } } | null
      if (!dataId && (typeof cuerpo?.data?.id === 'string' || typeof cuerpo?.data?.id === 'number')) {
        dataId = String(cuerpo.data.id)
      }
      if (!tipo && typeof cuerpo?.type === 'string') tipo = cuerpo.type
    } catch {
      // Cuerpo ilegible: se queda con lo que haya en el query string.
    }
  }
  return { dataId: dataId || null, tipo: tipo || null }
}

export async function POST(request: Request): Promise<Response> {
  const crudo = await request.text()

  const resolucion = await tenantDelRequest()
  if (resolucion.tipo !== 'apex') return nada()

  const config = configuracionMercadoPago()
  if (!config) return nada()

  const { dataId, tipo } = idYTipo(new URL(request.url), crudo)
  if (!dataId || !tipo) return nada()

  const ahora = new Date()
  const firmada = firmaMercadoPagoValida({
    xSignature: request.headers.get('x-signature'),
    xRequestId: request.headers.get('x-request-id'),
    dataId,
    secreto: config.webhookSecret,
    ahora,
  })
  if (!firmada) return nada()

  try {
    await procesarNotificacion({ tipo, dataId }, puertoMercadoPago(config.accessToken), ahora)
  } catch (e) {
    if (e instanceof ErrorDeMercadoPago) {
      log.error(`[mercadopago] webhook ${tipo} ${dataId}`, { tipo, data_id: dataId }, e)
      return new Response('reintentar', { status: 500 })
    }
    throw e
  }
  return new Response('ok', { status: 200 })
}
