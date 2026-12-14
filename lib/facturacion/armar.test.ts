import { describe, expect, it } from 'vitest'
import { Prisma } from '@/generated/prisma/client'
import { pesosEntregados } from '@/lib/ventas/totales'
import { armarEntradaFiscal, fechaDeHoyEnBuenosAires } from './armar'
import type { ItemParaFacturar, PagoParaFacturar } from './armar'
import { ErrorFiscal } from './errores'

const D = (v: string) => new Prisma.Decimal(v)

const item = (o: Partial<ItemParaFacturar> = {}): ItemParaFacturar => ({
  tipo: 'PRODUCTO',
  moneda: 'ARS',
  cantidad: '1',
  precioUnitario: '100',
  alicuota: null,
  ...o,
})
const pago = (o: Partial<PagoParaFacturar> = {}): PagoParaFacturar => ({
  moneda: 'ARS',
  cubre: 'ARS',
  monto: '100',
  cotizacion: '1',
  ...o,
})
const base = {
  condicionEmisor: 'RESPONSABLE_INSCRIPTO' as const,
  alicuotaPorDefecto: null,
  puntoDeVenta: 1,
  fecha: '2026-12-14',
  fechaDeLaVenta: '2026-12-14',
  receptor: { condicion: 'CONSUMIDOR_FINAL' as const },
}

describe('armarEntradaFiscal', () => {
  // Spec, decisión 6: el período de un servicio es el día de la venta. Nunca
  // posterior al comprobante: un reloj corrido no puede declarar un servicio
  // prestado después de facturado.
  it('lleva la fecha de la venta, sin pasarse de la del comprobante', () => {
    const items = [item({ tipo: 'SERVICIO', alicuota: '21' })]
    const pagos = [pago()]
    expect(armarEntradaFiscal({ ...base, fechaDeLaVenta: '2026-12-10', items, pagos }).fechaDeLaVenta).toBe(
      '2026-12-10',
    )
    expect(armarEntradaFiscal({ ...base, fechaDeLaVenta: '2026-12-15', items, pagos }).fechaDeLaVenta).toBe(
      '2026-12-14',
    )
  })

  it('el ejemplo del contador', () => {
    const r = armarEntradaFiscal({
      ...base,
      items: [
        item({ precioUnitario: '100000', alicuota: '21' }),
        item({ precioUnitario: '10000', alicuota: '10.5' }),
      ],
      pagos: [pago({ monto: '121000' })],
    })
    expect(r.items).toEqual([
      { centavos: 11_000_000, alicuota: '21' },
      { centavos: 1_100_000, alicuota: '10.5' },
    ])
    expect(r.totalCentavos).toBe(12_100_000)
  })

  it('los centavos sobrantes van al ítem más caro (empate: el primero)', () => {
    const r = armarEntradaFiscal({
      ...base,
      items: [item({ precioUnitario: '1' }), item({ precioUnitario: '1' }), item({ precioUnitario: '1' })],
      pagos: [pago({ monto: '3.01' })],
    })
    expect(r.items.map((i) => i.centavos)).toEqual([101, 100, 100])
    expect(r.totalCentavos).toBe(301)
  })

  it('el sobrante va al de mayor lista aunque no sea el primero', () => {
    const r = armarEntradaFiscal({
      ...base,
      items: [item({ precioUnitario: '1' }), item({ precioUnitario: '2' })],
      pagos: [pago({ monto: '1.00' })],
    })
    // 100 * 1/3 = 33.33 -> 33 ; 100 * 2/3 = 66.66 -> 66 ; el centavo sobrante va al segundo
    expect(r.items.map((i) => i.centavos)).toEqual([33, 67])
  })

  it('pago en pesos que cubre dólares factura los pesos entregados', () => {
    const r = armarEntradaFiscal({
      ...base,
      items: [item({ moneda: 'USD', precioUnitario: '100' })],
      pagos: [pago({ moneda: 'ARS', cubre: 'USD', monto: '148500', cotizacion: '1485' })],
    })
    expect(r.totalCentavos).toBe(14_850_000)
  })

  it('pago en dólares que cubre pesos se convierte a su cotización', () => {
    const r = armarEntradaFiscal({
      ...base,
      items: [item({ precioUnitario: '1485' })],
      pagos: [pago({ moneda: 'USD', cubre: 'ARS', monto: '1', cotizacion: '1485' })],
    })
    expect(r.totalCentavos).toBe(148_500)
  })

  it('cada pozo se reparte en su moneda', () => {
    const r = armarEntradaFiscal({
      ...base,
      items: [item({ precioUnitario: '500' }), item({ moneda: 'USD', precioUnitario: '10' })],
      pagos: [
        pago({ monto: '500' }),
        pago({ moneda: 'ARS', cubre: 'USD', monto: '14850', cotizacion: '1485' }),
      ],
    })
    expect(r.items.map((i) => i.centavos)).toEqual([50_000, 1_485_000])
  })

  it('un ítem de precio 0 recibe 0 y se omite', () => {
    const r = armarEntradaFiscal({
      ...base,
      items: [item({ precioUnitario: '0' }), item({ precioUnitario: '100' })],
      pagos: [pago({ monto: '100' })],
    })
    expect(r.items).toEqual([{ centavos: 10_000, alicuota: null }])
  })

  it('si toda la lista del grupo es 0, el pozo va al primer ítem', () => {
    const r = armarEntradaFiscal({
      ...base,
      items: [item({ precioUnitario: '0' }), item({ precioUnitario: '0' })],
      pagos: [pago({ monto: '50' })],
    })
    expect(r.items).toEqual([{ centavos: 5_000, alicuota: null }])
  })

  it('venta sin importe: SIN_IMPORTE', () => {
    expect.assertions(2)
    try {
      armarEntradaFiscal({ ...base, items: [item()], pagos: [pago({ monto: '0' })] })
    } catch (e) {
      expect(e).toBeInstanceOf(ErrorFiscal)
      expect((e as ErrorFiscal).codigo).toBe('SIN_IMPORTE')
    }
  })

  it('monotributo no lleva alícuota aunque el artículo tenga', () => {
    const r = armarEntradaFiscal({
      ...base,
      condicionEmisor: 'MONOTRIBUTO',
      alicuotaPorDefecto: '21',
      items: [item({ alicuota: '21' })],
      pagos: [pago()],
    })
    expect(r.items[0].alicuota).toBeNull()
  })

  it('RI sin alícuota en el artículo usa la del local', () => {
    const r = armarEntradaFiscal({
      ...base,
      alicuotaPorDefecto: '21',
      items: [item({ alicuota: null })],
      pagos: [pago()],
    })
    expect(r.items[0].alicuota).toBe('21')
  })

  it('el concepto sale de los tipos', () => {
    const c = (tipos: ('PRODUCTO' | 'SERVICIO')[]) =>
      armarEntradaFiscal({
        ...base,
        items: tipos.map((tipo) => item({ tipo })),
        pagos: [pago()],
      }).concepto
    expect(c(['PRODUCTO'])).toBe('PRODUCTOS')
    expect(c(['SERVICIO'])).toBe('SERVICIOS')
    expect(c(['PRODUCTO', 'SERVICIO'])).toBe('PRODUCTOS_Y_SERVICIOS')
  })

  it('arrastra condición, punto de venta, fecha y receptor', () => {
    const r = armarEntradaFiscal({
      ...base,
      puntoDeVenta: 7,
      receptor: { condicion: 'MONOTRIBUTO', cuit: '20123456786' },
      items: [item()],
      pagos: [pago()],
    })
    expect(r).toMatchObject({
      condicionEmisor: 'RESPONSABLE_INSCRIPTO',
      puntoDeVenta: 7,
      fecha: '2026-12-14',
      receptor: { condicion: 'MONOTRIBUTO', cuit: '20123456786' },
    })
  })

  it('la misma regla que pesosEntregados, incluido el redondeo en el medio centavo', () => {
    // Cada caso tiene un tercer decimal exactamente en 5: HALF_UP sube, HALF_EVEN no siempre.
    // 0.5 x 1485.01 = 742.505 -> 742.51 (HALF_EVEN daría 742.50).
    const casos: PagoParaFacturar[] = [
      { moneda: 'ARS', cubre: 'ARS', monto: '1234.565', cotizacion: '1' },
      { moneda: 'ARS', cubre: 'USD', monto: '148500.005', cotizacion: '1485' },
      { moneda: 'USD', cubre: 'ARS', monto: '0.5', cotizacion: '1485.01' },
      { moneda: 'USD', cubre: 'USD', monto: '12.34', cotizacion: '1485.0049' },
    ]
    for (const c of casos) {
      const esperado = pesosEntregados({
        moneda: c.moneda,
        monto: D(c.monto),
        cotizacion: D(c.cotizacion),
      })
        .mul(100)
        .toNumber()
      const r = armarEntradaFiscal({
        ...base,
        items: [item({ moneda: c.cubre, precioUnitario: '1' })],
        pagos: [c],
      })
      expect(r.totalCentavos).toBe(esperado)
    }
    const medio = armarEntradaFiscal({
      ...base,
      items: [item({ precioUnitario: '1' })],
      pagos: [{ moneda: 'USD', cubre: 'ARS', monto: '0.5', cotizacion: '1485.01' }],
    })
    expect(medio.totalCentavos).toBe(74_251)
  })
})

describe('fechaDeHoyEnBuenosAires', () => {
  it('usa el día de Buenos Aires, no el UTC', () => {
    expect(fechaDeHoyEnBuenosAires(new Date('2026-12-15T02:30:00Z'))).toBe('2026-12-14')
    expect(fechaDeHoyEnBuenosAires(new Date('2026-12-15T03:00:00Z'))).toBe('2026-12-15')
  })
})
