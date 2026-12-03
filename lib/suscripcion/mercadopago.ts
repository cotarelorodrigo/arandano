import { randomUUID } from 'node:crypto'
import { ANIOS_DE_HORIZONTE } from './acceso'
import {
  ErrorDeMercadoPago,
  type CobroMp,
  type EstadoSuscripcionMp,
  type PuertoMercadoPago,
  type SuscripcionMp,
} from './puerto'

/**
 * Mercado Pago por HTTP directo, sin el SDK. Es el ÚNICO archivo que conoce la
 * dirección de la API (test/limite-de-mercadopago.test.ts). Toda respuesta no
 * 2xx y todo error de red salen como `ErrorDeMercadoPago`.
 */
const BASE = 'https://api.mercadopago.com'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

function estado(s: string): EstadoSuscripcionMp {
  // MP escribe `cancelled` en lecturas y acepta `canceled` en escrituras.
  return (s === 'cancelled' ? 'canceled' : s) as EstadoSuscripcionMp
}

function fecha(s: unknown): Date | null {
  return typeof s === 'string' ? new Date(s) : null
}

function cobro(j: Json): CobroMp {
  // Sin esto, String(undefined) daría "undefined": un cobro que no coincide con
  // ninguna suscripción y que la reconciliación descartaría sin decir nada.
  if (j.preapproval_id == null) {
    throw new ErrorDeMercadoPago(null, `el cobro ${j.id} vino sin preapproval_id`)
  }
  return {
    id: String(j.id),
    preapprovalId: String(j.preapproval_id),
    monto: Number(j.transaction_amount),
    fechaDebito: new Date(j.debit_date),
    pagoId: j.payment?.id != null ? String(j.payment.id) : null,
    pagoEstado: j.payment?.status ?? null,
  }
}

/**
 * Tamaño de página de la búsqueda de cobros: 12 es el MÁXIMO que acepta
 * Mercado Pago (medido el 2026-12-03: `limit=20` y `limit=50` responden 400
 * "Invalid value for limit"), y también su default.
 */
const POR_PAGINA = 12
/**
 * Tope de páginas: 100 × 12 son 1200 cobros, un siglo de una suscripción
 * mensual. Sólo existe para que una respuesta rota (un `total` que nunca se
 * alcanza) no deje el loop girando.
 */
const MAX_PAGINAS = 100

/**
 * Cuánto se espera a Mercado Pago por pedido. Sin tope, un Mercado Pago
 * colgado cuelga el timer diario con el lock tomado (y la corrida del día
 * siguiente se saltea), o retiene el webhook.
 */
const TIMEOUT_MS = 15_000

function suscripcion(j: Json): SuscripcionMp {
  return {
    id: String(j.id),
    estado: estado(j.status),
    monto: Number(j.auto_recurring?.transaction_amount),
    externalReference: j.external_reference ?? null,
    proximoDebito: fecha(j.next_payment_date),
    initPoint: j.init_point ?? null,
  }
}

export function puertoMercadoPago(accessToken: string, f: typeof fetch = fetch): PuertoMercadoPago {
  async function llamar(metodo: string, ruta: string, cuerpo?: unknown): Promise<Json> {
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` }
    if (cuerpo !== undefined) headers['Content-Type'] = 'application/json'
    if (metodo === 'POST') headers['X-Idempotency-Key'] = randomUUID()
    let r: Response
    try {
      r = await f(`${BASE}${ruta}`, {
        method: metodo,
        headers,
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (e) {
      throw new ErrorDeMercadoPago(null, `Sin respuesta de Mercado Pago: ${(e as Error).message}`)
    }
    if (!r.ok) {
      throw new ErrorDeMercadoPago(r.status, `Mercado Pago respondió ${r.status} en ${metodo} ${ruta}`)
    }
    try {
      return (await r.json()) as Json
    } catch {
      throw new ErrorDeMercadoPago(r.status, `Respuesta ilegible de Mercado Pago en ${metodo} ${ruta}`)
    }
  }

  return {
    async crearSuscripcion(e) {
      const autoRecurring: Json = {
        frequency: 1,
        frequency_type: 'months',
        transaction_amount: e.monto,
        currency_id: 'ARS',
      }
      if (e.inicio) {
        const fin = new Date(e.inicio)
        fin.setUTCFullYear(fin.getUTCFullYear() + ANIOS_DE_HORIZONTE)
        autoRecurring.start_date = e.inicio.toISOString()
        autoRecurring.end_date = fin.toISOString()
      }
      return suscripcion(
        await llamar('POST', '/preapproval', {
          reason: e.motivo,
          status: 'pending',
          payer_email: e.payerEmail,
          external_reference: e.externalReference,
          back_url: e.backUrl,
          auto_recurring: autoRecurring,
        }),
      )
    },
    async leerSuscripcion(id) {
      return suscripcion(await llamar('GET', `/preapproval/${encodeURIComponent(id)}`))
    },
    async leerCobro(id): Promise<CobroMp> {
      return cobro(await llamar('GET', `/authorized_payments/${encodeURIComponent(id)}`))
    },
    async buscarCobros(preapprovalId): Promise<CobroMp[]> {
      const todos: CobroMp[] = []
      for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
        // El offset sale de lo recibido, no de páginas × 12: si Mercado Pago
        // devolviera una página corta en el medio, se saltearían cobros.
        const ruta =
          `/authorized_payments/search?preapproval_id=${encodeURIComponent(preapprovalId)}` +
          `&offset=${todos.length}&limit=${POR_PAGINA}`
        const j = await llamar('GET', ruta)
        const resultados: Json[] = Array.isArray(j.results) ? j.results : []
        todos.push(...resultados.map(cobro))
        if (resultados.length === 0) break
        const total = Number(j.paging?.total)
        if (!Number.isFinite(total)) {
          // Sin total, una página incompleta es la última; una llena no dice
          // si hay más, y darla por terminada podría dejar afuera justo el
          // cobro más reciente.
          if (resultados.length < POR_PAGINA) break
          throw new ErrorDeMercadoPago(null, `la búsqueda de cobros vino sin paging.total en GET ${ruta}`)
        }
        if (todos.length >= total) break
      }
      return todos
    },
    async cambiarMonto(id, monto) {
      await llamar('PUT', `/preapproval/${encodeURIComponent(id)}`, {
        auto_recurring: { transaction_amount: monto, currency_id: 'ARS' },
      })
    },
    async cancelar(id) {
      await llamar('PUT', `/preapproval/${encodeURIComponent(id)}`, { status: 'canceled' })
    },
  }
}
