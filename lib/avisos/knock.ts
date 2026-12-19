import type { PuertoAvisos } from './puerto'

/**
 * El puerto de avisos sobre **Knock**, por HTTP directo (sin SDK, mismo criterio
 * que Resend en `lib/leads/notificar.ts` y Mercado Pago en `lib/suscripcion/`).
 * Es el único archivo que conoce la dirección de la API de Knock.
 *
 * Los canales (mail por Resend, in-app) se configuran en el dashboard de Knock,
 * no acá: este código sólo dispara el workflow.
 *
 * `KNOCK_API_KEY` es la clave secreta del entorno de Knock. Si falta tira un
 * error claro en vez de callar: un registro cuyo mail de confirmación no sale
 * no puede pasar por exitoso en silencio.
 *
 * Los errores NO llevan el mail del destinatario ni el cuerpo de la respuesta
 * (Knock puede devolver el payload en sus mensajes de validación), porque
 * `log.error` los manda a un tercero y ahí no viajan datos de personas
 * (lib/observabilidad/log.ts). Por eso tampoco se encadena `cause`.
 */
export function avisosPorKnock(): PuertoAvisos {
  return {
    async enviar(workflow, destinatario, datos) {
      // trim: un salto de línea pegado en el .env rompería el header Authorization.
      const clave = process.env.KNOCK_API_KEY?.trim()
      if (!clave) throw new Error('Falta KNOCK_API_KEY: no se puede enviar el aviso')

      let respuesta: Response
      try {
        respuesta = await fetch(`https://api.knock.app/v1/workflows/${encodeURIComponent(workflow)}/trigger`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${clave}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ recipients: [{ id: destinatario.id, email: destinatario.email }], data: datos }),
          // Que un Knock colgado no deje al visitante esperando en el registro.
          signal: AbortSignal.timeout(10_000),
        })
      } catch (e) {
        // Sólo el tipo de falla: el mensaje original podría traer la URL o el payload.
        throw new Error(`Knock no respondió (${e instanceof Error ? e.name : 'error de red'}) al disparar ${workflow}`)
      }

      if (!respuesta.ok) throw new Error(`Knock respondió ${respuesta.status} al disparar ${workflow}`)
    },
  }
}
