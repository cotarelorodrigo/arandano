import { Prisma } from '@/generated/prisma/client'
import { dineroEnCentavos } from '@/lib/ventas/centavos'
import { pesosEntregados } from '@/lib/ventas/totales'
import type { ConfiguracionFiscalDelLocal } from './configuracion'
import { ErrorFiscal } from './errores'
import type { ItemFiscal, PedidoDeFactura, Receptor } from './puerto'

/** La venta tal como la ve la facturación: texto y enums, nada de Prisma. */
export type VentaParaFacturar = {
  items: {
    descripcion: string
    cantidad: string
    precioUnitario: string
    moneda: 'ARS' | 'USD'
    tipoArticulo: 'PRODUCTO' | 'SERVICIO'
    alicuota: string | null
  }[]
  pagos: { moneda: 'ARS' | 'USD'; cubre: 'ARS' | 'USD'; monto: string; cotizacion: string }[]
}

type Moneda = 'ARS' | 'USD'

/** cantidad × precio, exacto, como entero (escala 10^6: sobra para 3 y 4 decimales). */
function pesoDe(cantidad: string, precioUnitario: string): bigint {
  const exacto = new Prisma.Decimal(cantidad).mul(new Prisma.Decimal(precioUnitario))
  return BigInt(exacto.mul(1_000_000).floor().toFixed(0))
}

/**
 * Reparte `pila` centavos entre ítems en proporción a su peso, sin flotantes.
 * Piso de `pila × peso / Σpesos` para cada uno; lo que sobra (siempre menos de
 * un centavo por ítem) va entero al de mayor peso, y ante un empate al primero.
 */
function repartir(pila: number, pesos: bigint[]): number[] {
  const suma = pesos.reduce((a, b) => a + b, BigInt(0))
  const partes = pesos.map((w) => Number((BigInt(pila) * w) / suma))
  const sobrante = pila - partes.reduce((a, b) => a + b, 0)
  let mayor = 0
  pesos.forEach((w, i) => {
    if (w > pesos[mayor]) mayor = i
  })
  partes[mayor] += sobrante
  return partes
}

/**
 * Arma lo que se le pide a ARCA para una venta: de lo COBRADO, no de lo
 * listado. Si el local aplicó un recargo por plan de pago, el comprobante lo
 * lleva repartido en los ítems y su suma es exactamente lo que el cliente
 * pagó.
 *
 * **La regla de reparto es la decisión 6 del spec y la revisa el contador antes
 * de encender producción.** Si cambia, cambia acá y en su test, y nada más:
 *
 * 1. Cada pago vale, en pesos, `pesosEntregados` (nunca `montoEnPesos`, que
 *    multiplicaría dos veces un pago en pesos que cubre dólares). Los pagos se
 *    apilan según la moneda que `cubre`: `pilaArs` y `pilaUsd`.
 * 2. Cada pila se reparte entre los ítems de SU moneda en proporción a
 *    `cantidad × precioUnitario`, con piso; el sobrante va al ítem más pesado
 *    (el primero ante empate). Así un ítem en dólares cobrado en pesos lleva
 *    los pesos que de verdad entregaron por él.
 * 3. Los ítems que quedan en 0 centavos no viajan (ARCA no acepta líneas en
 *    cero), y el concepto se calcula con los que viajan.
 * 4. Sólo el responsable inscripto discrimina IVA: ítem o local; el resto, null.
 *
 * Pura: no toca la base. El resultado se guarda en `Comprobante.pedido` y los
 * reintentos lo leen de ahí en vez de recalcularlo.
 */
export function armarPedido(e: {
  venta: VentaParaFacturar
  config: Pick<ConfiguracionFiscalDelLocal, 'condicion' | 'puntoDeVenta' | 'alicuotaPorDefecto'>
  receptor: Receptor
  fecha: string
}): PedidoDeFactura {
  const pilas: Record<Moneda, number> = { ARS: 0, USD: 0 }
  for (const p of e.venta.pagos) {
    const pesos = pesosEntregados({
      moneda: p.moneda,
      monto: new Prisma.Decimal(p.monto),
      cotizacion: new Prisma.Decimal(p.cotizacion),
    })
    const centavos = dineroEnCentavos(pesos.toFixed(2))
    if (Number.isNaN(centavos)) {
      throw new ErrorFiscal('IMPORTE_INVALIDO', 'Un pago de esta venta tiene un importe que no se entiende.')
    }
    pilas[p.cubre] += centavos
  }

  const totalCentavos = pilas.ARS + pilas.USD
  if (totalCentavos <= 0) {
    throw new ErrorFiscal('IMPORTE_INVALIDO', 'Esta venta no tiene nada cobrado para facturar.')
  }

  const centavosPorItem: number[] = e.venta.items.map(() => 0)
  for (const moneda of ['ARS', 'USD'] as const) {
    if (pilas[moneda] === 0) continue
    const indices = e.venta.items.flatMap((it, i) => (it.moneda === moneda ? [i] : []))
    const pesos = indices.map((i) => pesoDe(e.venta.items[i].cantidad, e.venta.items[i].precioUnitario))
    // Plata cobrada contra ítems que no la pueden recibir: no hay a quién
    // cargársela, y emitir menos que lo cobrado sería facturar de menos.
    if (pesos.reduce((a, b) => a + b, BigInt(0)) === BigInt(0)) {
      throw new ErrorFiscal('IMPORTE_INVALIDO', 'Lo cobrado no se puede asignar a los ítems de la venta.')
    }
    repartir(pilas[moneda], pesos).forEach((c, k) => {
      centavosPorItem[indices[k]] = c
    })
  }

  const esRI = e.config.condicion === 'RESPONSABLE_INSCRIPTO'
  const viajan = e.venta.items.flatMap((it, i) => (centavosPorItem[i] > 0 ? [{ it, centavos: centavosPorItem[i] }] : []))
  const items: ItemFiscal[] = viajan.map(({ it, centavos }) => ({
    descripcion: it.descripcion,
    centavos,
    alicuota: esRI ? (it.alicuota ?? e.config.alicuotaPorDefecto) : null,
  }))

  const hayProductos = viajan.some((v) => v.it.tipoArticulo === 'PRODUCTO')
  const hayServicios = viajan.some((v) => v.it.tipoArticulo === 'SERVICIO')

  return {
    emisor: e.config.condicion,
    puntoDeVenta: e.config.puntoDeVenta,
    fecha: e.fecha,
    concepto: hayProductos && hayServicios ? 'PRODUCTOS_Y_SERVICIOS' : hayServicios ? 'SERVICIOS' : 'PRODUCTOS',
    receptor: e.receptor,
    items,
    totalCentavos,
  }
}
