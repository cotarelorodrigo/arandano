// El acceso de un local es una fecha (`accesoHasta`), no un estado que haya
// que mantener sincronizado con Mercado Pago: si un webhook se pierde, la
// fecha igual vence sola. `null` es un local exento (no paga).
// Toda la aritmética es en UTC, para que no dependa de la zona del servidor.

export const DIAS_DE_GRACIA = 10
export const DIAS_DE_TRIAL = 5
export const DIAS_DE_AVISO_DE_PRECIO = 30
export const HORAS_DE_ACCESO_PROVISORIO = 48
// Mercado Pago pide `end_date` cuando hay `start_date`: ponemos uno lejano.
export const ANIOS_DE_HORIZONTE = 10

export type Acceso = 'normal' | 'gracia' | 'suspendido_por_pago' | 'suspendido'
export type EstadoTenant = 'TRIAL' | 'ACTIVO' | 'SUSPENDIDO'

const MS_POR_DIA = 24 * 60 * 60 * 1000

/** Fin de la gracia: pasado este instante el local deja de entrar. */
export function finDeGracia(accesoHasta: Date): Date {
  return new Date(accesoHasta.getTime() + DIAS_DE_GRACIA * MS_POR_DIA)
}

export function accesoEfectivo(
  t: { estado: EstadoTenant; accesoHasta: Date | null },
  ahora: Date,
): Acceso {
  // La suspensión manual gana siempre, incluso sobre un local exento.
  if (t.estado === 'SUSPENDIDO') return 'suspendido'
  if (t.accesoHasta === null) return 'normal'
  if (ahora < t.accesoHasta) return 'normal'
  if (ahora < finDeGracia(t.accesoHasta)) return 'gracia'
  return 'suspendido_por_pago'
}

/** Nunca retrocede: max(actual, propuesto). null (exento) se queda null. */
export function extenderAcceso(actual: Date | null, propuesto: Date): Date | null {
  if (actual === null) return null
  return propuesto > actual ? propuesto : actual
}

/**
 * Hasta cuándo paga un cobro: la más tardía entre next_payment_date y
 * fechaDebito + 1 mes calendario.
 *
 * No se le cree a next_payment_date a ciegas (revisión final, I2): si Mercado
 * Pago todavía no lo corrió cuando llega el cobro, o es la fecha vieja de un
 * PreApproval cancelado (el cobro tardío que el spec manda acreditar), el
 * GREATEST del UPDATE no movería nada y un local que pagó caería en la gracia.
 */
export function accesoTrasCobro(e: { fechaDebito: Date; proximoDebito: Date | null }): Date {
  const unMes = unMesDespues(e.fechaDebito)
  return e.proximoDebito && e.proximoDebito > unMes ? e.proximoDebito : unMes
}

function unMesDespues(d: Date): Date {
  const mes = d.getUTCMonth() + 1
  // Día 0 del mes siguiente al destino = último día del destino: así el 31 de
  // enero cae el 28 de febrero y no el 3 de marzo.
  const ultimoDia = new Date(Date.UTC(d.getUTCFullYear(), mes + 1, 0)).getUTCDate()
  return new Date(
    Date.UTC(
      d.getUTCFullYear(),
      mes,
      Math.min(d.getUTCDate(), ultimoDia),
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds(),
    ),
  )
}
