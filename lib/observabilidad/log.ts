import { logs, SeverityNumber, type AnyValueMap } from '@opentelemetry/api-logs'
import { capturarError } from './captura'
import { ERRORES_CON_DATOS, MENSAJE_OMITIDO } from './filtro'

/**
 * El log de la aplicación: escribe en consola, como siempre, y además emite el
 * registro por OpenTelemetry hacia PostHog Logs.
 *
 * Por qué las dos cosas y no sólo PostHog: la consola es lo que lee `docker
 * logs`, y tiene que seguir sirviendo cuando PostHog no está — en dev, en
 * stage, en los tests, o en prod si la clave no llegó al compose. La
 * exportación la arranca `lib/observabilidad/iniciar.ts` desde
 * `instrumentation.ts`; mientras nadie la arranque, `logs.getLogger` devuelve
 * el logger no-op de la API y este módulo sólo escribe en consola.
 *
 * Un `log.error` con su error va además a Error Tracking (`captura.ts`), que es
 * lo que agrupa los repetidos en un issue.
 *
 * Reemplaza a Sentry (decisión del 2026-12-03, ver
 * docs/contexto/opciones-descartadas.md): los errores no atrapados entran por
 * `onRequestError` de instrumentation.ts, los atrapados por acá.
 *
 * Qué NO va en los atributos: datos de los clientes de un local (nombre, DNI,
 * CUIT, teléfono, texto de mensajes). Un log viaja a un tercero; un id no.
 */

export type Atributos = Record<string, string | number | boolean | null | undefined>

type Nivel = 'info' | 'warn' | 'error'

const SEVERIDAD: Record<Nivel, { numero: SeverityNumber; texto: string }> = {
  info: { numero: SeverityNumber.INFO, texto: 'INFO' },
  warn: { numero: SeverityNumber.WARN, texto: 'WARN' },
  error: { numero: SeverityNumber.ERROR, texto: 'ERROR' },
}

/** El nombre del logger, que en PostHog se lee como el scope del registro. */
export const NOMBRE_DEL_LOGGER = 'arandano'

const MAX_MENSAJE = 2000
const MAX_STACK = 4000

/**
 * Los atributos de un error según las convenciones semánticas de OpenTelemetry
 * (`exception.*`), que son las que PostHog muestra como error.
 *
 * El stacktrace va sin su primera línea: en V8 esa línea repite el mensaje, y
 * para los errores de `ERRORES_CON_DATOS` repetirlo ahí sería deshacer la
 * omisión de arriba.
 */
export function atributosDeError(error: unknown): Record<string, string> {
  if (!(error instanceof Error)) {
    return { 'exception.type': typeof error, 'exception.message': String(error).slice(0, MAX_MENSAJE) }
  }
  const tipo = error.constructor?.name && error.constructor.name !== 'Error' ? error.constructor.name : error.name
  const conDatos = ERRORES_CON_DATOS.has(tipo) || ERRORES_CON_DATOS.has(error.name)
  const atributos: Record<string, string> = {
    'exception.type': tipo,
    'exception.message': conDatos
      ? MENSAJE_OMITIDO
      : error.message.slice(0, MAX_MENSAJE),
  }
  const marcos = (error.stack ?? '')
    .split('\n')
    .filter((linea) => /^\s+at /.test(linea))
    .join('\n')
  if (marcos) atributos['exception.stacktrace'] = marcos.slice(0, MAX_STACK)
  return atributos
}

function emitir(nivel: Nivel, mensaje: string, atributos: Atributos = {}, error?: unknown): void {
  const extra: unknown[] = []
  if (Object.keys(atributos).length > 0) extra.push(atributos)
  if (error !== undefined) extra.push(error)
  console[nivel](mensaje, ...extra)

  // Un log que falla nunca puede tirar abajo lo que estaba logueando: casi
  // siempre se loguea justo desde un catch.
  try {
    const definidos: AnyValueMap = {}
    for (const [clave, valor] of Object.entries(atributos)) {
      if (valor !== undefined && valor !== null) definidos[clave] = valor
    }
    logs.getLogger(NOMBRE_DEL_LOGGER).emit({
      severityNumber: SEVERIDAD[nivel].numero,
      severityText: SEVERIDAD[nivel].texto,
      body: mensaje,
      attributes: error === undefined ? definidos : { ...definidos, ...atributosDeError(error) },
    })
  } catch {
    // Sin a dónde reportarlo: la línea de consola de arriba ya quedó.
  }

  // Sólo los `error` que traen un error: un warn es algo previsto, y sin
  // excepción no hay stack que agrupar.
  if (nivel === 'error' && error !== undefined) capturarError(error, atributos)
}

export const log = {
  info: (mensaje: string, atributos?: Atributos) => emitir('info', mensaje, atributos),
  warn: (mensaje: string, atributos?: Atributos, error?: unknown) => emitir('warn', mensaje, atributos, error),
  error: (mensaje: string, atributos?: Atributos, error?: unknown) => emitir('error', mensaje, atributos, error),
}
