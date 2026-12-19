/**
 * El puerto de Knock: el único archivo del repo que conoce su API.
 *
 * Knock (2026-12-19) aloja los workflows de notificación —canales, plantillas y
 * preferencias— para no construirlos acá; el canal de email corre sobre Resend.
 * Se llama por HTTP directo, sin SDK, mismo criterio que `lib/leads/notificar.ts`
 * y la Cloud API de Meta: un POST no justifica una dependencia, y si algún día
 * cambia el proveedor se reescribe este archivo y ningún otro.
 *
 * **No lee `process.env`**: la clave la pasa quien llama. Así dónde vive cada
 * clave (`.env.dev` en dev, sólo `/srv/arandano/prod/.env` en prod) es decisión
 * del llamador y este archivo se prueba sin tocar el entorno.
 *
 * Un disparo que falla tira, y el mensaje lleva sólo el status: ni el cuerpo de
 * la respuesta ni los destinatarios, porque un error se loguea (y en prod viaja
 * a PostHog) y los mails y las ventas de un local no salen de acá.
 *
 * `idempotencia` va como `Idempotency-Key`: un reintento del job con la misma
 * clave no manda el mail dos veces.
 */

export type Destinatario = { id: string; email: string; name: string }

export type Disparo = {
  workflow: string
  destinatarios: Destinatario[]
  tenant: string
  data: Record<string, string | number>
  idempotencia: string
}

const BASE = 'https://api.knock.app/v1'

export async function dispararWorkflow(
  d: Disparo,
  o: { apiKey: string; fetch?: typeof fetch; timeoutMs?: number },
): Promise<void> {
  const hacerFetch = o.fetch ?? fetch
  const respuesta = await hacerFetch(`${BASE}/workflows/${encodeURIComponent(d.workflow)}/trigger`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${o.apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': d.idempotencia,
    },
    body: JSON.stringify({ recipients: d.destinatarios, tenant: d.tenant, data: d.data }),
    // Que un Knock colgado no deje el job esperando para siempre.
    signal: AbortSignal.timeout(o.timeoutMs ?? 10_000),
  })

  if (!respuesta.ok) {
    throw new Error(`Knock respondió ${respuesta.status} al disparar "${d.workflow}"`)
  }
  // Sin leer ni cancelar el cuerpo el socket queda ocupado: con cientos de locales se agotan.
  await respuesta.body?.cancel()
}
