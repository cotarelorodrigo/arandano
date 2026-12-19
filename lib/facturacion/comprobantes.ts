import { Prisma } from '@/generated/prisma/client'
import type { Comprobante, CondicionFiscal, EstadoComprobante } from '@/generated/prisma/client'
import { hoyEnArgentina } from '@/lib/formato/fechas'
import { log } from '@/lib/observabilidad/log'
import type { FuncionesDelLocal } from '@/lib/planes/funciones'
import { enTransaccionDeTenant } from '@/lib/tenant/transaccion'
import { configuracionFiscal, puedeFacturar } from './configuracion'
import { ErrorFiscal } from './errores'
import { armarPedido } from './pedido'
import {
  ErrorDeArca,
  ErrorDeDatosFiscales,
  type PedidoDeFactura,
  type PuertoArca,
  type Receptor,
  type ResultadoDeEmision,
} from './puerto'
import { FALTA_DELEGAR } from './verificar'

/**
 * El motor de comprobantes: factura una venta cobrada y reintenta lo que ARCA
 * no resolvió, **sin emitir nunca dos facturas por el mismo cobro**.
 *
 * Tres defensas contra la segunda factura, cada una para un caso distinto:
 *
 * 1. El `FOR UPDATE` sobre la venta serializa dos "Facturar" de la misma venta
 *    (doble click, dos cajeros): el segundo espera, ve la factura viva que dejó
 *    el primero y la devuelve. El índice `comprobantes_una_factura_viva` es la
 *    red debajo: si algo entra sin el lock, el segundo INSERT choca (23505).
 * 2. La clave de idempotencia de la librería es `Comprobante.id`, y el pedido
 *    se congela en la fila al crearla: un reintento manda EXACTAMENTE el mismo
 *    input con la misma clave, así que ARCA no puede terminar con dos.
 * 3. La toma de la fila (`tomar`) antes de cada llamada: dos reintentos que
 *    leyeron la misma versión de la fila no llaman los dos a ARCA.
 *
 * La llamada a ARCA va SIEMPRE fuera de toda transacción: puede tardar 20
 * segundos y una transacción abierta retiene una de las 5 conexiones del pool.
 */

export type ComprobanteDeVenta = {
  id: string
  tipo: 'FACTURA' | 'NOTA_DE_CREDITO'
  estado: EstadoComprobante
  clase: 'A' | 'B' | 'C' | null
  puntoDeVenta: number
  numero: number | null
  cae: string | null
  // YYYY-MM-DD
  caeVence: string | null
  // YYYY-MM-DD, la fecha fiscal.
  fecha: string
  // Con dos decimales: '1500.00'.
  importe: string
  receptor: Receptor
  error: string | null
  creadoEn: Date
  // La última vez que se tocó la fila: `tomar` la mueve al empezar cada
  // llamada a ARCA, así que dice desde cuándo puede estar en vuelo.
  actualizadoEn: Date
}

type Funciones = Pick<FuncionesDelLocal, 'tiene'>

// Los textos que lee quien cobra. Cada uno dice qué hacer, no qué pasó por
// dentro: la persona está en el mostrador con el cliente adelante.
const TEXTO = {
  SIN_VERIFICAR: 'La facturación del local todavía no está verificada. Revisala en Facturación.',
  FALTA_IDENTIFICAR: 'Para este importe ARCA pide identificar al comprador: cargá su DNI o CUIT.',
  RECHAZADO: (mensajes: string) =>
    `ARCA rechazó la factura: ${mensajes}. Si habla del punto de venta, corregilo en Facturación y volvé a facturar.`,
  INDETERMINADO: 'No sabemos si ARCA la emitió. Tocá Reintentar: primero le preguntamos a ARCA, nunca se emite dos veces.',
  EN_CONFLICTO: 'ARCA tiene otro comprobante en ese número. Lo revisa soporte; no vuelvas a facturar esta venta.',
  NO_RESPONDE: 'ARCA no respondió. La venta está cobrada; tocá Reintentar en unos minutos.',
  NO_AUTORIZADO: 'ARCA ya no nos deja facturar por tu CUIT. Revisá la delegación en Facturación.',
  FUERA_DE_FECHA:
    'Pasó demasiado tiempo para emitirla con su fecha original. Volvé a facturar la venta: sale con la fecha de hoy.',
  NO_SE_PUDO_ARMAR: 'No pudimos armar la factura. Escribinos.',
  INCOMPLETO:
    'ARCA tiene un comprobante en ese número pero no confirma que sea éste. Lo revisa soporte; no vuelvas a facturar.',
} as const

// Los estados que ocupan el lugar de "la" factura de una venta: los mismos del
// índice parcial `comprobantes_una_factura_viva`. Exportada para el listado de
// /ventas (lib/ventas/factura.ts), que tiene que leer la misma factura viva, y
// para anular y corregir pagos (lib/ventas/facturada.ts), que no tocan una
// venta con factura viva.
export const VIVAS: EstadoComprobante[] = ['PENDIENTE', 'INDETERMINADO', 'AUTORIZADO', 'EN_CONFLICTO']

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** '00003-00000012', como se imprime en el comprobante; null hasta que ARCA asigna número. */
export function numeroVisible(c: Pick<ComprobanteDeVenta, 'puntoDeVenta' | 'numero'>): string | null {
  if (c.numero === null) return null
  return `${String(c.puntoDeVenta).padStart(5, '0')}-${String(c.numero).padStart(8, '0')}`
}

/** Una columna `@db.Date` llega como medianoche UTC: su ISO es el día. */
const dia = (d: Date) => d.toISOString().slice(0, 10)

/**
 * Las columnas que se muestran: todo menos `pedido` (el JSON congelado para el
 * reintento) y `motivos`, que sólo lee el motor. El detalle de una venta lee
 * sus comprobantes en cada render, y no tiene por qué cargar ese JSON.
 */
const COLUMNAS = {
  id: true,
  tipo: true,
  estado: true,
  clase: true,
  puntoDeVenta: true,
  numero: true,
  cae: true,
  caeVence: true,
  fecha: true,
  importe: true,
  receptorCondicion: true,
  receptorDocTipo: true,
  receptorDocNumero: true,
  error: true,
  creadoEn: true,
  actualizadoEn: true,
} satisfies Prisma.ComprobanteSelect

function deLaFila(f: Prisma.ComprobanteGetPayload<{ select: typeof COLUMNAS }>): ComprobanteDeVenta {
  return {
    id: f.id,
    tipo: f.tipo,
    estado: f.estado,
    clase: f.clase as ComprobanteDeVenta['clase'],
    puntoDeVenta: f.puntoDeVenta,
    numero: f.numero,
    cae: f.cae,
    caeVence: f.caeVence ? dia(f.caeVence) : null,
    fecha: dia(f.fecha),
    importe: f.importe.toFixed(2),
    receptor: {
      condicion: f.receptorCondicion,
      documento:
        f.receptorDocTipo && f.receptorDocNumero ? { tipo: f.receptorDocTipo, numero: f.receptorDocNumero } : null,
    },
    error: f.error,
    creadoEn: f.creadoEn,
    actualizadoEn: f.actualizadoEn,
  }
}

/**
 * Las dos primeras puertas de toda emisión: la facturación encendida y ARCA
 * en el plan. La tercera (`puedeFacturar`) la pregunta sólo quien emite una
 * factura NUEVA: conciliar un indeterminado no puede depender de que la
 * config siga verificada, porque detrás puede haber una factura autorizada.
 */
function puertas(arca: PuertoArca | null, funciones: Funciones): PuertoArca {
  if (!arca) {
    throw new ErrorFiscal('FACTURACION_APAGADA', 'La facturación electrónica todavía no está disponible en Arándano.')
  }
  // El mismo texto que /facturacion cuando no se sabe en qué plan está: el
  // motor recibe sólo `tiene`, y nombrar un plan es cosa de la pantalla.
  if (!funciones.tiene('arca')) {
    throw new ErrorFiscal('SIN_PLAN', 'Facturar con ARCA no está incluido en tu plan.')
  }
  return arca
}

function esFacturaVivaRepetida(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return true
  return /23505|comprobantes_una_factura_viva/.test(String((err as Error)?.message ?? ''))
}

async function facturaViva(tenantId: string, ventaId: string): Promise<Comprobante | null> {
  return enTransaccionDeTenant(tenantId, (tx) =>
    tx.comprobante.findFirst({ where: { ventaId, tipo: 'FACTURA', estado: { in: VIVAS } } }),
  )
}

async function leer(tenantId: string, id: string): Promise<Comprobante> {
  return enTransaccionDeTenant(tenantId, (tx) => tx.comprobante.findFirstOrThrow({ where: { id } }))
}

/**
 * Factura una venta cobrada. Idempotente: si la venta ya tiene una factura
 * viva, la devuelve sin llamar a ARCA.
 */
export async function facturarVenta(e: {
  tenantId: string
  usuarioId: string
  ventaId: string
  receptor: Receptor
  arca: PuertoArca | null
  funciones: Funciones
  fecha?: string
}): Promise<ComprobanteDeVenta> {
  const arca = puertas(e.arca, e.funciones)
  // El CUIT y el punto de venta salen de la configuración del tenant de la
  // sesión, nunca de un dato del navegador.
  const config = await configuracionFiscal(e.tenantId)
  if (!config || !puedeFacturar(config)) {
    throw new ErrorFiscal('SIN_VERIFICAR', TEXTO.SIN_VERIFICAR)
  }
  if (!UUID.test(e.ventaId)) throw ventaInexistente()

  let creada: { fila: Comprobante; nueva: boolean }
  try {
    creada = await enTransaccionDeTenant(e.tenantId, async (tx) => {
      // El mismo lock que toman anular la venta y corregir sus pagos: mientras
      // se arma la factura, lo cobrado no se mueve, y un segundo "Facturar"
      // de la misma venta espera acá en vez de crear otra fila.
      const ventas = await tx.$queryRaw<{ anulada_en: Date | null; cliente_id: string | null }[]>`
        SELECT anulada_en, cliente_id FROM ventas WHERE id = ${e.ventaId}::uuid FOR UPDATE`
      const venta = ventas[0]
      if (!venta) throw ventaInexistente()
      if (venta.anulada_en) throw new ErrorFiscal('VENTA_ANULADA', 'Esta venta está anulada: no se factura.')

      const viva = await tx.comprobante.findFirst({
        where: { ventaId: e.ventaId, tipo: 'FACTURA', estado: { in: VIVAS } },
      })
      if (viva) return { fila: viva, nueva: false }

      const [items, pagos] = await Promise.all([
        tx.ventaItem.findMany({
          where: { ventaId: e.ventaId },
          orderBy: { id: 'asc' },
          select: {
            descripcion: true,
            cantidad: true,
            precioUnitario: true,
            moneda: true,
            articulo: { select: { tipo: true, alicuotaIva: true } },
          },
        }),
        tx.pago.findMany({
          where: { ventaId: e.ventaId },
          orderBy: { id: 'asc' },
          select: { moneda: true, cubre: true, monto: true, cotizacion: true },
        }),
      ])
      const pedido = armarPedido({
        venta: {
          items: items.map((i) => ({
            descripcion: i.descripcion,
            cantidad: i.cantidad.toString(),
            precioUnitario: i.precioUnitario.toString(),
            moneda: i.moneda,
            tipoArticulo: i.articulo.tipo,
            alicuota: i.articulo.alicuotaIva ? i.articulo.alicuotaIva.toString() : null,
          })),
          pagos: pagos.map((p) => ({
            moneda: p.moneda,
            cubre: p.cubre,
            monto: p.monto.toString(),
            cotizacion: p.cotizacion.toString(),
          })),
        },
        config,
        receptor: e.receptor,
        fecha: e.fecha ?? hoyEnArgentina(),
      })

      // Sin I/O, así que puede ir adentro. Un dato que ARCA nunca aceptaría se
      // dice ahora y no deja una fila esperando un reintento que fallaría igual.
      try {
        arca.validar({ cuitRepresentado: config.cuit, pedido })
      } catch (err) {
        if (!(err instanceof ErrorDeDatosFiscales)) throw err
        if (err.falla === 'FALTA_IDENTIFICAR') throw new ErrorFiscal('DATOS_DE_FACTURA', TEXTO.FALTA_IDENTIFICAR)
        // El mensaje de la librería no es para el mostrador (y puede llevar el
        // documento del comprador): al log van ids y la falla, nada más.
        log.error('[facturacion] el pedido no pasó la validación', {
          tenant_id: e.tenantId,
          venta_id: e.ventaId,
          falla: err.falla,
        })
        throw new ErrorFiscal('DATOS_DE_FACTURA', TEXTO.NO_SE_PUDO_ARMAR)
      }

      const fila = await tx.comprobante.create({
        data: {
          tenantId: e.tenantId,
          ventaId: e.ventaId,
          tipo: 'FACTURA',
          estado: 'PENDIENTE',
          cuitEmisor: config.cuit,
          puntoDeVenta: pedido.puntoDeVenta,
          fecha: new Date(`${pedido.fecha}T00:00:00Z`),
          importe: new Prisma.Decimal(pedido.totalCentavos).div(100),
          receptorCondicion: pedido.receptor.condicion,
          receptorDocTipo: pedido.receptor.documento?.tipo ?? null,
          receptorDocNumero: pedido.receptor.documento?.numero ?? null,
          // Tal cual: el reintento lo lee de acá y lo manda sin tocarlo, que
          // es lo que mantiene estable el hash de idempotencia de la librería.
          pedido: pedido as unknown as Prisma.InputJsonValue,
          pedidoPorId: e.usuarioId,
        },
      })

      // El comprador identificado queda en su ficha: la próxima venta no
      // vuelve a pedirle el documento.
      if (e.receptor.documento && venta.cliente_id) {
        await tx.cliente.update({
          where: { id: venta.cliente_id },
          data: {
            documentoTipo: e.receptor.documento.tipo,
            documentoNumero: e.receptor.documento.numero,
            condicionIva: e.receptor.condicion,
          },
        })
      }
      return { fila, nueva: true }
    })
  } catch (err) {
    // Una carrera que el lock no vio (otro camino que crea la factura sin
    // pasar por acá): el índice frenó la segunda fila, y la que ganó es la
    // respuesta.
    if (!esFacturaVivaRepetida(err)) throw err
    const viva = await facturaViva(e.tenantId, e.ventaId)
    if (!viva) throw err
    return deLaFila(viva)
  }

  if (!creada.nueva) return deLaFila(creada.fila)
  return emitirYGuardar(e.tenantId, creada.fila, arca)
}

function ventaInexistente(): ErrorFiscal {
  return new ErrorFiscal('VENTA_INEXISTENTE', 'No encontramos esa venta.')
}

/**
 * Toma la fila para hablar con ARCA: un UPDATE condicionado a la versión que
 * se leyó (`actualizadoEn`). De dos reintentos que leyeron la misma versión,
 * sólo uno lo logra; el otro devuelve lo que haya en la base sin llamar a
 * ARCA. Es una toma optimista en vez de un lock porque la llamada dura hasta
 * 20 s y un lock retendría una conexión del pool todo ese tiempo.
 *
 * Lo que la toma no cubre —un reintento que lee DESPUÉS de que otro tomó la
 * fila y mientras éste sigue esperando a ARCA— lo cubre la librería: las dos
 * llamadas van con la misma clave y el mismo pedido, y su store de Postgres
 * coordina la secuencia (`withLock`), así que ARCA no termina con dos.
 */
async function tomar(tenantId: string, f: Comprobante): Promise<boolean> {
  const { count } = await enTransaccionDeTenant(tenantId, (tx) =>
    tx.comprobante.updateMany({
      where: { id: f.id, estado: f.estado, actualizadoEn: f.actualizadoEn },
      // Estrictamente mayor que la versión leída, aunque el reloj no avance.
      data: { actualizadoEn: new Date(Math.max(Date.now(), f.actualizadoEn.getTime() + 1)) },
    }),
  )
  return count === 1
}

/**
 * Escribe el desenlace sólo si la fila sigue en el estado que se leyó (o en
 * alguno de `desde`). Si otro la movió mientras tanto, gana lo que ya está en
 * la base — salvo para una autorización, que llama con `desde`: si ARCA dice
 * que autorizó, eso es la verdad aunque un camino concurrente haya dejado la
 * fila en INDETERMINADO, y perderla mostraría "Sin confirmar" sobre una
 * factura que existe.
 *
 * Un desenlace descartado va al log (sólo ids): es una carrera que se resolvió
 * por la base, y si se repite hay que saberlo.
 */
async function guardar(
  tenantId: string,
  f: Comprobante,
  data: Prisma.ComprobanteUpdateManyMutationInput,
  desde: EstadoComprobante[] = [f.estado],
): Promise<ComprobanteDeVenta> {
  return enTransaccionDeTenant(tenantId, async (tx) => {
    const { count } = await tx.comprobante.updateMany({ where: { id: f.id, estado: { in: desde } }, data })
    if (count === 0) {
      log.warn('[facturacion] otro camino movió el comprobante: el desenlace no se aplicó', {
        tenant_id: tenantId,
        comprobante_id: f.id,
        venta_id: f.ventaId,
        desenlace: typeof data.estado === 'string' ? data.estado : 'SOLO_ERROR',
      })
    }
    return deLaFila(await tx.comprobante.findFirstOrThrow({ where: { id: f.id }, select: COLUMNAS }))
  })
}

/** Lo que ARCA contestó, según la tabla del plan (Task 5). */
async function guardarResultado(tenantId: string, f: Comprobante, r: ResultadoDeEmision): Promise<ComprobanteDeVenta> {
  switch (r.tipo) {
    case 'AUTORIZADO':
      return guardar(tenantId, f, {
        estado: 'AUTORIZADO',
        tipoDeComprobante: r.tipoDeComprobante,
        clase: r.clase,
        numero: r.numero,
        cae: r.cae,
        caeVence: new Date(`${r.caeVence}T00:00:00Z`),
        qrUrl: r.qrUrl,
        error: null,
      }, ['PENDIENTE', 'INDETERMINADO'])
    case 'RECHAZADO':
      return guardar(tenantId, f, {
        estado: 'RECHAZADO',
        motivos: r.motivos,
        error: TEXTO.RECHAZADO(r.motivos.map((m) => m.mensaje).join('; ')),
      })
    case 'INDETERMINADO':
      return guardar(tenantId, f, { estado: 'INDETERMINADO', error: TEXTO.INDETERMINADO })
    case 'EN_CONFLICTO':
      // El número en conflicto va a `motivos` y no a `numero`: ese número es
      // de OTRO comprobante, y mostrarlo como el de éste sería mentir.
      log.error('[facturacion] ARCA tiene otro comprobante en el número reservado', {
        tenant_id: tenantId,
        comprobante_id: f.id,
        venta_id: f.ventaId,
        numero: r.numero,
      })
      return guardar(tenantId, f, {
        estado: 'EN_CONFLICTO',
        motivos: { numeroEnConflicto: r.numero },
        error: TEXTO.EN_CONFLICTO,
      })
  }
}

/**
 * Lo que deja un error lanzado por el puerto. Un `ErrorDeArca` NUNCA cambia
 * el estado: puede haber un comprobante autorizado detrás, así que la fila
 * sigue reintentable (y el reintento le pregunta primero a ARCA).
 */
async function guardarFalla(tenantId: string, f: Comprobante, err: unknown): Promise<ComprobanteDeVenta> {
  if (err instanceof ErrorDeArca) {
    if (err.falla === 'NO_AUTORIZADO') {
      // ARCA dejó de autorizarnos por ese CUIT: la config deja de estar
      // verificada, con el mismo texto que la verificación. Sólo si sigue
      // siendo el CUIT con el que se emitió: uno nuevo es otra historia.
      await enTransaccionDeTenant(tenantId, (tx) =>
        tx.configuracionFiscal.updateMany({
          // `tenantId` además de RLS: la fila es de este local, no de
          // cualquiera que tenga el mismo CUIT.
          where: { tenantId, cuit: f.cuitEmisor },
          data: { estado: 'SIN_VERIFICAR', verificadaEn: null, ultimoError: FALTA_DELEGAR },
        }),
      )
      return guardar(tenantId, f, { error: TEXTO.NO_AUTORIZADO })
    }
    return guardar(tenantId, f, { error: TEXTO.NO_RESPONDE })
  }
  if (err instanceof ErrorDeDatosFiscales) {
    if (err.falla === 'FUERA_DE_FECHA') {
      return guardar(tenantId, f, { estado: 'CERRADO_SIN_EMITIR', error: TEXTO.FUERA_DE_FECHA })
    }
    log.error('[facturacion] la librería rechazó un pedido ya validado', {
      tenant_id: tenantId,
      comprobante_id: f.id,
      falla: err.falla,
    })
    return guardar(tenantId, f, { estado: 'CERRADO_SIN_EMITIR', error: TEXTO.NO_SE_PUDO_ARMAR })
  }
  throw err
}

/** Pide la emisión con la clave y el pedido de la fila, y guarda lo que pase. */
async function emitirYGuardar(tenantId: string, f: Comprobante, arca: PuertoArca): Promise<ComprobanteDeVenta> {
  if (!(await tomar(tenantId, f))) return deLaFila(await leer(tenantId, f.id))
  return emitirTomada(tenantId, await leer(tenantId, f.id), arca)
}

async function emitirTomada(tenantId: string, f: Comprobante, arca: PuertoArca): Promise<ComprobanteDeVenta> {
  let r: ResultadoDeEmision
  try {
    r = await arca.emitir({
      cuitRepresentado: f.cuitEmisor,
      pedido: f.pedido as unknown as PedidoDeFactura,
      clave: f.id,
    })
  } catch (err) {
    return guardarFalla(tenantId, f, err)
  }
  return guardarResultado(tenantId, f, r)
}

/**
 * Reintenta un comprobante PENDIENTE o INDETERMINADO. Primero le pregunta a
 * ARCA qué pasó con esa clave (`recuperar`, que nunca emite) y sólo vuelve a
 * emitir cuando la respuesta dice que es seguro. Usa el CUIT y el pedido
 * GUARDADOS en la fila, nunca los de hoy.
 */
export async function reintentarComprobante(e: {
  tenantId: string
  comprobanteId: string
  arca: PuertoArca | null
  funciones: Funciones
}): Promise<ComprobanteDeVenta> {
  const arca = puertas(e.arca, e.funciones)
  if (!UUID.test(e.comprobanteId)) throw ventaInexistente()
  const f = await enTransaccionDeTenant(e.tenantId, (tx) =>
    tx.comprobante.findFirst({ where: { id: e.comprobanteId } }),
  )
  // Inexistente y de otro local son lo mismo: RLS no deja ver la fila.
  if (!f) throw ventaInexistente()
  if (f.estado !== 'PENDIENTE' && f.estado !== 'INDETERMINADO') {
    throw new ErrorFiscal('NO_REINTENTABLE', 'Este comprobante ya está resuelto: no hay nada que reintentar.')
  }
  if (!(await tomar(e.tenantId, f))) return deLaFila(await leer(e.tenantId, f.id))
  const tomada = await leer(e.tenantId, f.id)

  let r: ResultadoDeEmision | { tipo: 'SIN_RESERVA' }
  try {
    r = await arca.recuperar({ cuitRepresentado: tomada.cuitEmisor, clave: tomada.id })
  } catch (err) {
    return guardarFalla(e.tenantId, tomada, err)
  }

  if (r.tipo === 'SIN_RESERVA') return emitirTomada(e.tenantId, tomada, arca)
  if (r.tipo !== 'INDETERMINADO') return guardarResultado(e.tenantId, tomada, r)

  switch (r.consulta) {
    case 'NO_ENCONTRADO':
      // ARCA no tiene ese número: con la misma clave y el mismo pedido se
      // puede escribir sin riesgo de un segundo comprobante.
      return emitirTomada(e.tenantId, tomada, arca)
    case 'SUPERADO':
      // La secuencia pasó de largo esta clave: con ella ya no se emite nunca.
      // La venta se vuelve a facturar con otra fila, y otra fecha.
      return guardar(e.tenantId, tomada, { estado: 'CERRADO_SIN_EMITIR', error: TEXTO.FUERA_DE_FECHA })
    case 'INCOMPLETO':
      log.error('[facturacion] ARCA tiene el número reservado sin confirmar que sea este comprobante', {
        tenant_id: e.tenantId,
        comprobante_id: tomada.id,
        venta_id: tomada.ventaId,
      })
      return guardar(e.tenantId, tomada, { estado: 'INDETERMINADO', error: TEXTO.INCOMPLETO })
    case 'BLOQUEADO':
    case 'FALLO':
    case 'CORTADO':
      return guardar(e.tenantId, tomada, { estado: 'INDETERMINADO', error: TEXTO.INDETERMINADO })
  }
}

/** Los comprobantes de una venta, el más nuevo primero. */
export async function comprobantesDeVenta(tenantId: string, ventaId: string): Promise<ComprobanteDeVenta[]> {
  if (!UUID.test(ventaId)) return []
  const filas = await enTransaccionDeTenant(tenantId, (tx) =>
    // uuid v7 ordena por tiempo: desempata dos filas del mismo milisegundo.
    tx.comprobante.findMany({
      where: { ventaId },
      orderBy: [{ creadoEn: 'desc' }, { id: 'desc' }],
      select: COLUMNAS,
    }),
  )
  return filas.map(deLaFila)
}

/**
 * Lo que la pantalla de cobro necesita saber antes de ofrecer "Facturar":
 * si las tres puertas están abiertas, y la condición del local (que decide qué
 * datos del comprador pedir).
 */
export async function facturacionParaCobrar(
  tenantId: string,
  e: { arca: PuertoArca | null; funciones: Funciones },
): Promise<{ lista: boolean; condicion: CondicionFiscal | null }> {
  // Con alguna de las dos primeras puertas cerrada —el caso de todo local
  // mientras la facturación esté apagada— no hay nada que leer: el cobro y el
  // detalle de una venta llaman acá en cada render.
  if (!e.arca || !e.funciones.tiene('arca')) return { lista: false, condicion: null }
  const config = await configuracionFiscal(tenantId)
  return { lista: puedeFacturar(config), condicion: config?.condicion ?? null }
}
