import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

/** Se comparan los digests y no las firmas: `timingSafeEqual` tira si los
 *  buffers miden distinto, y el header lo controla quien manda el request.
 *  Mismo criterio que `lib/bot/firma.ts`. */
function huella(valor: string): Buffer {
  return createHash('sha256').update(valor, 'utf8').digest()
}

/**
 * ¿Esta notificación la firmó Mercado Pago con el secreto del webhook?
 *
 * El header `x-signature` es `ts=<n>,v1=<hmac>` (orden libre). El HMAC-SHA256
 * hex es sobre el manifiesto `id:<data.id en minúsculas>;request-id:<x-request-id>;ts:<ts>;`,
 * omitiendo el segmento cuyo valor falte.
 *
 * Sin `toleranciaSegundos` NO se mira la antigüedad del `ts`: Mercado Pago
 * reintenta una notificación sin confirmar durante horas (cada 15 min y luego
 * más espaciado) con su firma original, así que una ventana corta descartaría
 * reintentos legítimos. El procesamiento es idempotente y siempre vuelve a
 * pedir el recurso a MP, de modo que un replay no gana nada. Quien quiera una
 * ventana la pasa explícita.
 *
 * `ts` va en segundos; con 13 dígitos se lee como milisegundos (la doc es
 * ambigua). Falla cerrado y nunca tira.
 */
export function firmaMercadoPagoValida(e: {
  xSignature: string | null
  xRequestId: string | null
  dataId: string | null
  secreto: string
  ahora: Date
  toleranciaSegundos?: number
}): boolean {
  if (!e.xSignature || !e.secreto) return false

  let ts: string | undefined
  let v1: string | undefined
  for (const parte of e.xSignature.split(',')) {
    const i = parte.indexOf('=')
    if (i < 0) continue
    const clave = parte.slice(0, i).trim()
    const valor = parte.slice(i + 1).trim()
    if (clave === 'ts') ts = valor
    else if (clave === 'v1') v1 = valor
  }
  if (!ts || !v1 || !/^\d+$/.test(ts)) return false

  let manifiesto = ''
  if (e.dataId) manifiesto += `id:${e.dataId.toLowerCase()};`
  if (e.xRequestId) manifiesto += `request-id:${e.xRequestId};`
  manifiesto += `ts:${ts};`

  const esperada = createHmac('sha256', e.secreto).update(manifiesto, 'utf8').digest('hex')
  if (!timingSafeEqual(huella(v1), huella(esperada))) return false

  if (e.toleranciaSegundos !== undefined) {
    const segundos = ts.length === 13 ? Number(ts) / 1000 : Number(ts)
    if (Math.abs(e.ahora.getTime() / 1000 - segundos) > e.toleranciaSegundos) return false
  }
  return true
}
