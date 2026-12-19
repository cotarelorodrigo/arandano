import type { Destinatario, PuertoAvisos } from '@/lib/avisos/puerto'

export type EnvioFalso = { workflow: string; destinatario: Destinatario; datos: Record<string, string> }

/** Doble del puerto de avisos: guarda lo que se le pide enviar. `falla` hace que tire. */
export function avisosFalso(opciones: { falla?: Error } = {}): PuertoAvisos & { enviados: EnvioFalso[] } {
  const enviados: EnvioFalso[] = []
  return {
    enviados,
    async enviar(workflow, destinatario, datos) {
      if (opciones.falla) throw opciones.falla
      enviados.push({ workflow, destinatario, datos })
    },
  }
}
