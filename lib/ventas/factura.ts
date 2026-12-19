import type { EstadoComprobante, Prisma } from '@/generated/prisma/client'
import { numeroVisible, VIVAS, type ComprobanteDeVenta } from '@/lib/facturacion/comprobantes'
import type { Receptor } from '@/lib/facturacion/puerto'
import { formatearFechaCorta, formatearHora } from '@/lib/formato/mostrar'

/**
 * La factura ARCA de una venta, como la leen sus dos pantallas (plan 2 de
 * facturación ARCA, Task 7): el chip del listado de /ventas y la tarjeta
 * "Comprobante" del detalle. Sin sesión ni consultas: todo lo que se puede
 * probar sin un request vive acá.
 */

// ─── El listado ────────────────────────────────────────────────────────────

/**
 * El pedazo del `select` del listado que trae la factura viva de cada venta,
 * en la MISMA consulta que lista las ventas: una relación anidada, no una
 * query por fila. "Viva" es lo mismo que para el motor (`VIVAS`, el índice
 * parcial `comprobantes_una_factura_viva`), así que hay a lo sumo una; el
 * `take` lo dice igual.
 */
export const FACTURA_VIVA = {
  where: { tipo: 'FACTURA', estado: { in: VIVAS } },
  select: { estado: true },
  take: 1,
} satisfies Prisma.Venta$comprobantesArgs

export type FacturaDelListado = 'FACTURADA' | 'PENDIENTE' | null

/**
 * Qué dice el chip: autorizada es `Facturada`; pendiente, indeterminada o en
 * conflicto, `Factura pendiente` —hay algo que mirar en el detalle—; sin
 * factura viva (nunca se pidió, o la última se rechazó), nada: el chip de
 * siempre.
 */
export function facturaDelListado(comprobantes: { estado: EstadoComprobante }[]): FacturaDelListado {
  const viva = comprobantes.find((c) => VIVAS.includes(c.estado))
  if (!viva) return null
  return viva.estado === 'AUTORIZADO' ? 'FACTURADA' : 'PENDIENTE'
}

// ─── El detalle ────────────────────────────────────────────────────────────

const ROTULO: Record<EstadoComprobante, string> = {
  AUTORIZADO: 'Autorizada',
  PENDIENTE: 'Pendiente',
  INDETERMINADO: 'Sin confirmar',
  EN_CONFLICTO: 'En revisión',
  RECHAZADO: 'Rechazada',
  CERRADO_SIN_EMITIR: 'Sin emitir',
}

const CONDICION: Record<Receptor['condicion'], string> = {
  CONSUMIDOR_FINAL: 'Consumidor final',
  MONOTRIBUTO: 'Monotributo',
  RESPONSABLE_INSCRIPTO: 'Responsable inscripto',
  EXENTO: 'Exento',
  NO_ALCANZADO: 'No alcanzado',
}

/**
 * Una PENDIENTE sin `error` y más vieja que `EN_VUELO_MS` es una emisión que
 * se cortó antes de guardar el desenlace. Reintentar es seguro: primero le
 * pregunta a ARCA qué pasó con esa clave.
 */
const PENDIENTE_SIN_ERROR = 'Todavía no tenemos la respuesta de ARCA. Tocá Reintentar: nunca se emite dos veces.'

/**
 * Cuánto se espera antes de ofrecer Reintentar sobre una PENDIENTE sin
 * `error`: la llamada a ARCA tiene un tope de 20 s (`TOPE_MS`,
 * lib/facturacion/arca.ts) desde que se tomó la fila, así que pasados 25 la
 * primera emisión ya terminó o se cortó. Antes, Reintentar invitaría a tocarlo
 * encima de una llamada en vuelo — sin riesgo de una segunda factura (la clave
 * es la misma), pero con un "Preguntando a ARCA…" que no aporta nada.
 */
export const EN_VUELO_MS = 25_000

const EMITIENDO = 'Le estamos pidiendo la factura a ARCA. Recargá la página en unos segundos.'

export const SIN_FACTURA = 'Sin factura ARCA'

/** Un comprobante ya resuelto a texto: lo que cruza al componente cliente. */
export type ComprobanteVisible = {
  id: string
  estado: EstadoComprobante
  rotulo: string
  // 'Factura C 00003-00000012', sólo autorizada.
  titulo: string | null
  cae: string | null
  // '29/12/2026'
  vence: string | null
  receptor: string
  // El `error` del motor tal cual (sus textos ya dicen qué hacer).
  mensaje: string | null
  // '19/12/2026 · 14:42'
  cuando: string
  reintentable: boolean
}

function visible(c: ComprobanteDeVenta, ahora: Date): ComprobanteVisible {
  const numero = numeroVisible(c)
  const autorizado = c.estado === 'AUTORIZADO'
  const emitiendo =
    c.estado === 'PENDIENTE' && c.error === null && ahora.getTime() - c.actualizadoEn.getTime() < EN_VUELO_MS
  return {
    id: c.id,
    estado: c.estado,
    rotulo: emitiendo ? 'Emitiendo…' : ROTULO[c.estado],
    titulo: autorizado && numero ? `Factura ${c.clase} ${numero}` : null,
    cae: autorizado ? c.cae : null,
    // 'YYYY-MM-DD' es el día fiscal: se da vuelta como texto, sin pasar por
    // un Date que lo correría de huso.
    vence: autorizado && c.caeVence ? c.caeVence.split('-').reverse().join('/') : null,
    receptor: c.receptor.documento
      ? `${CONDICION[c.receptor.condicion]} · ${c.receptor.documento.tipo} ${c.receptor.documento.numero}`
      : CONDICION[c.receptor.condicion],
    mensaje: c.error ?? (emitiendo ? EMITIENDO : c.estado === 'PENDIENTE' ? PENDIENTE_SIN_ERROR : null),
    cuando: `${formatearFechaCorta(c.creadoEn)} · ${formatearHora(c.creadoEn)}`,
    reintentable: !emitiendo && (c.estado === 'PENDIENTE' || c.estado === 'INDETERMINADO'),
  }
}

/**
 * "La" factura de la venta y los intentos anteriores. La principal es la viva
 * si hay una —puede no ser la más nueva: un rechazo posterior no la tapa—, y
 * si no, la última que se intentó. Las notas de crédito (plan 3) no entran:
 * esta tarjeta habla de la factura.
 */
export function tarjetaDeComprobante(
  comprobantes: ComprobanteDeVenta[],
  // Inyectable para los tests del borde de `EN_VUELO_MS`.
  ahora: Date = new Date(),
): {
  principal: ComprobanteVisible | null
  anteriores: ComprobanteVisible[]
} {
  const facturas = comprobantes.filter((c) => c.tipo === 'FACTURA')
  const principal = facturas.find((c) => VIVAS.includes(c.estado)) ?? facturas[0] ?? null
  return {
    principal: principal ? visible(principal, ahora) : null,
    anteriores: facturas.filter((c) => c !== principal).map((c) => visible(c, ahora)),
  }
}

/**
 * Si la tarjeta ofrece Facturar (o Volver a facturar): las tres puertas
 * abiertas (`lista`, de `facturacionParaCobrar`), la venta sin anular, y
 * ninguna factura viva — después de un rechazo o de un cierre sin emitir se
 * vuelve a facturar con una fila nueva. El motor lo vuelve a preguntar todo;
 * esto es sólo no ofrecer lo que va a fallar.
 */
export function seOfreceFacturar(e: {
  lista: boolean
  anulada: boolean
  principal: Pick<ComprobanteVisible, 'estado'> | null
}): boolean {
  if (!e.lista || e.anulada) return false
  return e.principal === null || !VIVAS.includes(e.principal.estado)
}

/**
 * Si la venta tiene una factura viva: hasta el plan 3 (nota de crédito) no se
 * anula ni se corrigen sus pagos. El motor lo rechaza igual
 * (`VENTA_FACTURADA_SIN_NC`, `VENTA_FACTURADA`); esto es para no ofrecer los
 * controles.
 */
export function conFacturaViva(principal: Pick<ComprobanteVisible, 'estado'> | null): boolean {
  return principal !== null && VIVAS.includes(principal.estado)
}

/** Lo que dice el detalle en lugar de los controles de anular y corregir. */
export const BLOQUEO_POR_FACTURA =
  'Esta venta tiene factura ARCA: no se puede anular ni corregir hasta que esté disponible la nota de crédito.'

/** La fila "Comprobante" del panel Resumen. */
export function textoDeComprobante(principal: ComprobanteVisible | null): string {
  if (principal?.titulo) return principal.titulo
  if (principal && VIVAS.includes(principal.estado)) return 'Factura pendiente'
  return SIN_FACTURA
}

/**
 * El comprador con el que se precarga "Facturar": el del cliente de la venta,
 * si su ficha tiene documento (el motor lo guarda ahí cada vez que se factura
 * a alguien identificado). Sin documento, null: consumidor final.
 */
export function receptorDelCliente(
  cliente: {
    documentoTipo: 'DNI' | 'CUIT' | null
    documentoNumero: string | null
    condicionIva: Receptor['condicion'] | null
  } | null,
): Receptor | null {
  if (!cliente?.documentoTipo || !cliente.documentoNumero) return null
  return {
    condicion: cliente.condicionIva ?? 'CONSUMIDOR_FINAL',
    documento: { tipo: cliente.documentoTipo, numero: cliente.documentoNumero },
  }
}
