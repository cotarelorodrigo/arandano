import { logs } from '@opentelemetry/api-logs'
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { BatchLogRecordProcessor, LoggerProvider, type LogRecordExporter } from '@opentelemetry/sdk-logs'

/** Región US de PostHog: la del proyecto, y la más cerca del VPS de Ashburn. */
export const HOST_POR_DEFECTO = 'https://us.i.posthog.com'

/**
 * Cada cuánto se manda el lote. El default de OpenTelemetry es 5 s, y es
 * también lo que se pierde en cada deploy: Next atiende el SIGTERM con su
 * propio handler, que hace `process.exit` sin esperar a nadie
 * (next/dist/server/lib/start-server.js), así que el vaciado de abajo es
 * best-effort. Con 1 s la pérdida máxima es un segundo de logs por deploy.
 * No se usa SimpleLogRecordProcessor, que es lo que trae la guía de PostHog:
 * hace un request HTTP por registro, y con 2 vCPU eso no es gratis.
 */
const INTERVALO_DE_ENVIO_MS = 1000

/**
 * Arranca la exportación de logs a PostHog, o no hace nada si falta la clave.
 *
 * La clave (`phc_…`) es la clave pública del proyecto: sólo sirve para mandar
 * datos, no para leerlos, y por eso va inline en `docker/compose.prod.yml` y
 * no en el `.env`. Que esté sólo en prod es la forma de que dev, stage, el
 * ensayo y los tests no ensucien los logs de producción: sin clave, este
 * módulo devuelve null y `lib/observabilidad/log.ts` sólo escribe en consola.
 *
 * `exportador` existe para los tests; en producción es el OTLP/HTTP.
 */
export function iniciarExportacionDeLogs(
  env: Record<string, string | undefined> = process.env,
  exportador?: LogRecordExporter,
): LoggerProvider | null {
  const clave = env.POSTHOG_PROJECT_KEY?.trim()
  if (!clave) return null

  const host = (env.POSTHOG_HOST?.trim() || HOST_POR_DEFECTO).replace(/\/+$/, '')
  const exporter =
    exportador ??
    new OTLPLogExporter({
      url: `${host}/i/v1/logs`,
      headers: { Authorization: `Bearer ${clave}` },
    })

  const provider = new LoggerProvider({
    resource: resourceFromAttributes({
      'service.name': 'arandano',
      // El mismo SHA que reporta /api/health: es lo que dice qué imagen
      // escribió cada log, y lo que se cruza contra los tags de deploy.
      ...(env.GIT_SHA ? { 'service.version': env.GIT_SHA } : {}),
    }),
    processors: [new BatchLogRecordProcessor({ exporter, scheduledDelayMillis: INTERVALO_DE_ENVIO_MS })],
  })

  logs.setGlobalLoggerProvider(provider)
  process.once('SIGTERM', () => {
    provider.forceFlush().catch(() => {})
  })
  return provider
}
