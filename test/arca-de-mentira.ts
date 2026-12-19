import {
  ErrorDeArca,
  type ErrorDeDatosFiscales,
  type FallaDeArca,
  type PuertoArca,
  type ResultadoDeEmision,
} from '@/lib/facturacion/puerto'

/**
 * El ARCA de mentira que usan todos los tests: un doble del PUERTO propio
 * (lib/facturacion/puerto.ts), no de `facturas`. Así ningún test del gate
 * habla con ARCA, y ninguno depende de cómo la librería arma sus objetos.
 *
 * Contesta lo que diga el guion:
 * - `ultimoAutorizado`: un número, o una falla que lanza como `ErrorDeArca`.
 *   Sin guion, 0.
 * - `emitir` / `recuperar`: una respuesta por llamada, en orden. Un error del
 *   guion se lanza; cualquier otra cosa se devuelve. Si el guion se queda sin
 *   respuestas, lanza: un test que llama más veces de las que pensó tiene que
 *   enterarse. Sin guion, `emitir` autoriza una Factura C con números
 *   correlativos y `recuperar` contesta `SIN_RESERVA`.
 * - `validar`: el error a lanzar, o `null` (default) para dejar pasar.
 *
 * `llamadas` anota cada llamada en orden, con el CUIT representado y, en las
 * que la tienen, la clave de idempotencia.
 */
type Guion = {
  ultimoAutorizado: number | FallaDeArca
  emitir: (ResultadoDeEmision | ErrorDeArca | ErrorDeDatosFiscales)[]
  recuperar: (ResultadoDeEmision | { tipo: 'SIN_RESERVA' } | ErrorDeArca)[]
  validar: ErrorDeDatosFiscales | null
}

type Llamada = { metodo: string; clave?: string; cuit: string }

function siguiente<T>(cola: (T | Error)[], metodo: string): T {
  if (cola.length === 0) throw new Error(`arcaDeMentira: el guion no tiene más respuestas para ${metodo}`)
  const r = cola.shift()!
  if (r instanceof Error) throw r
  return r
}

export function arcaDeMentira(guion: Partial<Guion> = {}): PuertoArca & { llamadas: Llamada[] } {
  const llamadas: Llamada[] = []
  const emitir = guion.emitir ? [...guion.emitir] : null
  const recuperar = guion.recuperar ? [...guion.recuperar] : null
  let ultimoNumero = 0

  return {
    llamadas,

    async ultimoAutorizado({ cuitRepresentado }) {
      llamadas.push({ metodo: 'ultimoAutorizado', cuit: cuitRepresentado })
      const r = guion.ultimoAutorizado ?? 0
      if (typeof r === 'number') return r
      throw new ErrorDeArca(r, `falla simulada: ${r}`)
    },

    validar({ cuitRepresentado }) {
      llamadas.push({ metodo: 'validar', cuit: cuitRepresentado })
      if (guion.validar) throw guion.validar
    },

    async emitir({ cuitRepresentado, clave, pedido }) {
      llamadas.push({ metodo: 'emitir', clave, cuit: cuitRepresentado })
      if (emitir) return siguiente<ResultadoDeEmision>(emitir, 'emitir')
      ultimoNumero += 1
      return {
        tipo: 'AUTORIZADO',
        tipoDeComprobante: 11,
        clase: 'C',
        numero: ultimoNumero,
        cae: '70000000000000',
        caeVence: pedido.fecha,
        fecha: pedido.fecha,
        qrUrl: null,
      }
    },

    async recuperar({ cuitRepresentado, clave }) {
      llamadas.push({ metodo: 'recuperar', clave, cuit: cuitRepresentado })
      if (recuperar) return siguiente<ResultadoDeEmision | { tipo: 'SIN_RESERVA' }>(recuperar, 'recuperar')
      return { tipo: 'SIN_RESERVA' }
    },
  }
}
