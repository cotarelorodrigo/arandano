import { describe, expect, it } from 'vitest'
import {
  accesoEfectivo,
  accesoTrasCobro,
  extenderAcceso,
  graciaSilenciosa,
  DIAS_DE_GRACIA,
  DIAS_DE_TRIAL,
  DIAS_DE_GRACIA_SILENCIOSA,
} from './acceso'

const T0 = new Date('2026-12-10T12:00:00Z')
const DIA = 24 * 60 * 60 * 1000
const mas = (d: Date, ms: number) => new Date(d.getTime() + ms)

describe('DIAS_DE_TRIAL', () => {
  // La prueba pública promete 7 días en la landing y en el registro: si el
  // número cambia, esos textos tienen que cambiar con él.
  it('la prueba dura 7 días', () => {
    expect(DIAS_DE_TRIAL).toBe(7)
  })
})

describe('accesoEfectivo', () => {
  it('un tenant SUSPENDIDO está suspendido sin importar la fecha', () => {
    expect(accesoEfectivo({ estado: 'SUSPENDIDO', accesoHasta: null }, T0)).toBe('suspendido')
    expect(accesoEfectivo({ estado: 'SUSPENDIDO', accesoHasta: mas(T0, DIA) }, T0)).toBe('suspendido')
  })

  it('sin accesoHasta (exento) el acceso es normal', () => {
    expect(accesoEfectivo({ estado: 'ACTIVO', accesoHasta: null }, T0)).toBe('normal')
  })

  it('recorre normal, gracia y suspendido_por_pago en los bordes exactos', () => {
    const t = { estado: 'ACTIVO' as const, accesoHasta: T0 }
    const fin = mas(T0, DIAS_DE_GRACIA * DIA)
    expect(accesoEfectivo(t, mas(T0, -1))).toBe('normal')
    expect(accesoEfectivo(t, T0)).toBe('gracia')
    expect(accesoEfectivo(t, mas(fin, -1))).toBe('gracia')
    expect(accesoEfectivo(t, fin)).toBe('suspendido_por_pago')
  })
})

describe('extenderAcceso', () => {
  it('nunca retrocede', () => {
    expect(extenderAcceso(T0, mas(T0, -DIA))).toEqual(T0)
    expect(extenderAcceso(T0, mas(T0, DIA))).toEqual(mas(T0, DIA))
  })

  it('el exento sigue exento', () => {
    expect(extenderAcceso(null, T0)).toBeNull()
  })
})

describe('accesoTrasCobro', () => {
  it('sin próximo débito suma un mes calendario, sin pasarse de fin de mes', () => {
    const r = accesoTrasCobro({ fechaDebito: new Date('2026-01-31T12:00:00Z'), proximoDebito: null })
    expect(r).toEqual(new Date('2026-02-28T12:00:00Z'))
  })

  it('con un próximo débito posterior a fechaDebito + 1 mes, lo devuelve tal cual', () => {
    const p = new Date('2027-01-15T00:00:00Z')
    expect(accesoTrasCobro({ fechaDebito: T0, proximoDebito: p })).toEqual(p)
  })

  // Revisión final, I2: Mercado Pago puede no haber corrido todavía
  // next_payment_date cuando se procesa el cobro, o traer la fecha vieja de un
  // PreApproval cancelado. Creerle dejaría a un local que pagó cayendo en la
  // gracia: gana la más tardía de las dos.
  it('con un próximo débito viejo (anterior o igual al cobro), usa fechaDebito + 1 mes', () => {
    const esperado = new Date('2027-01-10T12:00:00Z')
    expect(accesoTrasCobro({ fechaDebito: T0, proximoDebito: T0 })).toEqual(esperado)
    expect(accesoTrasCobro({ fechaDebito: T0, proximoDebito: mas(T0, -2 * DIA) })).toEqual(esperado)
  })

  it('el mes de más respeta el fin de mes aunque venga un próximo débito viejo', () => {
    const debito = new Date('2026-01-31T12:00:00Z')
    expect(accesoTrasCobro({ fechaDebito: debito, proximoDebito: debito })).toEqual(
      new Date('2026-02-28T12:00:00Z'),
    )
  })
})

// Ruling 12 (revisión final, I3): acceso_hasta es el instante del próximo
// débito, así que todo local que paga pasa por la gracia hasta que entra el
// webhook del cobro. Los primeros días no se avisa nada; el acceso no cambia.
describe('graciaSilenciosa', () => {
  const activo = { estado: 'ACTIVO' as const, accesoHasta: T0 }

  it(`un local ACTIVO en los primeros ${DIAS_DE_GRACIA_SILENCIOSA} días de gracia está en silencio`, () => {
    expect(graciaSilenciosa(activo, T0)).toBe(true)
    expect(graciaSilenciosa(activo, mas(T0, DIAS_DE_GRACIA_SILENCIOSA * DIA - 1))).toBe(true)
    expect(graciaSilenciosa(activo, mas(T0, DIAS_DE_GRACIA_SILENCIOSA * DIA))).toBe(false)
  })

  it('fuera de la gracia no hay silencio que guardar', () => {
    expect(graciaSilenciosa(activo, mas(T0, -1))).toBe(false)
    expect(graciaSilenciosa(activo, mas(T0, DIAS_DE_GRACIA * DIA))).toBe(false)
    expect(graciaSilenciosa({ estado: 'ACTIVO', accesoHasta: null }, T0)).toBe(false)
  })

  it('un trial vencido no espera ningún cobro: no hay silencio (ruling 7)', () => {
    expect(graciaSilenciosa({ estado: 'TRIAL', accesoHasta: T0 }, mas(T0, DIA))).toBe(false)
  })

  it('el acceso no cambia: sigue siendo gracia', () => {
    expect(accesoEfectivo(activo, mas(T0, DIA))).toBe('gracia')
  })
})
