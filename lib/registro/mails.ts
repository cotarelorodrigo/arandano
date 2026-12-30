import { randomUUID } from 'node:crypto'
import type { PiezasDeOrigen } from '@/lib/auth/origen'
import {
  WORKFLOW_CONFIRMAR_REGISTRO,
  WORKFLOW_YA_TENES_NEGOCIO,
  type DatosDe,
  type PuertoAvisos,
} from '@/lib/avisos/puerto'
import { log } from '@/lib/observabilidad/log'
import { direccionDelNegocio, linkDeConfirmacion, linkDeLogin } from './enlaces'

/**
 * Los dos mails del registro, compartidos por `registrar` y `reenviar` para
 * que los dos manden exactamente lo mismo.
 *
 * Devuelven `false` en vez de tirar cuando el aviso no sale: el spec
 * (*Errores*) no quiere un 500 sino una pantalla que diga qué pasó, y la
 * decisión de qué responder es de quien llama. El log lleva el id del
 * pendiente y nada más — ni mail, ni nombre, ni token, ni subdominio
 * (regla de observabilidad: un log viaja a un tercero).
 */

/** "Confirmá tu negocio". Destinatario inline atado al pendiente (spec, *El mail*). */
export async function mandarConfirmacion(
  avisos: PuertoAvisos,
  piezas: PiezasDeOrigen,
  p: { pendienteId: string; email: string; nombreNegocio: string; subdominio: string; token: string },
): Promise<boolean> {
  // Tipado contra VARIABLES_DE_WORKFLOW: son las variables de la plantilla de Knock.
  const datos: DatosDe<typeof WORKFLOW_CONFIRMAR_REGISTRO> = {
    negocio: p.nombreNegocio,
    direccion: direccionDelNegocio(p.subdominio, piezas),
    link: linkDeConfirmacion(p.token, piezas),
  }
  try {
    await avisos.enviar(WORKFLOW_CONFIRMAR_REGISTRO, { id: `registro:${p.pendienteId}`, email: p.email }, datos)
    return true
  } catch (error) {
    log.error('[registro] no salió el mail de confirmación', { pendienteId: p.pendienteId }, error)
    return false
  }
}

/**
 * "Ya tenés un negocio en x.arandano.app". `subdominio` es el del local que
 * YA existe: este mail es el único lugar al que puede ir (anti-enumeración,
 * ver `registrar`).
 *
 * No hay pendiente, así que el id del destinatario de Knock es uno al azar por
 * envío: el spec descarta identificar a la persona como usuario permanente de
 * Knock, y un id derivado del mail sería una forma de guardarlo. Por la misma
 * razón el log de una falla va sin atributos: no hay ningún id propio que
 * poner que no identifique a la persona.
 *
 * El id al azar NO impide que Knock guarde el mail: lo guarda como usuario
 * igual, aceptado en el spec (*El mail*).
 */
export async function mandarYaTenesNegocio(
  avisos: PuertoAvisos,
  piezas: PiezasDeOrigen,
  p: { email: string; subdominio: string },
): Promise<boolean> {
  // Tipado contra VARIABLES_DE_WORKFLOW: son las variables de la plantilla de Knock.
  const datos: DatosDe<typeof WORKFLOW_YA_TENES_NEGOCIO> = {
    direccion: direccionDelNegocio(p.subdominio, piezas),
    link: linkDeLogin(p.subdominio, piezas),
  }
  try {
    await avisos.enviar(WORKFLOW_YA_TENES_NEGOCIO, { id: `registro:${randomUUID()}`, email: p.email }, datos)
    return true
  } catch (error) {
    log.error('[registro] no salió el mail de "ya tenés un negocio"', {}, error)
    return false
  }
}

/** El texto de pantalla cuando el mail del ALTA no salió. Uno solo para los
 *  dos mails: un texto distinto delataría cuál de los dos era. (Reenviar no lo
 *  usa: responde ok siempre, ver reenviar.ts.) */
export const MENSAJE_ENVIO = 'No pudimos mandarte el mail. Probá de nuevo en un rato.'
