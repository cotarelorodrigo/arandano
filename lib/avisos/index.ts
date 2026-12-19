import { avisosPorKnock } from './knock'
import type { PuertoAvisos } from './puerto'

export type { PuertoAvisos, Destinatario } from './puerto'
export { WORKFLOW_CONFIRMAR_REGISTRO, WORKFLOW_YA_TENES_NEGOCIO } from './puerto'

let sustituto: PuertoAvisos | null = null

/** El puerto de avisos: el real (Knock) salvo que un test haya puesto otro. */
export function avisos(): PuertoAvisos {
  return sustituto ?? avisosPorKnock()
}

/**
 * Sólo para tests: pone un doble (`test/avisos-falso.ts`) y `null` lo saca.
 * Es sólo para tests: el código de la app debería recibir el puerto como
 * parámetro (como lib/suscripcion), con `avisos()` como valor por defecto.
 * Vive acá y no en un `vi.mock` para que el test no dependa de la ruta del
 * módulo que importa `avisos()`.
 */
export function usarAvisos(puerto: PuertoAvisos | null): void {
  sustituto = puerto
}
