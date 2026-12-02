import { describe, it, expect } from 'vitest'
import { avisosDeCobro, diasRestantes } from './avisos'
import { DIAS_DE_GRACIA } from './acceso'
import type { PrecioPlan } from './precios'
import type { TenantResuelto } from '@/lib/tenant/resolver'

/**
 * Los avisos de cobro que la app dibuja arriba de cada pantalla (spec
 * 2026-12-02-suscripcion-mercado-pago, *Subir un precio* y decisión 11; el de
 * trial es una llamada propia del plan, Task 8).
 */

const AHORA = new Date('2026-12-02T12:00:00.000Z')
const DIA = 24 * 60 * 60 * 1000

const PLAN_NEGOCIO = 'plan-negocio'
const PLAN_PROFESIONAL = 'plan-profesional'

function tenant(t: Partial<TenantResuelto>): TenantResuelto {
  return {
    id: 't1',
    nombre: 'Flor',
    estado: 'ACTIVO',
    accesoHasta: new Date(AHORA.getTime() + 20 * DIA),
    planId: null,
    acceso: 'normal',
    ...t,
  }
}

const SIN_SUBAS: PrecioPlan[] = [
  { planId: 'plan-basico', clave: 'BASICO', nombre: 'Básico', vigente: 24900, proximo: null },
  { planId: PLAN_NEGOCIO, clave: 'NEGOCIO', nombre: 'Negocio', vigente: 44900, proximo: null },
  { planId: PLAN_PROFESIONAL, clave: 'PROFESIONAL', nombre: 'Profesional', vigente: 79900, proximo: null },
]

const SUBA = { monto: 89900, desde: new Date(AHORA.getTime() + 30 * DIA) }
const CON_SUBA_EN_PROFESIONAL = SIN_SUBAS.map((p) =>
  p.planId === PLAN_PROFESIONAL ? { ...p, proximo: SUBA } : p,
)

describe('avisosDeCobro', () => {
  it('un EMPLEADO en trial no ve nada: elegir plan no es cosa suya', () => {
    const t = tenant({ estado: 'TRIAL', accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    expect(avisosDeCobro({ rol: 'EMPLEADO', tenant: t, precios: SIN_SUBAS, ahora: AHORA })).toEqual([])
  })

  it('un DUENO en trial ve cuántos días le quedan', () => {
    const hasta = new Date(AHORA.getTime() + 3 * DIA)
    const t = tenant({ estado: 'TRIAL', accesoHasta: hasta })
    expect(avisosDeCobro({ rol: 'DUENO', tenant: t, precios: SIN_SUBAS, ahora: AHORA })).toEqual([
      { tipo: 'trial', hasta },
    ])
  })

  it(`un DUENO en gracia ve la fecha de suspensión: accesoHasta + ${DIAS_DE_GRACIA} días`, () => {
    const accesoHasta = new Date(AHORA.getTime() - 2 * DIA)
    const t = tenant({ accesoHasta, acceso: 'gracia' })
    expect(avisosDeCobro({ rol: 'DUENO', tenant: t, precios: SIN_SUBAS, ahora: AHORA })).toEqual([
      { tipo: 'gracia', suspendeEl: new Date(accesoHasta.getTime() + DIAS_DE_GRACIA * DIA) },
    ])
  })

  it('un EMPLEADO en gracia también ve el aviso (con otro copy, que decide el componente)', () => {
    const accesoHasta = new Date(AHORA.getTime() - 2 * DIA)
    const t = tenant({ accesoHasta, acceso: 'gracia' })
    const avisos = avisosDeCobro({ rol: 'EMPLEADO', tenant: t, precios: SIN_SUBAS, ahora: AHORA })
    expect(avisos.map((a) => a.tipo)).toEqual(['gracia'])
  })

  it('un trial vencido en gracia ve la gracia y no "te quedan 0 días"', () => {
    const accesoHasta = new Date(AHORA.getTime() - 1 * DIA)
    const t = tenant({ estado: 'TRIAL', accesoHasta, acceso: 'gracia' })
    const avisos = avisosDeCobro({ rol: 'DUENO', tenant: t, precios: SIN_SUBAS, ahora: AHORA })
    expect(avisos.map((a) => a.tipo)).toEqual(['gracia'])
  })

  it('un local exento no ve la suba aunque esté anunciada en su plan', () => {
    const t = tenant({ accesoHasta: null, planId: PLAN_PROFESIONAL })
    expect(
      avisosDeCobro({ rol: 'DUENO', tenant: t, precios: CON_SUBA_EN_PROFESIONAL, ahora: AHORA }),
    ).toEqual([])
  })

  it('un DUENO de Negocio no ve una suba anunciada en Profesional', () => {
    const t = tenant({ planId: PLAN_NEGOCIO })
    expect(
      avisosDeCobro({ rol: 'DUENO', tenant: t, precios: CON_SUBA_EN_PROFESIONAL, ahora: AHORA }),
    ).toEqual([])
  })

  it('un DUENO de Profesional ve la suba de su plan', () => {
    const t = tenant({ planId: PLAN_PROFESIONAL })
    expect(
      avisosDeCobro({ rol: 'DUENO', tenant: t, precios: CON_SUBA_EN_PROFESIONAL, ahora: AHORA }),
    ).toEqual([{ tipo: 'suba', plan: 'Profesional', monto: SUBA.monto, desde: SUBA.desde }])
  })

  it('un EMPLEADO de Profesional no ve la suba: no es él quien paga', () => {
    const t = tenant({ planId: PLAN_PROFESIONAL })
    expect(
      avisosDeCobro({ rol: 'EMPLEADO', tenant: t, precios: CON_SUBA_EN_PROFESIONAL, ahora: AHORA }),
    ).toEqual([])
  })
})

describe('diasRestantes', () => {
  it('redondea para arriba: con horas de prueba por delante queda "1 día", nunca 0', () => {
    expect(diasRestantes(new Date(AHORA.getTime() + 3 * 60 * 60 * 1000), AHORA)).toBe(1)
    expect(diasRestantes(new Date(AHORA.getTime() + 5 * DIA), AHORA)).toBe(5)
    expect(diasRestantes(new Date(AHORA.getTime() + 4.5 * DIA), AHORA)).toBe(5)
  })
})
