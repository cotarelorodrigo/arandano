import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { crearTenant } from '@/test/datos'

/**
 * Qué funciones tiene un local (docs/superpowers/specs/
 * 2026-12-03-funciones-por-plan-design.md, decisión 3).
 *
 * `prismaParaTenant` va envuelto en un espía que llama al de verdad: así se
 * puede afirmar que un exento no paga la consulta y que el resto la paga una
 * sola vez, sin dejar de probar contra la base.
 */
vi.mock('@/lib/tenant/prisma', async (original) => {
  const real = await original<typeof import('@/lib/tenant/prisma')>()
  return { prismaParaTenant: vi.fn(real.prismaParaTenant) }
})

let owner: Client
let mod: typeof import('@/lib/planes/funciones')
let pool: typeof import('@/lib/db').pool
let prismaParaTenant: ReturnType<typeof vi.fn>
const planes: Record<'BASICO' | 'NEGOCIO' | 'PROFESIONAL', string> = { BASICO: '', NEGOCIO: '', PROFESIONAL: '' }
const filasDeLaPrueba: string[] = []

// Una fecha cualquiera después de todas las migraciones y antes de las filas
// que carga este archivo (2099). No puede ser una de 2026: la migración que
// prende ARCA en Negocio rige desde el momento en que se aplica, o sea desde
// que arrancó la suite.
const HOY = new Date('2098-12-01T12:00:00Z')
// Lejos en el futuro, para que la fila de recorte que commitea este archivo
// no le cambie a nadie lo que rige hoy. Los archivos de test corren de a uno
// (vitest.config.ts) y la fila se borra en afterAll.
const ANUNCIO_LEJANO = new Date('2099-01-01T00:00:00Z')
const RECORTE_LEJANO = new Date('2099-03-01T00:00:00Z')

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  const { rows } = await owner.query('SELECT clave, id FROM planes_comerciales')
  for (const r of rows) planes[r.clave as keyof typeof planes] = r.id

  // El pool de lib/db.ts se construye al importar, leyendo DATABASE_URL: hay
  // que fijarla ANTES del import — mismo motivo que lib/planes/administrar.test.ts.
  process.env.DATABASE_URL = urlApp()
  mod = await import('@/lib/planes/funciones')
  ;({ pool } = await import('@/lib/db'))
  prismaParaTenant = (await import('@/lib/tenant/prisma')).prismaParaTenant as unknown as ReturnType<typeof vi.fn>
})

afterAll(async () => {
  if (filasDeLaPrueba.length > 0) {
    await owner.query('DELETE FROM funciones_de_plan WHERE id = ANY($1::uuid[])', [filasDeLaPrueba])
  }
  await owner.end()
})

afterEach(() => {
  vi.restoreAllMocks()
  prismaParaTenant.mockClear()
})

async function excepcion(tenantId: string, funcion: string, valor: number | null, quitada = false) {
  await owner.query(
    `INSERT INTO excepciones_de_funcion (id, tenant_id, funcion, valor, quitada_en)
     VALUES (gen_random_uuid(), $1, $2, $3, $4)`,
    [tenantId, funcion, valor, quitada ? new Date() : null],
  )
}

const local = (id: string, planId: string | null) => ({ id, planId, accesoHasta: new Date('2027-01-01T00:00:00Z') })

describe('resolver (pura)', () => {
  it('exento: tiene todo e ilimitado, aunque el plan diga otra cosa', () => {
    const r = mod.resolver({
      exento: true,
      valoresDelPlan: new Map([['arca', 0], ['usuarios', 3]]),
      excepciones: new Map([['bot', 0]]),
    })
    for (const f of mod.INTERRUPTORES) expect(r.tiene(f)).toBe(true)
    expect(r.limite('usuarios')).toBeNull()
  })

  it('la excepción le gana al plan, para arriba y para abajo', () => {
    const r = mod.resolver({
      exento: false,
      valoresDelPlan: new Map([['usuarios', 5], ['arca', 1]]),
      excepciones: new Map([['usuarios', 20], ['arca', 0]]),
    })
    expect(r.limite('usuarios')).toBe(20)
    expect(r.tiene('arca')).toBe(false)
  })

  it('una excepción a NULL es ilimitado, no "no hay excepción"', () => {
    const r = mod.resolver({ exento: false, valoresDelPlan: new Map([['usuarios', 5]]), excepciones: new Map([['usuarios', null]]) })
    expect(r.limite('usuarios')).toBeNull()
  })

  it('falta la fila de una función: interruptor false, cantidad 0', () => {
    const r = mod.resolver({ exento: false, valoresDelPlan: new Map(), excepciones: new Map() })
    for (const f of mod.INTERRUPTORES) expect(r.tiene(f)).toBe(false)
    expect(r.limite('usuarios')).toBe(0)
  })
})

describe('funcionesDelLocal', () => {
  it('exento: tiene todo e ilimitado, sin consultar la base', async () => {
    const connect = vi.spyOn(pool, 'connect')
    const query = vi.spyOn(pool, 'query')
    const f = await mod.funcionesDelLocal({ id: '00000000-0000-0000-0000-000000000000', accesoHasta: null, planId: planes.BASICO }, HOY)
    for (const i of mod.INTERRUPTORES) expect(f.tiene(i)).toBe(true)
    expect(f.limite('usuarios')).toBeNull()
    expect(f.recortes).toEqual([])
    expect(f.disponibleEn('arca')).toBeNull()
    expect(f.plan).toBe('Exento')
    expect(prismaParaTenant).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
  })

  // El objeto del exento es uno solo, compartido por todos los requests de
  // todos los exentos: un `recortes.push` de cualquier llamador se lo
  // mostraría a MundoPCell, Waffles Pro y el canario a la vez.
  it('exento: el objeto compartido no se puede modificar', async () => {
    const f = await mod.funcionesDelLocal({ id: '00000000-0000-0000-0000-000000000000', accesoHasta: null, planId: null }, HOY)
    expect(Object.isFrozen(f)).toBe(true)
    expect(Object.isFrozen(f.recortes)).toBe(true)
  })

  it('lee los valores vigentes del plan del local', async () => {
    const t = await crearTenant(owner, 'funciones-lee-basico')
    const f = await mod.funcionesDelLocal(local(t, planes.BASICO), HOY)
    expect(f.tiene('ventas_stock_caja')).toBe(true)
    expect(f.tiene('bot')).toBe(false)
    expect(f.tiene('arca')).toBe(false)
    expect(f.limite('usuarios')).toBe(3)
    expect(f.plan).toBe('Básico')
  })

  it('la excepción le gana al plan, para arriba y para abajo', async () => {
    const negocio = await crearTenant(owner, 'funciones-exc-arriba')
    await excepcion(negocio, 'usuarios', 20)
    expect((await mod.funcionesDelLocal(local(negocio, planes.NEGOCIO), HOY)).limite('usuarios')).toBe(20)

    const profesional = await crearTenant(owner, 'funciones-exc-abajo')
    await excepcion(profesional, 'arca', 0)
    const f = await mod.funcionesDelLocal(local(profesional, planes.PROFESIONAL), HOY)
    expect(f.tiene('arca')).toBe(false)
    expect(f.tiene('bot')).toBe(true)
  })

  // ARA-4: qué plan factura. Básico no, Negocio y Profesional sí, y la prueba
  // gratis (sin plan) tampoco lo pierde.
  it.each([
    ['BASICO', false],
    ['NEGOCIO', true],
    ['PROFESIONAL', true],
    [null, true],
  ] as const)('ARCA en el plan %s: %s', async (clave, esperado) => {
    const t = await crearTenant(owner, `funciones-arca-${(clave ?? 'trial').toLowerCase()}`)
    const f = await mod.funcionesDelLocal(local(t, clave && planes[clave]), HOY)
    expect(f.tiene('arca')).toBe(esperado)
  })

  it('un Negocio con ARCA apagada por excepción sigue sin tenerla: la excepción le gana al plan', async () => {
    const t = await crearTenant(owner, 'funciones-arca-negocio-exc')
    await excepcion(t, 'arca', 0)
    expect((await mod.funcionesDelLocal(local(t, planes.NEGOCIO), HOY)).tiene('arca')).toBe(false)
  })

  it('una excepción quitada no cuenta', async () => {
    const t = await crearTenant(owner, 'funciones-exc-quitada')
    await excepcion(t, 'arca', 1, true)
    expect((await mod.funcionesDelLocal(local(t, planes.BASICO), HOY)).tiene('arca')).toBe(false)
  })

  it('la excepción de otro local no cuenta', async () => {
    const propio = await crearTenant(owner, 'funciones-exc-propio')
    const ajeno = await crearTenant(owner, 'funciones-exc-ajeno')
    await excepcion(ajeno, 'arca', 1)
    expect((await mod.funcionesDelLocal(local(propio, planes.BASICO), HOY)).tiene('arca')).toBe(false)
  })

  it('sin plan y no exento usa PROFESIONAL (trial)', async () => {
    const t = await crearTenant(owner, 'funciones-trial')
    const f = await mod.funcionesDelLocal(local(t, null), HOY)
    expect(f.tiene('arca')).toBe(true)
    expect(f.limite('usuarios')).toBe(15)
    // Prueba lo del Profesional, pero no lo eligió: en la analítica no es uno.
    expect(f.plan).toBe('Prueba')
  })

  it('falta la fila de una función: interruptor false, cantidad 0', async () => {
    // Antes de la carga inicial (2026-12-01) no rige ninguna fila: es el caso
    // "falta la fila" para todas las funciones a la vez.
    const t = await crearTenant(owner, 'funciones-sin-fila')
    const f = await mod.funcionesDelLocal(local(t, planes.PROFESIONAL), new Date('2026-11-01T00:00:00Z'))
    for (const i of mod.INTERRUPTORES) expect(f.tiene(i)).toBe(false)
    expect(f.limite('usuarios')).toBe(0)
  })

  it('disponibleEn: el plan activo más barato que la tiene', async () => {
    const t = await crearTenant(owner, 'funciones-disponible')
    const f = await mod.funcionesDelLocal(local(t, planes.BASICO), HOY)
    expect(f.disponibleEn('arca')).toBe('Negocio')
    expect(f.disponibleEn('bot')).toBe('Negocio')
    expect(f.disponibleEn('ventas_stock_caja')).toBe('Básico')
  })

  it('planConMasDe: el plan activo más barato con un límite mayor al dado', async () => {
    const t = await crearTenant(owner, 'funciones-con-mas')
    const f = await mod.funcionesDelLocal(local(t, planes.BASICO), HOY)
    expect(f.planConMasDe('usuarios', 3)).toBe('Negocio')
    expect(f.planConMasDe('usuarios', 5)).toBe('Profesional')
    // Igual no alcanza: "más" es estrictamente mayor.
    expect(f.planConMasDe('usuarios', 14)).toBe('Profesional')
    // Ningún plan activo pasa de 15: no hay a dónde mandarlo.
    expect(f.planConMasDe('usuarios', 15)).toBeNull()
  })

  it('planConMasDe: un plan ilimitado (NULL) tiene más que cualquier número', () => {
    const f = mod.armarPlanConMasDe(new Map([['usuarios', [
      { nombre: 'Chico', orden: 1, valor: 3 },
      { nombre: 'Sin techo', orden: 2, valor: null },
    ]]]))
    expect(f('usuarios', 100)).toBe('Sin techo')
    expect(f('usuarios', 2)).toBe('Chico')
  })

  it('planConMasDe: exento no tiene a dónde subir', async () => {
    const f = await mod.funcionesDelLocal({ id: '00000000-0000-0000-0000-000000000000', accesoHasta: null, planId: planes.BASICO }, HOY)
    expect(f.planConMasDe('usuarios', 3)).toBeNull()
  })

  it('un solo viaje a la base por llamada', async () => {
    const t = await crearTenant(owner, 'funciones-un-viaje')
    await excepcion(t, 'usuarios', 9)
    const connect = vi.spyOn(pool, 'connect')
    const query = vi.spyOn(pool, 'query')
    await mod.funcionesDelLocal(local(t, planes.NEGOCIO), HOY)
    expect(prismaParaTenant).toHaveBeenCalledTimes(1)
    // Una sola conexión sacada del pool: una transacción, que es la de
    // prismaParaTenant (set_config + la consulta).
    expect(connect.mock.calls.length + query.mock.calls.length).toBe(1)
  })

  describe('un recorte con fecha futura', () => {
    beforeAll(async () => {
      // PROFESIONAL: reportes 1 → 0 (recorte, con sus 30 días de aviso) y
      // usuarios 15 → ilimitado (suba programada, no es recorte).
      const { rows } = await owner.query(
        `INSERT INTO funciones_de_plan (id, plan_id, funcion, valor, anunciado_en, vigente_desde)
         VALUES (gen_random_uuid(), $1, 'reportes', 0, $2, $3),
                (gen_random_uuid(), $1, 'usuarios', NULL, $2, $3)
         RETURNING id`,
        [planes.PROFESIONAL, ANUNCIO_LEJANO, RECORTE_LEJANO],
      )
      filasDeLaPrueba.push(...rows.map((r) => r.id))
    })

    it('no rige antes de su fecha y aparece en recortes', async () => {
      const t = await crearTenant(owner, 'funciones-recorte-antes')
      const f = await mod.funcionesDelLocal(local(t, planes.PROFESIONAL), new Date('2099-02-01T00:00:00Z'))
      expect(f.tiene('reportes')).toBe(true)
      expect(f.limite('usuarios')).toBe(15)
      expect(f.recortes).toEqual([{ funcion: 'reportes', rotulo: 'Reportes', valor: 0, desde: RECORTE_LEJANO }])
    })

    it('rige desde su fecha, y ya no es un recorte por venir', async () => {
      const t = await crearTenant(owner, 'funciones-recorte-despues')
      const f = await mod.funcionesDelLocal(local(t, planes.PROFESIONAL), RECORTE_LEJANO)
      expect(f.tiene('reportes')).toBe(false)
      expect(f.limite('usuarios')).toBeNull()
      expect(f.recortes).toEqual([])
    })

    it('no aparece si el local tiene una excepción para esa función', async () => {
      const t = await crearTenant(owner, 'funciones-recorte-exc')
      await excepcion(t, 'reportes', 1)
      const f = await mod.funcionesDelLocal(local(t, planes.PROFESIONAL), new Date('2099-02-01T00:00:00Z'))
      expect(f.recortes).toEqual([])
    })

    it('no aparece para un local de otro plan', async () => {
      const t = await crearTenant(owner, 'funciones-recorte-otro')
      const f = await mod.funcionesDelLocal(local(t, planes.NEGOCIO), new Date('2099-02-01T00:00:00Z'))
      expect(f.recortes).toEqual([])
    })
  })

  it('paridad: INTERRUPTORES ∪ CANTIDADES es exactamente la tabla funciones, con su tipo', async () => {
    const { rows } = await owner.query('SELECT clave, tipo FROM funciones')
    const enLaBase = Object.fromEntries(rows.map((r) => [r.clave, r.tipo]))
    const enElCodigo = Object.fromEntries([
      ...mod.INTERRUPTORES.map((f) => [f, 'INTERRUPTOR']),
      ...mod.CANTIDADES.map((f) => [f, 'CANTIDAD']),
    ])
    expect(enElCodigo).toEqual(enLaBase)
  })
})
