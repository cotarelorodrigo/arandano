import { Prisma } from '@/generated/prisma/client'
import type { EstadoComprobante } from '@/generated/prisma/client'
import { log } from '@/lib/observabilidad/log'
import { enTransaccionDeTenant, type ClienteTx } from '@/lib/tenant/transaccion'
import { ErrorDeVenta } from '@/lib/ventas/errores'
import { armarEntradaFiscal, fechaDeHoyEnBuenosAires } from './armar'
import { normalizarCuit } from './cuit'
import { ErrorFiscal } from './errores'
import type { ResumenComprobante } from './formato'
import {
  ErrorDeArca,
  ErrorDeInputFiscal,
  type CondicionDelReceptor,
  type EntradaFiscal,
  type PuertoArca,
  type ResultadoDeEmision,
} from './puerto'

/**
 * Facturar una venta ya cobrada, reintentar lo que quedó abierto y guardar lo
 * que dijo ARCA.
 *
 * **La emisión va después del commit, nunca adentro de una transacción**
 * (spec, decisión 3). Primero se escribe la fila `PENDIENTE` y se confirma;
 * recién después se llama a ARCA con el id de esa fila como clave de
 * idempotencia (decisión 9). Así, si el proceso muere a mitad de camino, lo
 * que queda es una fila abierta que se reintenta con la MISMA clave —y la
 * librería no emite dos veces con la misma clave—, nunca un comprobante en
 * ARCA del que la base no sabe nada. Y la llamada, que puede tardar 20
 * segundos, no retiene una de las 5 conexiones del pool.
 *
 * **Después de crear la fila, nada se relanza al llamador.** La venta ya está
 * cobrada: una falla de ARCA termina en un estado guardado (`PENDIENTE`,
 * `RECHAZADO`…) que la pantalla muestra y que se resuelve reintentando, no en
 * un error que haga creer que el cobro falló.
 *
 * Quién decide si se puede emitir (puerto configurado, `tiene('arca')` del
 * plan) es quien llama: acá llega un puerto, no `null`. Lo que sí se mira acá
 * es la configuración fiscal del tenant, porque de ella sale el CUIT emisor y
 * nunca del pedido (decisión 12).
 */

export type ReceptorPedido = { condicion: CondicionDelReceptor; cuit?: string; dni?: string }

/** Las que cuentan como factura de la venta: el índice parcial
 *  `comprobantes_fiscales_una_factura_viva` admite a lo sumo una. */
const VIVAS: EstadoComprobante[] = ['PENDIENTE', 'INDETERMINADO', 'AUTORIZADO']

/** Las que bloquean tocar la venta y volver a facturarla: las vivas y
 *  `EN_CONFLICTO`, porque ahí no se sabe qué hay en ARCA. */
const NO_LIBERAN: EstadoComprobante[] = [...VIVAS, 'EN_CONFLICTO']

/** Las únicas sobre las que se escribe un resultado: lo ya resuelto no se
 *  pisa con una respuesta que llegó tarde. */
const ABIERTAS: EstadoComprobante[] = ['PENDIENTE', 'INDETERMINADO']

const NO_RESPONDIO = 'ARCA no respondió'
const DELEGACION_REVOCADA = 'ARCA no nos deja facturar por este CUIT: revisá la delegación en /facturacion'
const INPUT_INVALIDO = 'los datos de la venta no alcanzan para armar el comprobante; si sigue pasando, escribinos'
const DETALLE_INDETERMINADO = {
  INCOMPLETO: 'ARCA tiene un comprobante en ese número pero no alcanza para saber si es este',
  BLOQUEADO: 'Otra factura de este local espera resolverse; reintentá esa primero',
} as const

const RESUMEN = {
  id: true,
  estado: true,
  clase: true,
  puntoDeVenta: true,
  numero: true,
  cae: true,
  caeVencimiento: true,
  qrUrl: true,
  detalleError: true,
} as const

type FilaResumen = Prisma.ComprobanteFiscalGetPayload<{ select: typeof RESUMEN }>

/** Una columna `DATE` llega como medianoche UTC: el día es el de la ISO. */
function dia(d: Date): string {
  return d.toISOString().slice(0, 10)
}

function aFecha(yyyyMmDd: string): Date {
  return new Date(`${yyyyMmDd}T00:00:00Z`)
}

function resumen(f: FilaResumen): ResumenComprobante {
  return {
    id: f.id,
    estado: f.estado,
    clase: f.clase as ResumenComprobante['clase'],
    puntoDeVenta: f.puntoDeVenta,
    numero: f.numero,
    cae: f.cae,
    caeVencimiento: f.caeVencimiento ? dia(f.caeVencimiento) : null,
    qrUrl: f.qrUrl,
    detalleError: f.detalleError,
  }
}

async function leerResumen(tenantId: string, id: string): Promise<ResumenComprobante> {
  return enTransaccionDeTenant(tenantId, async (tx) => {
    const f = await tx.comprobanteFiscal.findFirst({ where: { id }, select: RESUMEN })
    if (!f) throw new ErrorFiscal('COMPROBANTE_INEXISTENTE', 'No encontramos esa factura.')
    return resumen(f)
  })
}

function esP2002(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
}

/** Deja el receptor como lo espera ARCA, o lanza. Sin claves `undefined`: la
 *  entrada se congela como JSON y un reintento tiene que recibir exactamente
 *  la misma. */
function validarReceptor(r: ReceptorPedido): EntradaFiscal['receptor'] {
  const cuitTipeado = r.cuit?.trim() ?? ''
  const dniTipeado = (r.dni ?? '').replace(/[\s.]/g, '')
  const receptor: EntradaFiscal['receptor'] = { condicion: r.condicion }
  if (cuitTipeado !== '') receptor.cuit = normalizarCuit(cuitTipeado)
  if (dniTipeado !== '') {
    if (!/^\d{7,8}$/.test(dniTipeado)) {
      throw new ErrorFiscal('RECEPTOR_INVALIDO', 'El DNI tiene que tener 7 u 8 números.')
    }
    receptor.dni = dniTipeado
  }
  if (r.condicion !== 'CONSUMIDOR_FINAL' && !receptor.cuit) {
    throw new ErrorFiscal(
      'RECEPTOR_INVALIDO',
      'Para facturarle a un monotributista, responsable inscripto o exento hace falta su CUIT.',
    )
  }
  return receptor
}

type Preparada =
  | { tipo: 'EXISTENTE'; resumen: ResumenComprobante }
  | { tipo: 'NUEVA'; id: string; entrada: EntradaFiscal; cuitEmisor: string }

/** El paso 1 de `facturarVenta`, todo en una transacción y sin red. */
async function preparar(e: {
  tenantId: string
  ventaId: string
  usuarioId: string
  receptor: ReceptorPedido
  arca: PuertoArca
  ahora?: Date
}): Promise<Preparada> {
  return enTransaccionDeTenant(e.tenantId, async (tx) => {
    // El lock de la fila de la venta, ANTES de leer nada de lo que la factura
    // copia. Sin él, bajo READ COMMITTED, esta transacción lee `anulada_en` y
    // los pagos, inserta el comprobante sin confirmar, y una anulación o una
    // corrección de pagos que corre en paralelo no lo ve: las dos confirman y
    // queda una factura viva sobre una venta anulada, o sobre pagos que ya no
    // existen. Es el mismo `FOR UPDATE` con el que `reemplazarPagos` y
    // `anularVenta` serializan entre sí; con los tres tomándolo antes de
    // preguntar, el que llega segundo espera, vuelve a mirar y ve lo del
    // primero. Sin red adentro: `previsualizar` no hace I/O. Si la venta no
    // está (otro tenant, id inventado) no devuelve filas y el `findFirst` de
    // abajo dice `VENTA_INEXISTENTE` como siempre.
    await tx.$queryRaw`SELECT id FROM ventas WHERE id = ${e.ventaId}::uuid FOR UPDATE`

    const config = await tx.configuracionFiscal.findFirst({
      select: { cuit: true, condicion: true, puntoDeVenta: true, alicuotaPorDefecto: true, estado: true, ultimoError: true },
    })
    if (!config) {
      throw new ErrorFiscal('SIN_CONFIGURAR', 'Primero cargá los datos fiscales del local en /facturacion.')
    }
    if (config.estado !== 'VERIFICADA') {
      throw new ErrorFiscal(
        'DELEGACION_FALTA',
        config.ultimoError ?? 'Todavía no verificamos que ARCA nos deje facturar por tu CUIT: hacelo en /facturacion.',
      )
    }

    const venta = await tx.venta.findFirst({
      where: { id: e.ventaId },
      select: {
        id: true,
        clienteId: true,
        anuladaEn: true,
        items: {
          select: {
            moneda: true,
            cantidad: true,
            precioUnitario: true,
            articulo: { select: { tipo: true, alicuotaIva: true } },
          },
          orderBy: { id: 'asc' },
        },
        pagos: { select: { moneda: true, cubre: true, monto: true, cotizacion: true }, orderBy: { id: 'asc' } },
      },
    })
    if (!venta) throw new ErrorDeVenta('VENTA_INEXISTENTE', 'No encontramos esa venta.')
    if (venta.anuladaEn) throw new ErrorDeVenta('VENTA_ANULADA', 'Esa venta está anulada: no se factura.')

    // Idempotente: pedir dos veces la factura de la misma venta devuelve la
    // que ya hay, sin volver a llamar a ARCA. `EN_CONFLICTO` también se
    // devuelve: no es "viva" para el índice, pero no se sabe qué hay en ARCA y
    // facturar de nuevo podría duplicar el comprobante.
    const existente = await tx.comprobanteFiscal.findFirst({
      where: { ventaId: venta.id, tipo: 'FACTURA', estado: { in: NO_LIBERAN } },
      select: RESUMEN,
    })
    if (existente) return { tipo: 'EXISTENTE', resumen: resumen(existente) }

    const receptor = validarReceptor(e.receptor)

    // Montos como texto con `toFixed`, nunca `toString`: decimal.js puede
    // escribir `1e-7`, y `armar` sólo lee dígitos.
    const entrada = armarEntradaFiscal({
      condicionEmisor: config.condicion,
      // La alícuota sí con `toString` (`21`, `10.5`): es como la guarda
      // `configuracion.ts` y como la espera la lista de ARCA.
      alicuotaPorDefecto: config.alicuotaPorDefecto ? config.alicuotaPorDefecto.toString() : null,
      puntoDeVenta: config.puntoDeVenta,
      fecha: fechaDeHoyEnBuenosAires(e.ahora),
      receptor,
      items: venta.items.map((i) => ({
        tipo: i.articulo.tipo,
        moneda: i.moneda,
        cantidad: i.cantidad.toFixed(3),
        precioUnitario: i.precioUnitario.toFixed(2),
        alicuota: i.articulo.alicuotaIva ? i.articulo.alicuotaIva.toString() : null,
      })),
      pagos: venta.pagos.map((p) => ({
        moneda: p.moneda,
        cubre: p.cubre,
        monto: p.monto.toFixed(2),
        cotizacion: p.cotizacion.toFixed(4),
      })),
    })

    // Sin red. Un `ErrorDeInputFiscal` sale tal cual: no se creó nada.
    const previa = e.arca.previsualizar({ entrada, cuitRepresentado: config.cuit })
    if (previa.totalCentavos !== entrada.totalCentavos) {
      log.error('[facturacion] la previa no suma lo armado desde la venta', {
        tenant_id: e.tenantId,
        venta_id: venta.id,
      })
      throw new ErrorFiscal(
        'IMPORTE_NO_CIERRA',
        'El importe a facturar no coincide con lo cobrado. No emitimos nada; escribinos para revisarlo.',
      )
    }

    const creada = await tx.comprobanteFiscal.create({
      data: {
        tenantId: e.tenantId,
        ventaId: venta.id,
        tipo: 'FACTURA',
        estado: 'PENDIENTE',
        cuitEmisor: config.cuit,
        puntoDeVenta: config.puntoDeVenta,
        clase: previa.clase,
        tipoComprobante: previa.tipoComprobante,
        fecha: aFecha(entrada.fecha),
        importe: new Prisma.Decimal(entrada.totalCentavos).div(100),
        receptorCondicion: receptor.condicion,
        receptorCuit: receptor.cuit ?? null,
        receptorDni: receptor.dni ?? null,
        entrada: entrada as unknown as Prisma.InputJsonValue,
        pedidoPorId: e.usuarioId,
      },
      select: { id: true },
    })

    // Lo que se tipeó para identificarlo queda en el cliente: la próxima vez
    // la pantalla lo propone. Sólo lo que vino; un DNI guardado no se borra
    // porque esta vez se facturó con CUIT.
    if (venta.clienteId && (receptor.cuit || receptor.dni)) {
      await tx.cliente.update({
        where: { id: venta.clienteId },
        data: {
          condicionIva: receptor.condicion,
          ...(receptor.cuit ? { cuit: receptor.cuit } : {}),
          ...(receptor.dni ? { dni: receptor.dni } : {}),
        },
      })
    }

    return { tipo: 'NUEVA', id: creada.id, entrada, cuitEmisor: config.cuit }
  })
}

/** La factura que ganó la carrera, leída en una transacción NUEVA: la que
 *  chocó contra el índice quedó abortada. */
async function laQueGano(tenantId: string, ventaId: string): Promise<ResumenComprobante> {
  const f = await facturaDeLaVenta(tenantId, ventaId)
  if (!f) throw new Error('El índice de facturas vivas rechazó el alta, pero no hay factura de esa venta')
  return f
}

/**
 * Factura una venta cobrada. Antes de que exista la fila lanza (`ErrorFiscal`,
 * `ErrorDeVenta`, `ErrorDeInputFiscal`): no se hizo nada. Después, siempre
 * devuelve el estado guardado.
 *
 * `ahora` es sólo para los tests: fija el día de Buenos Aires de la factura.
 */
export async function facturarVenta(e: {
  tenantId: string
  ventaId: string
  usuarioId: string
  receptor: ReceptorPedido
  arca: PuertoArca
  ahora?: Date
}): Promise<ResumenComprobante> {
  let preparada: Preparada
  try {
    preparada = await preparar(e)
  } catch (err) {
    // Dos pedidos a la vez: los dos vieron "no hay factura" y el índice parcial
    // dejó entrar a uno solo. El otro devuelve esa y NO emite: emitir es del
    // que creó la fila.
    if (esP2002(err)) return laQueGano(e.tenantId, e.ventaId)
    throw err
  }
  if (preparada.tipo === 'EXISTENTE') return preparada.resumen

  const { id, entrada, cuitEmisor } = preparada
  const ids = { tenant_id: e.tenantId, venta_id: e.ventaId, comprobante_id: id }
  try {
    const r = await e.arca.emitir({ clave: id, entrada, cuitRepresentado: cuitEmisor })
    return await guardarResultado(e.tenantId, id, r)
  } catch (err) {
    if (err instanceof ErrorDeArca && err.falla === 'NO_AUTORIZADO') {
      // El local revocó la delegación (spec, decisión 5): la factura queda
      // abierta para reintentar cuando la rehaga, y la configuración vuelve a
      // "sin verificar" —el mismo UPDATE de `verificar.ts`— para que el
      // próximo cobro ya no ofrezca facturar.
      log.warn('[facturacion] ARCA no autorizó la emisión: la delegación se cae', ids)
      return enTransaccionDeTenant(e.tenantId, async (tx) => {
        await tx.comprobanteFiscal.updateMany({
          where: { id, estado: { in: ABIERTAS } },
          data: { detalleError: DELEGACION_REVOCADA },
        })
        // Por CUIT: si el dueño lo cambió mientras ARCA contestaba, lo que se
        // revocó no es lo que está guardado.
        await tx.configuracionFiscal.updateMany({
          where: { cuit: cuitEmisor },
          data: { estado: 'SIN_VERIFICAR', verificadaEn: null, ultimoError: DELEGACION_REVOCADA },
        })
        const f = await tx.comprobanteFiscal.findFirstOrThrow({ where: { id }, select: RESUMEN })
        return resumen(f)
      })
    }
    if (err instanceof ErrorDeInputFiscal) {
      // La librería lo rechazó antes de hablar con ARCA: nada se emitió. Con
      // la fecha de hoy `FECHA_FUERA_DE_VENTANA` no puede pasar, así que va
      // como cualquier otro. RECHAZADO libera la venta: volver a facturar
      // crea otra fila, con otra clave, que es lo que la librería necesita
      // para aceptar una entrada distinta.
      return rechazarPorInput(e.tenantId, id, err, ids)
    }
    // Cualquier otra cosa —ARCA caído, o un error nuestro— deja la fila
    // PENDIENTE: el reintento concilia antes de emitir, así que es seguro.
    if (err instanceof ErrorDeArca) {
      log.warn('[facturacion] ARCA no respondió al emitir', { ...ids, falla: err.falla })
    } else {
      log.error('[facturacion] falla inesperada al emitir', ids, err)
    }
    return marcarPendiente(e.tenantId, id)
  }
}

async function marcarPendiente(tenantId: string, id: string): Promise<ResumenComprobante> {
  return enTransaccionDeTenant(tenantId, async (tx) => {
    await tx.comprobanteFiscal.updateMany({
      where: { id, estado: 'PENDIENTE' },
      data: { detalleError: NO_RESPONDIO },
    })
    return resumen(await tx.comprobanteFiscal.findFirstOrThrow({ where: { id }, select: RESUMEN }))
  })
}

async function rechazarPorInput(
  tenantId: string,
  id: string,
  err: ErrorDeInputFiscal,
  ids: Record<string, string>,
): Promise<ResumenComprobante> {
  // El texto de `FALTA_IDENTIFICAR` es para la persona (`arca.ts`). El de
  // `OTRO` es técnico y puede llevar datos del receptor: no va a la pantalla
  // ni al log, sólo su código.
  const detalle = err.codigo === 'FALTA_IDENTIFICAR' ? err.message : INPUT_INVALIDO
  if (err.codigo !== 'FALTA_IDENTIFICAR') {
    log.error('[facturacion] la librería rechazó la entrada al emitir', { ...ids, codigo: err.codigo })
  }
  return escribir(tenantId, id, { estado: 'RECHAZADO', detalleError: detalle })
}

/** Un UPDATE sólo sobre una fila todavía abierta, y la fila como quedó. */
async function escribir(
  tenantId: string,
  id: string,
  data: Prisma.ComprobanteFiscalUpdateManyMutationInput,
): Promise<ResumenComprobante> {
  return enTransaccionDeTenant(tenantId, async (tx) => {
    const { count } = await tx.comprobanteFiscal.updateMany({
      where: { id, estado: { in: ABIERTAS } },
      data,
    })
    if (count === 0) {
      // Otro pedido la resolvió primero. Lo suyo vale; esto llegó tarde.
      log.warn('[facturacion] resultado sin aplicar: el comprobante ya no estaba abierto', {
        tenant_id: tenantId,
        comprobante_id: id,
      })
    }
    return resumen(await tx.comprobanteFiscal.findFirstOrThrow({ where: { id }, select: RESUMEN }))
  })
}

/** Lo que dijo ARCA, en un UPDATE. */
async function guardarResultado(
  tenantId: string,
  id: string,
  r: ResultadoDeEmision,
): Promise<ResumenComprobante> {
  switch (r.tipo) {
    case 'AUTORIZADO':
      return escribir(tenantId, id, {
        estado: 'AUTORIZADO',
        numero: r.numero,
        cae: r.cae,
        caeVencimiento: aFecha(r.caeVencimiento),
        qrUrl: r.qr,
        detalleError: null,
      })
    case 'RECHAZADO':
      return escribir(tenantId, id, {
        estado: 'RECHAZADO',
        numero: r.numero,
        detalleError: r.motivos.join(' · ') || null,
      })
    case 'INDETERMINADO':
      // `recover` confirmó que la secuencia siguió de largo: esta clave ya no
      // puede escribir, así que no hay nada que reintentar con ella.
      if (r.consulta === 'SUPERADO') {
        return escribir(tenantId, id, { estado: 'CERRADO_SIN_EMITIR', detalleError: null })
      }
      return escribir(tenantId, id, {
        estado: 'INDETERMINADO',
        numero: r.numero,
        detalleError:
          r.consulta === 'INCOMPLETO' || r.consulta === 'BLOQUEADO' ? DETALLE_INDETERMINADO[r.consulta] : null,
      })
    case 'CONFLICTO':
      log.error('[facturacion] comprobante en conflicto', { comprobante_id: id, tenant_id: tenantId })
      return escribir(tenantId, id, { estado: 'EN_CONFLICTO', numero: r.numero, detalleError: null })
  }
}

/**
 * Resuelve una factura `PENDIENTE` o `INDETERMINADO` con su MISMA clave:
 * primero pregunta (`conciliar`, que nunca emite) y sólo emite si ARCA no
 * tiene nada. Con cualquier otro estado la devuelve sin tocarla.
 *
 * Usa la entrada y el CUIT GUARDADOS en la fila, no la configuración actual:
 * reintentar es terminar la operación que se empezó, no empezar otra.
 */
export async function reintentarComprobante(e: {
  tenantId: string
  comprobanteId: string
  arca: PuertoArca
}): Promise<ResumenComprobante> {
  const fila = await enTransaccionDeTenant(e.tenantId, (tx) =>
    tx.comprobanteFiscal.findFirst({
      where: { id: e.comprobanteId },
      select: { ...RESUMEN, ventaId: true, cuitEmisor: true, entrada: true },
    }),
  )
  if (!fila) throw new ErrorFiscal('COMPROBANTE_INEXISTENTE', 'No encontramos esa factura.')
  if (!ABIERTAS.includes(fila.estado)) return resumen(fila)

  const { id, cuitEmisor } = fila
  const entrada = fila.entrada as unknown as EntradaFiscal
  const ids = { tenant_id: e.tenantId, venta_id: fila.ventaId, comprobante_id: id }

  // 1. Preguntar.
  let consultado: ResultadoDeEmision | null
  try {
    consultado = await e.arca.conciliar({ clave: id, cuitRepresentado: cuitEmisor })
  } catch (err) {
    if (err instanceof ErrorDeInputFiscal && err.codigo === 'SIN_RESERVA') {
      // Nunca se llegó a reservar número: nada pudo emitirse.
      consultado = null
    } else {
      registrarFallaAlReintentar(err, ids, 'conciliar')
      return resumen(fila)
    }
  }

  // 2. Si ARCA contestó algo que no sea "no lo tengo", eso es lo que hay.
  if (consultado && !(consultado.tipo === 'INDETERMINADO' && consultado.consulta === 'VACIO')) {
    return guardarResultado(e.tenantId, id, consultado)
  }

  // 3. ARCA no lo tiene (o nunca hubo reserva): emitir con la misma clave.
  try {
    const r = await e.arca.emitir({ clave: id, entrada, cuitRepresentado: cuitEmisor })
    return await guardarResultado(e.tenantId, id, r)
  } catch (err) {
    if (err instanceof ErrorDeInputFiscal && err.codigo === 'FECHA_FUERA_DE_VENTANA') {
      // Sólo se llega acá con ARCA diciendo que no hay comprobante (pasos 1 y
      // 2), y la fecha de la entrada ya no se puede usar: queda cerrada, y
      // volver a facturar la emite con la fecha de hoy y clave nueva.
      return escribir(e.tenantId, id, { estado: 'CERRADO_SIN_EMITIR', detalleError: null })
    }
    // Cualquier otro rechazo de input NO cierra la fila. Con VACIO la librería
    // ya tiene una reserva de esta clave, y si la entrada no coincide con la
    // reservada (`ARCA_INPUT_IDEMPOTENCY_MISMATCH`, que `arca.ts` traduce a
    // OTRO) esa reserva sigue abierta: pasar la fila a RECHAZADO dejaría la
    // secuencia del punto de venta bloqueada —cada factura siguiente vuelve
    // INDETERMINADO/BLOQUEADO— sin nada en la pantalla que pueda resolverla.
    // Con SIN_RESERVA no habría reserva, pero el reintento sigue una sola
    // regla: no saber si quedó algo abierto en la librería es motivo para no
    // cerrar. El `log.error` con el código marca que hay un bug que mirar.
    registrarFallaAlReintentar(err, ids, 'emitir')
    return leerResumen(e.tenantId, id)
  }
}

/** Queda como estaba: el próximo reintento vuelve a preguntar primero. */
function registrarFallaAlReintentar(err: unknown, ids: Record<string, string>, paso: string): void {
  if (err instanceof ErrorDeArca) {
    log.warn('[facturacion] ARCA no respondió al reintentar', { ...ids, paso, falla: err.falla })
  } else if (err instanceof ErrorDeInputFiscal) {
    log.error('[facturacion] la librería rechazó el reintento', { ...ids, paso, codigo: err.codigo })
  } else {
    log.error('[facturacion] falla inesperada al reintentar', { ...ids, paso }, err)
  }
}

/** La factura de la venta: la viva (o en conflicto) si hay, si no la última. */
export async function facturaDeLaVenta(tenantId: string, ventaId: string): Promise<ResumenComprobante | null> {
  return enTransaccionDeTenant(tenantId, async (tx) => {
    const viva = await tx.comprobanteFiscal.findFirst({
      where: { ventaId, tipo: 'FACTURA', estado: { in: NO_LIBERAN } },
      orderBy: [{ creadoEn: 'desc' }, { id: 'desc' }],
      select: RESUMEN,
    })
    const f =
      viva ??
      (await tx.comprobanteFiscal.findFirst({
        where: { ventaId, tipo: 'FACTURA' },
        orderBy: [{ creadoEn: 'desc' }, { id: 'desc' }],
        select: RESUMEN,
      }))
    return f ? resumen(f) : null
  })
}

/**
 * Si la venta tiene una factura que impide tocarla (corregir pagos, anular):
 * cualquiera que no sea `RECHAZADO` ni `CERRADO_SIN_EMITIR`, incluida
 * `EN_CONFLICTO` —no se sabe qué hay en ARCA—. Recibe la transacción del
 * llamador para que la pregunta y la escritura vean lo mismo (Task 5).
 */
export async function hayFacturaQueBloquea(tx: ClienteTx, ventaId: string): Promise<boolean> {
  const n = await tx.comprobanteFiscal.count({
    where: { ventaId, tipo: 'FACTURA', estado: { notIn: ['RECHAZADO', 'CERRADO_SIN_EMITIR'] } },
  })
  return n > 0
}
