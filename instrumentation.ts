import type { Instrumentation } from 'next'

/**
 * Next carga este archivo una vez al arrancar el servidor (Next 15+, sin
 * `instrumentationHook`). Arranca la exportación de logs a PostHog y
 * su Error Tracking; ver lib/observabilidad/.
 *
 * El import es dinámico y detrás de NEXT_RUNTIME a propósito: el SDK de
 * OpenTelemetry es sólo de Node, y un import estático lo metería también en el
 * bundle del runtime edge.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { iniciarExportacionDeLogs } = await import('./lib/observabilidad/iniciar')
    iniciarExportacionDeLogs()
    const { iniciarSeguimientoDeErrores } = await import('./lib/observabilidad/iniciar-errores')
    iniciarSeguimientoDeErrores()
  }
}

/**
 * Todo error que Next no logró atajar —render de un componente de servidor,
 * route handler, server action— pasa por acá. Es lo que hacía Sentry: sin este
 * hook, un 500 sólo quedaría en `docker logs`.
 *
 * Next ya escribe el error en consola por su cuenta, así que esto sólo emite
 * hacia PostHog. El host va como atributo porque es lo que dice de qué local
 * vino el error (subdominio → tenant, ver lib/tenant/desde-request.ts).
 */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  const { logs, SeverityNumber } = await import('@opentelemetry/api-logs')
  const { atributosDeError, NOMBRE_DEL_LOGGER } = await import('./lib/observabilidad/log')
  const { capturarError } = await import('./lib/observabilidad/captura')
  capturarError(error, {
    'http.request.method': request.method,
    'http.route': context.routePath,
    'next.route_type': context.routeType,
  })
  const host = request.headers['host']
  try {
    logs.getLogger(NOMBRE_DEL_LOGGER).emit({
      severityNumber: SeverityNumber.ERROR,
      severityText: 'ERROR',
      body: `error no atrapado en ${request.method} ${context.routePath}`,
      attributes: {
        'http.request.method': request.method,
        // routePath ('/clientes/[id]') y no request.path: el path real lleva
        // ids y querystring, y el patrón de la ruta es lo que agrupa.
        'http.route': context.routePath,
        'next.route_type': context.routeType,
        'next.router_kind': context.routerKind,
        ...(typeof host === 'string' ? { 'http.host': host } : {}),
        ...(typeof (error as { digest?: unknown }).digest === 'string'
          ? { 'next.digest': (error as { digest: string }).digest }
          : {}),
        ...atributosDeError(error),
      },
    })
  } catch {
    // Igual que en log.ts: reportar un error nunca puede generar otro.
  }
}
