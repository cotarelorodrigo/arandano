/**
 * El puente entre quien tiene un error en la mano (`log.error`,
 * `onRequestError`) y quien sabe mandarlo a Error Tracking
 * (`iniciar-errores.ts`). Está separado para que `log.ts`, que importa medio
 * repo —scripts incluidos—, no arrastre el SDK.
 *
 * En `globalThis` y no en una variable del módulo: Next empaqueta
 * `instrumentation.ts` aparte de las rutas, así que cada bundle tiene su propia
 * copia de este módulo y una variable registrada en uno no existe en el otro.
 * Es lo mismo que hace la API de OpenTelemetry con su provider global.
 */
export type Captura = (error: unknown, atributos: Record<string, unknown>) => void

const CLAVE = Symbol.for('arandano.captura-de-errores')
type Global = { [CLAVE]?: Captura }

export function registrarCaptura(captura: Captura | null): void {
  if (captura) (globalThis as Global)[CLAVE] = captura
  else delete (globalThis as Global)[CLAVE]
}

/** No hace nada si nadie registró una captura (dev, stage, tests, scripts). */
export function capturarError(error: unknown, atributos: Record<string, unknown> = {}): void {
  try {
    ;(globalThis as Global)[CLAVE]?.(error, atributos)
  } catch {
    // Reportar un error nunca puede generar otro.
  }
}
