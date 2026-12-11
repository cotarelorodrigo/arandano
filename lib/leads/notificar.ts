import type { LeadNuevo } from './guardar'

/**
 * El aviso de que llegó un interesado, detrás de una interfaz.
 *
 * El adaptador es un mail por **Resend** (2026-12-11), llamado por HTTP directo
 * —sin SDK, mismo criterio que la Cloud API de Meta—: el plan gratis (3000 mails
 * por mes, 100 por día) sobra para el volumen de un formulario de landing. Si
 * algún día el aviso pasa a WhatsApp, se cambia este archivo y ningún otro.
 *
 * **Sólo manda si están `RESEND_API_KEY` y `LEADS_AVISO_A`**, y las dos viven
 * únicamente en el `.env` de `/srv/arandano/prod` (`env_file`), así que dev,
 * stage y el ensayo no mandan nada —mismo esquema que `POSTHOG_PROJECT_KEY`—.
 * Sin ellas, el aviso queda en un log de consola, como antes.
 *
 * `LEADS_AVISO_DESDE` es opcional. Por defecto el remitente es
 * `onboarding@resend.dev`, el de prueba de Resend, que **sólo entrega al mail
 * de la cuenta de Resend**: alcanza si `LEADS_AVISO_A` es ese mismo mail, sin
 * tocar DNS. Para mandar a cualquier otra casilla hay que verificar
 * `arandano.app` en Resend (registros en Cloudflare) y poner, por ejemplo,
 * `Arándano <avisos@arandano.app>`.
 *
 * El contacto del interesado viaja a un tercero (Resend) y no a PostHog: es el
 * propósito del aviso —que el dueño se entere y conteste—, y es un prospecto
 * de Arándano, no un cliente de un local. Por eso el log de consola tampoco
 * pasa por `log` de `lib/observabilidad/log.ts`.
 *
 * La firma es `Promise<void>` y no devuelve nada a propósito: quien llama no
 * puede tomar decisiones con el resultado de un aviso. Si falla (una respuesta
 * que no es 2xx tira), `guardarLead` lo loguea y sigue; el lead ya está
 * guardado, que es lo único que no se puede perder.
 */
export async function notificarLead(lead: LeadNuevo): Promise<void> {
  const contacto = lead.email ?? lead.whatsapp ?? '(sin contacto)'
  console.info('[lead] interesado nuevo:', contacto)

  const apiKey = process.env.RESEND_API_KEY
  const para = process.env.LEADS_AVISO_A
  if (!apiKey || !para) return

  const desde = process.env.LEADS_AVISO_DESDE || 'Arándano <onboarding@resend.dev>'

  const lineas = [`Alguien dejó su contacto en el formulario de arandano.app.`, '']
  if (lead.email) lineas.push(`Mail: ${lead.email}`, '', 'Respondé este mail para contestarle.')
  if (lead.whatsapp) {
    lineas.push(`WhatsApp: ${lead.whatsapp}`)
    const digitos = lead.whatsapp.replace(/\D/g, '')
    if (digitos) lineas.push(`Escribirle: https://wa.me/${digitos}`)
  }
  if (lead.nombre) lineas.push(`Nombre: ${lead.nombre}`)
  if (lead.rubro) lineas.push(`Rubro: ${lead.rubro}`)
  if (lead.mensaje) lineas.push('', lead.mensaje)

  const respuesta = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: desde,
      to: [para],
      subject: `Nuevo interesado: ${contacto}`,
      text: lineas.join('\n'),
      ...(lead.email ? { reply_to: lead.email } : {}),
    }),
    // Que un Resend colgado no deje al visitante esperando la respuesta del form.
    signal: AbortSignal.timeout(5000),
  })

  if (!respuesta.ok) {
    throw new Error(`Resend respondió ${respuesta.status}: ${await respuesta.text()}`)
  }
}
