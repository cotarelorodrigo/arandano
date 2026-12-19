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

/**
 * Las variables `data.*` que cada workflow recibe, y por lo tanto las únicas
 * que su plantilla del dashboard de Knock puede usar:
 *
 * - `confirmar-registro`: `data.negocio` (el nombre tipeado), `data.direccion`
 *   (`flor.arandano.app`) y `data.link` (el de /registro/confirmar con el token).
 * - `registro-ya-tenes-negocio`: `data.direccion` (la del local que ya existe)
 *   y `data.link` (el /login de ese local).
 *
 * Las plantillas viven en el dashboard, fuera del repo, así que nada compila
 * contra ellas: una variable renombrada acá deja el mail con un hueco en
 * blanco, sin error. Por eso esta lista es la fuente — `lib/registro/mails.ts`
 * arma los datos tipados con `DatosDe` y el doble de los tests
 * (`test/avisos-falso.ts`) rechaza un envío cuyas claves no sean exactamente
 * éstas— y la entrada del ciclo en `docs/contexto/proximos-pasos.md` la repite
 * para quien arma las plantillas. Cambiarla es cambiar también la plantilla.
 */
export const VARIABLES_DE_WORKFLOW = {
  [WORKFLOW_CONFIRMAR_REGISTRO]: ['negocio', 'direccion', 'link'],
  [WORKFLOW_YA_TENES_NEGOCIO]: ['direccion', 'link'],
} as const

export type WorkflowConocido = keyof typeof VARIABLES_DE_WORKFLOW

/** Los datos de un workflow: exactamente sus variables, todas string. */
export type DatosDe<W extends WorkflowConocido> = Record<(typeof VARIABLES_DE_WORKFLOW)[W][number], string>
