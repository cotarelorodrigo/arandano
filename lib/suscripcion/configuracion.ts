/**
 * Las credenciales de Mercado Pago, del entorno. `null` si falta cualquiera de
 * las dos: sin ellas no se cobra ni se aceptan webhooks, y el que llama decide
 * qué mostrar en vez de reventar con un token `undefined`.
 */
export function configuracionMercadoPago(): { accessToken: string; webhookSecret: string } | null {
  const accessToken = process.env.MP_ACCESS_TOKEN
  const webhookSecret = process.env.MP_WEBHOOK_SECRET
  if (!accessToken || !webhookSecret) return null
  return { accessToken, webhookSecret }
}
