/**
 * El puerto de avisos: lo único que el resto de la app sabe sobre cómo se manda
 * un mail transaccional. **Este archivo no importa nada.** El proveedor (Knock)
 * vive en `knock.ts`; los tests de todo lo demás usan un doble de ESTE tipo
 * (`test/avisos-falso.ts`), así que ningún test toca la red.
 */
export type Destinatario = { id: string; email: string }

export interface PuertoAvisos {
  /**
   * Dispara el workflow `workflow` para `destinatario`. **Tira** si el aviso no
   * salió: decidir si eso es fatal o se loguea y sigue le toca a quien llama.
   * Los mensajes de error no llevan el mail ni el cuerpo de la respuesta.
   */
  enviar(workflow: string, destinatario: Destinatario, datos: Record<string, string>): Promise<void>
}

/** Workflows de Knock (claves definidas en el dashboard, no en el código). */
export const WORKFLOW_CONFIRMAR_REGISTRO = 'confirmar-registro'
export const WORKFLOW_YA_TENES_NEGOCIO = 'registro-ya-tenes-negocio'
