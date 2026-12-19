import { describe, expect, it } from 'vitest'
import { armarPedido, type VentaParaFacturar } from './pedido'
import { ErrorFiscal } from './errores'

const CF = { condicion: 'CONSUMIDOR_FINAL', documento: null } as const
const MONO = { condicion: 'MONOTRIBUTO' as const, puntoDeVenta: 1, alicuotaPorDefecto: null }
const RI = { condicion: 'RESPONSABLE_INSCRIPTO' as const, puntoDeVenta: 1, alicuotaPorDefecto: '21' }

type Item = VentaParaFacturar['items'][number]
const item = (p: Partial<Item> = {}): Item => ({
  descripcion: 'Cosa',
  cantidad: '1',
  precioUnitario: '100',
  moneda: 'ARS',
  tipoArticulo: 'PRODUCTO',
  alicuota: null,
  ...p,
})
const pagoArs = (monto: string, cubre: 'ARS' | 'USD' = 'ARS', cotizacion = '1') => ({
  moneda: 'ARS' as const,
  cubre,
  monto,
  cotizacion,
})
type Config = Parameters<typeof armarPedido>[0]['config']
const armar = (venta: VentaParaFacturar, config: Config = MONO) =>
  armarPedido({ venta, config, receptor: CF, fecha: '2026-12-19' })

describe('armarPedido', () => {
  it('el recargo se reparte con la regla', () => {
    const p = armar({
      items: [item({ precioUnitario: '1000' }), item({ precioUnitario: '3000' })],
      pagos: [pagoArs('4400')],
    })
    expect(p.items.map((i) => i.centavos)).toEqual([110000, 330000])
    expect(p.totalCentavos).toBe(440000)
    expect(p.items.map((i) => i.alicuota)).toEqual([null, null])
  })

  it('los centavos sobrantes van al ítem más pesado, el primero ante empate', () => {
    const p = armar({
      items: [item(), item(), item()],
      pagos: [pagoArs('100')],
    })
    expect(p.items.map((i) => i.centavos)).toEqual([3334, 3333, 3333])
  })

  it('el sobrante va al más pesado aunque no sea el primero', () => {
    const p = armar({
      items: [item({ precioUnitario: '1' }), item({ precioUnitario: '2' })],
      pagos: [pagoArs('1')],
    })
    // 100 × 1/3 = 33,33 → 33; 100 × 2/3 = 66,66 → 66; sobra 1 al pesado.
    expect(p.items.map((i) => i.centavos)).toEqual([33, 67])
  })

  it('ítem en dólares cobrado en pesos', () => {
    const p = armar({
      items: [
        item({ moneda: 'USD', precioUnitario: '100' }),
        item({ moneda: 'ARS', precioUnitario: '50000' }),
      ],
      pagos: [pagoArs('50000'), pagoArs('148500', 'USD', '1485')],
    })
    expect(p.items.map((i) => i.centavos)).toEqual([14850000, 5000000])
    expect(p.totalCentavos).toBe(19850000)
  })

  it('pago en dólares que cubre dólares', () => {
    const p = armar({
      items: [item({ moneda: 'USD', precioUnitario: '100' })],
      pagos: [{ moneda: 'USD', cubre: 'USD', monto: '100', cotizacion: '1450' }],
    })
    expect(p.items.map((i) => i.centavos)).toEqual([14500000])
  })

  it('alícuotas de un responsable inscripto', () => {
    const p = armar(
      {
        items: [item({ alicuota: '10.5' }), item({ alicuota: null })],
        pagos: [pagoArs('200')],
      },
      RI,
    )
    expect(p.items.map((i) => i.alicuota)).toEqual(['10.5', '21'])
    expect(p.emisor).toBe('RESPONSABLE_INSCRIPTO')
  })

  it('concepto según los ítems', () => {
    const c = (...t: Item['tipoArticulo'][]) =>
      armar({ items: t.map((tipoArticulo) => item({ tipoArticulo })), pagos: [pagoArs('100')] }).concepto
    expect(c('PRODUCTO')).toBe('PRODUCTOS')
    expect(c('SERVICIO')).toBe('SERVICIOS')
    expect(c('PRODUCTO', 'SERVICIO')).toBe('PRODUCTOS_Y_SERVICIOS')
  })

  it('los ítems sin centavos no viajan, y el concepto sale de los que viajan', () => {
    const p = armar({
      items: [item({ precioUnitario: '0', tipoArticulo: 'SERVICIO' }), item()],
      pagos: [pagoArs('100')],
    })
    expect(p.items).toHaveLength(1)
    expect(p.concepto).toBe('PRODUCTOS')
  })

  it('copia emisor, punto de venta, fecha y receptor', () => {
    const p = armar({ items: [item()], pagos: [pagoArs('100')] })
    expect(p).toMatchObject({ emisor: 'MONOTRIBUTO', puntoDeVenta: 1, fecha: '2026-12-19', receptor: CF })
  })

  it('nada cobrado → IMPORTE_INVALIDO', () => {
    const f = () => armar({ items: [item()], pagos: [] })
    expect(f).toThrow(ErrorFiscal)
    expect(f).toThrow('Esta venta no tiene nada cobrado para facturar.')
    try {
      f()
    } catch (e) {
      expect((e as ErrorFiscal).codigo).toBe('IMPORTE_INVALIDO')
    }
  })

  it('la suma de los ítems es siempre el total', () => {
    const ventas: VentaParaFacturar[] = [
      { items: [item({ precioUnitario: '33.33' }), item({ precioUnitario: '33.33' }), item({ precioUnitario: '33.33' })], pagos: [pagoArs('99.99')] },
      { items: [item({ precioUnitario: '33.33' }), item({ precioUnitario: '33.33' }), item({ precioUnitario: '33.33' })], pagos: [pagoArs('110')] },
      { items: [item({ cantidad: '2.5', precioUnitario: '19.99' }), item({ precioUnitario: '7.77' })], pagos: [pagoArs('50.01'), pagoArs('3.33')] },
      { items: [item({ moneda: 'USD', precioUnitario: '12.34' }), item({ precioUnitario: '999.99' }), item({ precioUnitario: '0.01' })], pagos: [pagoArs('1000'), pagoArs('18000.55', 'USD', '1457.5')] },
      { items: [item({ cantidad: '3', precioUnitario: '0.37' }), item({ cantidad: '7', precioUnitario: '0.11' })], pagos: [pagoArs('1.89')] },
    ]
    for (const v of ventas) {
      const p = armar(v)
      expect(p.items.reduce((a, i) => a + i.centavos, 0)).toBe(p.totalCentavos)
      expect(p.items.every((i) => i.centavos > 0)).toBe(true)
    }
  })
})
