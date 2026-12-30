import { PostHog, type PostHogOptions } from 'posthog-node'
import { registrarCaptura } from './captura'
import { filtrarEvento } from './filtro'
import { HOST_POR_DEFECTO } from './host'

/**
 * Tope de errores por minuto. Con Postgres caído cada request tira, y sin tope
 * un corte de media hora se lleva la cuota del mes. Los logs no tienen tope, así
 * que el detalle completo sigue estando ahí.
 */
export const MAX_POR_MINUTO = 60

/**
 * Arranca PostHog Error Tracking del servidor, o no hace nada sin la clave
 * (misma regla que `iniciarExportacionDeLogs`: sólo prod la declara).
 *
 * `fetch` existe para los tests.
 */
export function iniciarSeguimientoDeErrores(
  env: Record<string, string | undefined> = process.env,
  opciones: Pick<PostHogOptions, 'fetch'> = {},
): PostHog | null {
  const clave = env.POSTHOG_PROJECT_KEY?.trim()
  if (!clave) return null

  const cliente = new PostHog(clave, {
    host: (env.POSTHOG_HOST?.trim() || HOST_POR_DEFECTO).replace(/\/+$/, ''),
    // El mismo segundo que los logs, y por lo mismo: es lo que se pierde en
    // cada deploy, porque Next sale con process.exit sin esperar a nadie.
    flushInterval: 1000,
    before_send: (evento) => filtrarEvento(evento),
    ...opciones,
  })

  let ventana = 0
  let enviados = 0
  registrarCaptura((error, atributos) => {
    const minuto = Math.floor(Date.now() / 60_000)
    if (minuto !== ventana) {
      ventana = minuto
      enviados = 0
    }
    if (++enviados > MAX_POR_MINUTO) return
    const tenant = typeof atributos.tenant_id === 'string' ? atributos.tenant_id : undefined
    cliente.captureException(error, {
      // El local y no la persona: "usuarios afectados" se lee como "locales
      // afectados". Sin local, un id fijo para no inventar un usuario por error.
      distinctId: tenant ?? 'servidor',
      properties: { ...atributos, origen: 'servidor', version: env.GIT_SHA, $process_person_profile: false },
    })
  })
  process.once('SIGTERM', () => {
    cliente.flush().catch(() => {})
  })
  return cliente
}
