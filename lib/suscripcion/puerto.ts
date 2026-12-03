/**
 * El puerto de Mercado Pago: lo único que el resto de la app sabe sobre cómo se
 * habla con el cobro. **Este archivo no importa nada.** La API HTTP vive detrás,
 * en `mercadopago.ts`, su único conocedor (test/limite-de-mercadopago.test.ts);
 * los tests de todo lo demás usan un doble de ESTE tipo.
 */

/** `cancelled` (con dos eles) se normaliza a `canceled` en la frontera. */
export type EstadoSuscripcionMp = 'pending' | 'authorized' | 'paused' | 'canceled'

export type SuscripcionMp = {
  id: string
  estado: EstadoSuscripcionMp
  monto: number
  externalReference: string | null
  proximoDebito: Date | null
  initPoint: string | null
}

export type CobroMp = {
  id: string
  preapprovalId: string
  monto: number
  fechaDebito: Date
  pagoId: string | null
  /** `'approved'` es el único estado que acredita. */
  pagoEstado: string | null
}

/** `status` es el HTTP de la respuesta, o `null` si no hubo respuesta (red). */
export class ErrorDeMercadoPago extends Error {
  constructor(
    readonly status: number | null,
    mensaje: string,
  ) {
    super(mensaje)
    this.name = 'ErrorDeMercadoPago'
  }
}

export type PuertoMercadoPago = {
  crearSuscripcion(e: {
    motivo: string
    monto: number
    payerEmail: string
    externalReference: string
    backUrl: string
    /** `null` = cobrar ya; con fecha, va `start_date` + `end_date` a ANIOS_DE_HORIZONTE. */
    inicio: Date | null
  }): Promise<SuscripcionMp>
  leerSuscripcion(id: string): Promise<SuscripcionMp>
  leerCobro(id: string): Promise<CobroMp>
  /**
   * Todos los cobros que Mercado Pago tiene de una suscripción, aprobados o
   * no. Es la red de la reconciliación (lib/suscripcion/notificacion.ts): no
   * depende de que el webhook de cada cobro se haya entregado.
   */
  buscarCobros(preapprovalId: string): Promise<CobroMp[]>
  cambiarMonto(id: string, monto: number): Promise<void>
  cancelar(id: string): Promise<void>
}
