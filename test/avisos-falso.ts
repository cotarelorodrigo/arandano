import { VARIABLES_DE_WORKFLOW, type Destinatario, type PuertoAvisos } from '@/lib/avisos/puerto'

export type EnvioFalso = { workflow: string; destinatario: Destinatario; datos: Record<string, string> }

/**
 * Doble del puerto de avisos: guarda lo que se le pide enviar. `falla` hace que tire.
 *
 * Rechaza un workflow que no esté en `VARIABLES_DE_WORKFLOW` o unos datos cuyas
 * claves no sean exactamente las de esa lista: así todo test que manda un mail
 * ata lo que manda el código a las variables documentadas de la plantilla.
 */
export function avisosFalso(opciones: { falla?: Error } = {}): PuertoAvisos & { enviados: EnvioFalso[] } {
  const enviados: EnvioFalso[] = []
  return {
    enviados,
    async enviar(workflow, destinatario, datos) {
      const esperadas = (VARIABLES_DE_WORKFLOW as Record<string, readonly string[]>)[workflow]
      if (!esperadas) throw new Error(`avisosFalso: workflow sin variables documentadas: ${workflow}`)
      const mandadas = Object.keys(datos).sort().join(',')
      if (mandadas !== [...esperadas].sort().join(',')) {
        throw new Error(`avisosFalso: ${workflow} manda [${mandadas}], la plantilla espera [${esperadas.join(',')}]`)
      }
      if (opciones.falla) throw opciones.falla
      enviados.push({ workflow, destinatario, datos })
    },
  }
}
