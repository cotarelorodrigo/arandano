/**
 * El input fiscal de una venta: cómo se reparte lo cobrado entre los ítems.
 *
 * Es la regla que el contador revisa (decisión 6 del spec) y la ÚNICA función
 * a tocar si pide otra (por ejemplo, el recargo del plan de pago como ítem
 * aparte). Lo que se factura es lo efectivamente cobrado en pesos, no el precio
 * de lista: el reparto lleva el total del comprobante a coincidir al centavo
 * con lo que entró a la caja.
 *
 * **Todo en enteros, sin coma flotante.** Los montos llegan como texto decimal
 * y se operan con `bigint` escalado; un `Number(x) * y` acá declararía IVA de
 * más o de menos, y ARCA lo compara contra el neto.
 *
 * Este archivo lo puede importar un componente `'use client'`
 * (`test/limite-cliente-servidor.test.ts`), así que sólo importa `./puerto` y
 * `./errores`, que no importan nada. Por eso no usa `lib/ventas/totales.ts`
 * (arrastra Prisma): reimplementa su regla, y un test cruza las dos.
 */
import { ErrorFiscal } from './errores'
import type { CondicionEmisor, EntradaFiscal, ItemFiscal } from './puerto'

export type ItemParaFacturar = {
  tipo: 'PRODUCTO' | 'SERVICIO'
  moneda: 'ARS' | 'USD'
  /** Decimal como texto: este archivo no importa Prisma. */
  cantidad: string
  precioUnitario: string
  /** La del artículo. */
  alicuota: string | null
}

export type PagoParaFacturar = {
  moneda: 'ARS' | 'USD'
  cubre: 'ARS' | 'USD'
  monto: string
  cotizacion: string
}

// Sin literales `0n`: el target del tsconfig es anterior a ES2020.
const CERO = BigInt(0)
const UNO = BigInt(1)
const DOS = BigInt(2)
const DIEZ = BigInt(10)
function diezA(n: number): bigint {
  let r = UNO
  for (let i = 0; i < n; i++) r = r * DIEZ
  return r
}

/** Un decimal no negativo como `valor / 10^escala`. */
type Decimal = { valor: bigint; escala: number }

function leer(texto: string): Decimal {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(texto.trim())
  if (!m) throw new Error(`Importe inválido para facturar: "${texto}"`)
  const frac = m[2] ?? ''
  return { valor: BigInt(m[1] + frac), escala: frac.length }
}

function producto(a: Decimal, b: Decimal): Decimal {
  return { valor: a.valor * b.valor, escala: a.escala + b.escala }
}

/**
 * A centavos, ROUND_HALF_UP: el modo de `redondearDinero` (`totales.ts`), que
 * es el `toDecimalPlaces(2, ROUND_HALF_UP)` de Prisma. Con positivos, la mitad
 * exacta sube.
 */
function aCentavos(d: Decimal): bigint {
  if (d.escala <= 2) return d.valor * diezA(2 - d.escala)
  const divisor = diezA(d.escala - 2)
  const q = d.valor / divisor
  return d.valor % divisor * DOS >= divisor ? q + UNO : q
}

/**
 * Los pesos que entregó un pago, en centavos. Es `pesosEntregados`
 * (`lib/ventas/totales.ts`): un pago en pesos vale su monto; uno en dólares,
 * monto × cotización. NO `montoEnPesos`, que multiplica siempre y daría mil
 * quinientas veces de más con un pago en pesos que cubre dólares (lleva la
 * cotización de verdad y el monto ya en pesos).
 */
function pesosDelPago(p: PagoParaFacturar): bigint {
  const monto = leer(p.monto)
  return aCentavos(p.moneda === 'ARS' ? monto : producto(monto, leer(p.cotizacion)))
}

/** `cantidad × precioUnitario` en centavos, redondeado igual que `subtotalItem`. */
function listaDelItem(i: ItemParaFacturar): bigint {
  return aCentavos(producto(leer(i.cantidad), leer(i.precioUnitario)))
}

/**
 * Reparte `pozo` entre `listas` en proporción: `floor` por ítem, y los centavos
 * que sobran al de mayor lista (empate: el primero). Lista total 0: todo al
 * primero. Siempre suma exactamente `pozo`.
 */
function repartir(pozo: bigint, listas: bigint[]): bigint[] {
  if (listas.length === 0) return []
  const total = listas.reduce((a, b) => a + b, CERO)
  if (total === CERO) return listas.map((_, i) => (i === 0 ? pozo : CERO))
  const partes = listas.map((l) => (pozo * l) / total)
  const sobra = pozo - partes.reduce((a, b) => a + b, CERO)
  let mayor = 0
  listas.forEach((l, i) => {
    if (l > listas[mayor]) mayor = i
  })
  partes[mayor] += sobra
  return partes
}

export function armarEntradaFiscal(e: {
  condicionEmisor: CondicionEmisor
  alicuotaPorDefecto: string | null
  puntoDeVenta: number
  fecha: string
  /** El día de Buenos Aires en que se cobró la venta (spec, decisión 6). */
  fechaDeLaVenta: string
  receptor: EntradaFiscal['receptor']
  items: ItemParaFacturar[]
  pagos: PagoParaFacturar[]
}): EntradaFiscal {
  const pozo = { ARS: CERO, USD: CERO }
  for (const p of e.pagos) pozo[p.cubre] += pesosDelPago(p)

  const centavosDeCadaItem: bigint[] = e.items.map(() => CERO)
  for (const moneda of ['ARS', 'USD'] as const) {
    const indices = e.items.flatMap((i, n) => (i.moneda === moneda ? [n] : []))
    if (indices.length === 0 && pozo[moneda] > CERO) {
      // Cobraron pesos contra un total en una moneda que la venta no tiene:
      // un dato inconsistente, no algo que facturar a ojo.
      throw new Error(`Hay pesos cobrados que cubren ${moneda} y la venta no tiene ítems en ${moneda}`)
    }
    const partes = repartir(pozo[moneda], indices.map((n) => listaDelItem(e.items[n])))
    indices.forEach((n, k) => {
      centavosDeCadaItem[n] = partes[k]
    })
  }

  const esRI = e.condicionEmisor === 'RESPONSABLE_INSCRIPTO'
  const items: ItemFiscal[] = []
  const tipos = new Set<ItemParaFacturar['tipo']>()
  e.items.forEach((i, n) => {
    if (centavosDeCadaItem[n] === CERO) return
    tipos.add(i.tipo)
    items.push({
      centavos: Number(centavosDeCadaItem[n]),
      alicuota: esRI ? (i.alicuota ?? e.alicuotaPorDefecto) : null,
    })
  })

  if (items.length === 0) {
    throw new ErrorFiscal('SIN_IMPORTE', 'Esta venta no tiene importe cobrado en pesos para facturar.')
  }

  return {
    condicionEmisor: e.condicionEmisor,
    puntoDeVenta: e.puntoDeVenta,
    fecha: e.fecha,
    // Nunca después del comprobante: un reloj corrido no puede declarar un
    // servicio prestado después de facturado. YYYY-MM-DD se compara como texto.
    fechaDeLaVenta: e.fechaDeLaVenta < e.fecha ? e.fechaDeLaVenta : e.fecha,
    concepto:
      tipos.size === 2 ? 'PRODUCTOS_Y_SERVICIOS' : tipos.has('PRODUCTO') ? 'PRODUCTOS' : 'SERVICIOS',
    receptor: e.receptor,
    items,
    totalCentavos: items.reduce((a, i) => a + i.centavos, 0),
  }
}

/** El día de hoy en Buenos Aires (YYYY-MM-DD): a las 23:30 del 14 el servidor ya está en UTC del 15. */
export function fechaDeHoyEnBuenosAires(ahora: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ahora)
}
