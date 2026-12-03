import { describe, it, expect } from 'vitest'
import { avisosDeCobro, diasRestantes } from './avisos'
import { DIAS_DE_GRACIA, DIAS_DE_GRACIA_SILENCIOSA } from './acceso'
import type { PrecioPlan } from './precios'
import type { TenantResuelto } from '@/lib/tenant/resolver'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { AvisosDeCobro } from '@/components/suscripcion/aviso-de-cobro'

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
    expect(avisosDeCobro({ rol: 'EMPLEADO', tenant: t, precios: SIN_SUBAS, recortes: [], ahora: AHORA })).toEqual([])
  })

  it('un DUENO en trial ve cuántos días le quedan', () => {
    const hasta = new Date(AHORA.getTime() + 3 * DIA)
    const t = tenant({ estado: 'TRIAL', accesoHasta: hasta })
    expect(avisosDeCobro({ rol: 'DUENO', tenant: t, precios: SIN_SUBAS, recortes: [], ahora: AHORA })).toEqual([
      { tipo: 'trial', hasta },
    ])
  })

  it(`un DUENO en gracia ve la fecha de suspensión: accesoHasta + ${DIAS_DE_GRACIA} días`, () => {
    const accesoHasta = new Date(AHORA.getTime() - (DIAS_DE_GRACIA_SILENCIOSA + 1) * DIA)
    const t = tenant({ accesoHasta, acceso: 'gracia' })
    expect(avisosDeCobro({ rol: 'DUENO', tenant: t, precios: SIN_SUBAS, recortes: [], ahora: AHORA })).toEqual([
      {
        tipo: 'gracia',
        suspendeEl: new Date(accesoHasta.getTime() + DIAS_DE_GRACIA * DIA),
        trialVencido: false,
      },
    ])
  })

  it('un EMPLEADO en gracia también ve el aviso (con otro copy, que decide el componente)', () => {
    const accesoHasta = new Date(AHORA.getTime() - (DIAS_DE_GRACIA_SILENCIOSA + 1) * DIA)
    const t = tenant({ accesoHasta, acceso: 'gracia' })
    const avisos = avisosDeCobro({ rol: 'EMPLEADO', tenant: t, precios: SIN_SUBAS, recortes: [], ahora: AHORA })
    expect(avisos.map((a) => a.tipo)).toEqual(['gracia'])
  })

  // Ruling 12 (revisión final, I3): el webhook del cobro llega después del
  // instante del débito. Los primeros días de gracia de un local que paga no
  // se avisa nada, ni al dueño ni al empleado.
  it(`un local ACTIVO en los primeros ${DIAS_DE_GRACIA_SILENCIOSA} días de gracia no ve el aviso`, () => {
    for (const dias of [0, 1, DIAS_DE_GRACIA_SILENCIOSA - 0.01]) {
      const t = tenant({ accesoHasta: new Date(AHORA.getTime() - dias * DIA), acceso: 'gracia' })
      for (const rol of ['DUENO', 'EMPLEADO'] as const) {
        expect(avisosDeCobro({ rol, tenant: t, precios: SIN_SUBAS, recortes: [], ahora: AHORA })).toEqual([])
      }
    }
  })

  it(`a los ${DIAS_DE_GRACIA_SILENCIOSA} días justos de gracia, el aviso aparece`, () => {
    const t = tenant({ accesoHasta: new Date(AHORA.getTime() - DIAS_DE_GRACIA_SILENCIOSA * DIA), acceso: 'gracia' })
    expect(avisosDeCobro({ rol: 'DUENO', tenant: t, precios: SIN_SUBAS, recortes: [], ahora: AHORA }).map((a) => a.tipo)).toEqual([
      'gracia',
    ])
  })

  // Ruling del coordinador: un trial que vence sin pagar no tiene "un pago que
  // no entró". La gracia lleva la marca y el componente elige el copy.
  it('un trial vencido en gracia ve la gracia marcada como trial vencido, y no "te quedan 0 días"', () => {
    const accesoHasta = new Date(AHORA.getTime() - 1 * DIA)
    const t = tenant({ estado: 'TRIAL', accesoHasta, acceso: 'gracia' })
    expect(avisosDeCobro({ rol: 'DUENO', tenant: t, precios: SIN_SUBAS, recortes: [], ahora: AHORA })).toEqual([
      { tipo: 'gracia', suspendeEl: new Date(accesoHasta.getTime() + DIAS_DE_GRACIA * DIA), trialVencido: true },
    ])
  })

  it('un local exento no ve la suba aunque esté anunciada en su plan', () => {
    const t = tenant({ accesoHasta: null, planId: PLAN_PROFESIONAL })
    expect(
      avisosDeCobro({ rol: 'DUENO', tenant: t, precios: CON_SUBA_EN_PROFESIONAL, recortes: [], ahora: AHORA }),
    ).toEqual([])
  })

  it('un DUENO de Negocio no ve una suba anunciada en Profesional', () => {
    const t = tenant({ planId: PLAN_NEGOCIO })
    expect(
      avisosDeCobro({ rol: 'DUENO', tenant: t, precios: CON_SUBA_EN_PROFESIONAL, recortes: [], ahora: AHORA }),
    ).toEqual([])
  })

  it('un DUENO de Profesional ve la suba de su plan', () => {
    const t = tenant({ planId: PLAN_PROFESIONAL })
    expect(
      avisosDeCobro({ rol: 'DUENO', tenant: t, precios: CON_SUBA_EN_PROFESIONAL, recortes: [], ahora: AHORA }),
    ).toEqual([{ tipo: 'suba', plan: 'Profesional', monto: SUBA.monto, desde: SUBA.desde }])
  })

  it('un EMPLEADO de Profesional no ve la suba: no es él quien paga', () => {
    const t = tenant({ planId: PLAN_PROFESIONAL })
    expect(
      avisosDeCobro({ rol: 'EMPLEADO', tenant: t, precios: CON_SUBA_EN_PROFESIONAL, recortes: [], ahora: AHORA }),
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

// Los dos copys del dueño en gracia (ruling del coordinador). El del empleado
// es el mismo en los dos casos: él no elige plan ni paga.
describe('el copy de la gracia', () => {
  const suspendeEl = new Date('2026-12-10T15:00:00.000Z')
  const html = (rol: 'DUENO' | 'EMPLEADO', trialVencido: boolean) =>
    renderToStaticMarkup(
      createElement(AvisosDeCobro, { avisos: [{ tipo: 'gracia', suspendeEl, trialVencido }], rol, ahora: AHORA }),
    )

  it('local que pagaba: "Tu pago no entró…" + Ir a suscripción', () => {
    const h = html('DUENO', false)
    expect(h).toContain('Tu pago no entró. Si no se regulariza, el local se suspende el 10/12/2026.')
    expect(h).toContain('Ir a suscripción')
  })

  it('trial vencido: "Tu prueba terminó…" + Elegir plan', () => {
    const h = html('DUENO', true)
    expect(h).toContain('Tu prueba terminó. Elegí un plan antes del 10/12/2026 para no perder el acceso.')
    expect(h).toContain('Elegir plan')
    expect(h).not.toContain('Tu pago no entró')
  })

  it('el empleado ve lo mismo en los dos casos', () => {
    for (const trialVencido of [false, true]) {
      expect(html('EMPLEADO', trialVencido)).toContain('Hay un problema con el pago del local. Avisale al dueño.')
    }
  })
})

// Recortes del plan (funciones por plan, Task 6). `recortes` ya llega filtrado
// por funcionesDelLocal: sin lo que una excepción del local tapa (test
// "no aparece si el local tiene una excepción para esa función" de
// lib/planes/funciones.test.ts) y vacío para un exento. Acá se pasa tal cual.
describe('avisos de recorte', () => {
  const desde = new Date('2026-12-20T15:00:00.000Z')
  const BOT = { rotulo: 'Bot de WhatsApp', valor: 0, desde }
  const USUARIOS = { rotulo: '{n} usuarios', valor: 3, desde }
  const avisos = (
    rol: 'DUENO' | 'EMPLEADO',
    recortes: { rotulo: string; valor: number | null; desde: Date }[],
    t = tenant({}),
  ) => avisosDeCobro({ rol, tenant: t, precios: SIN_SUBAS, recortes, ahora: AHORA })

  it('un recorte futuro del plan avisa sólo al DUENO', () => {
    expect(avisos('DUENO', [BOT])).toEqual([{ tipo: 'recorte', ...BOT }])
    expect(avisos('EMPLEADO', [BOT])).toEqual([])
  })

  it('un exento no ve recortes, aunque le lleguen', () => {
    expect(avisos('DUENO', [BOT], tenant({ accesoHasta: null }))).toEqual([])
  })

  it('pasa tal cual lo que recibe: sin recortes no hay aviso, y cada uno es el suyo', () => {
    expect(avisos('DUENO', [])).toEqual([])
    expect(avisos('DUENO', [BOT, USUARIOS])).toEqual([
      { tipo: 'recorte', rotulo: 'Bot de WhatsApp', valor: 0, desde },
      { tipo: 'recorte', rotulo: '{n} usuarios', valor: 3, desde },
    ])
  })

  it('un recorte a ilimitado (null) no es un recorte', () => {
    expect(avisos('DUENO', [{ ...USUARIOS, valor: null }])).toEqual([])
  })
})

describe('el copy del recorte', () => {
  const desde = new Date('2026-12-20T15:00:00.000Z')
  const html = (...recortes: { rotulo: string; valor: number | null }[]) =>
    renderToStaticMarkup(
      createElement(AvisosDeCobro, {
        avisos: recortes.map((r) => ({ tipo: 'recorte' as const, ...r, desde })),
        rol: 'DUENO',
        ahora: AHORA,
      }),
    )

  it('interruptor: "deja de incluir <rótulo>"', () => {
    expect(html({ rotulo: 'Bot de WhatsApp', valor: 0 })).toContain(
      'Desde el 20/12/2026, tu plan deja de incluir Bot de WhatsApp.',
    )
  })

  it('cantidad: "pasa a 3 usuarios"', () => {
    expect(html({ rotulo: '{n} usuarios', valor: 3 })).toContain('Desde el 20/12/2026, tu plan pasa a 3 usuarios.')
  })

  it('dos recortes se dibujan los dos, con su frase completa', () => {
    const h = html({ rotulo: 'Bot de WhatsApp', valor: 0 }, { rotulo: 'Reportes', valor: 0 })
    expect(h).toContain('Desde el 20/12/2026, tu plan deja de incluir Bot de WhatsApp.')
    expect(h).toContain('Desde el 20/12/2026, tu plan deja de incluir Reportes.')
  })
})
