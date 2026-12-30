import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { crearTenant } from '@/test/datos'
import { ErrorDeMercadoPago, type PuertoMercadoPago, type SuscripcionMp } from './puerto'

/**
 * Suscribirse, cambiar de plan y darse de baja contra la base efímera, con un
 * doble del puerto (spec 2026-12-02-suscripcion-mercado-pago, decisiones 6–8,
 * *Suscribirse* y *Cambiar de plan y darse de baja*).
 *
 * `origenDelRequest` lee los headers del request, que en un test no existen:
 * se reemplaza por un origen fijo. Lo que se prueba es que el `backUrl` sale de
 * ahí con `/suscripcion` al final.
 *
 * Todos los locales de este archivo vuelven a `acceso_hasta = NULL` en el
 * afterAll: test/suscripcion-schema.test.ts afirma que `hay_locales_con_cobro()`
 * da false con todos exentos.
 */

vi.mock('@/lib/auth/origen', () => ({
  origenDelRequest: async (sub: string) => `https://${sub}.arandano.test`,
}))

const AHORA = new Date('2026-12-02T12:00:00.000Z')
const DIA = 24 * 60 * 60 * 1000
const PREFIJO = 'adm-mp-'

let owner: Client
let a: typeof import('./administrar')
const planes: Record<string, string> = {}

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  process.env.DATABASE_URL = urlApp()
  a = await import('./administrar')
  const { rows } = await owner.query('SELECT id, clave FROM planes_comerciales')
  for (const r of rows) planes[r.clave] = r.id
})

afterAll(async () => {
  await owner.query(`UPDATE tenants SET acceso_hasta = NULL WHERE subdominio LIKE $1`, [`${PREFIJO}%`])
  await owner.end()
})

async function local(
  nombre: string,
  e: { estado?: 'TRIAL' | 'ACTIVO'; accesoHasta: Date | null },
): Promise<{ tenantId: string; subdominio: string }> {
  const subdominio = `${PREFIJO}${nombre}`
  const tenantId = await crearTenant(owner, subdominio)
  await owner.query('UPDATE tenants SET estado = $1, acceso_hasta = $2 WHERE id = $3', [
    e.estado ?? 'TRIAL',
    e.accesoHasta,
    tenantId,
  ])
  return { tenantId, subdominio }
}

async function suscripcionPrevia(
  tenantId: string,
  preapproval: string,
  plan = 'NEGOCIO',
  estadoMp = 'pending',
): Promise<string> {
  const { rows } = await owner.query(
    `INSERT INTO suscripciones
       (id, tenant_id, plan_id, mp_preapproval_id, estado_mp, monto_en_mp, payer_email)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, 44900, 'duenio@ejemplo.test')
     RETURNING id`,
    [tenantId, planes[plan], preapproval, estadoMp],
  )
  await owner.query('UPDATE tenants SET plan_id = $1 WHERE id = $2', [planes[plan], tenantId])
  return rows[0].id
}

async function suscripciones(tenantId: string) {
  const { rows } = await owner.query(
    `SELECT id, plan_id, mp_preapproval_id, estado_mp, monto_en_mp::text AS monto_en_mp,
            payer_email, cancelada_en
       FROM suscripciones WHERE tenant_id = $1 ORDER BY creada_en, id`,
    [tenantId],
  )
  return rows as {
    id: string
    plan_id: string
    mp_preapproval_id: string
    estado_mp: string
    monto_en_mp: string
    payer_email: string
    cancelada_en: Date | null
  }[]
}

async function planDelLocal(tenantId: string): Promise<string | null> {
  const { rows } = await owner.query('SELECT plan_id FROM tenants WHERE id = $1', [tenantId])
  return rows[0].plan_id
}

type Llamada = [string, unknown]

/** Doble del puerto que anota el orden de las llamadas en `llamadas`. */
function doble(e: { falla?: Partial<Record<keyof PuertoMercadoPago, boolean>>; idCreado?: string } = {}) {
  const llamadas: Llamada[] = []
  const fallar = (m: keyof PuertoMercadoPago) => {
    if (e.falla?.[m]) throw new ErrorDeMercadoPago(503, `${m} falló`)
  }
  const puerto = {
    llamadas,
    crearSuscripcion: vi.fn(async (args: Parameters<PuertoMercadoPago['crearSuscripcion']>[0]) => {
      llamadas.push(['crearSuscripcion', args])
      fallar('crearSuscripcion')
      const s: SuscripcionMp = {
        id: e.idCreado ?? `pre-${crypto.randomUUID()}`,
        estado: 'pending',
        monto: args.monto,
        externalReference: args.externalReference,
        proximoDebito: null,
        initPoint: 'https://www.mercadopago.com.ar/subscriptions/checkout?x=1',
      }
      return s
    }),
    leerSuscripcion: vi.fn(),
    leerCobro: vi.fn(),
    buscarCobros: vi.fn(),
    cambiarMonto: vi.fn(async (id: string, monto: number) => {
      llamadas.push(['cambiarMonto', { id, monto }])
      fallar('cambiarMonto')
    }),
    cancelar: vi.fn(async (id: string) => {
      llamadas.push(['cancelar', id])
      fallar('cancelar')
    }),
  }
  return puerto satisfies PuertoMercadoPago
}

const mp = (id: string, estado: SuscripcionMp['estado']): SuscripcionMp => ({
  id,
  estado,
  monto: 44900,
  externalReference: null,
  proximoDebito: null,
  initPoint: null,
})

const entrada = (l: { tenantId: string; subdominio: string }, extra: Partial<{ payerEmail: string; clave: 'BASICO' | 'NEGOCIO' | 'PROFESIONAL' }> = {}) => ({
  tenantId: l.tenantId,
  subdominio: l.subdominio,
  clave: extra.clave ?? ('NEGOCIO' as const),
  payerEmail: extra.payerEmail ?? 'duenio@ejemplo.test',
  ahora: AHORA,
})

describe('suscribir', () => {
  it('desde el trial: cobra ya (inicio null), guarda la fila pending y el plan del local', async () => {
    const l = await local('trial', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    const p = doble()

    const r = await a.suscribir(entrada(l), p)

    expect(r).toEqual({ ok: true, valor: { initPoint: 'https://www.mercadopago.com.ar/subscriptions/checkout?x=1' } })
    expect(p.crearSuscripcion).toHaveBeenCalledTimes(1)
    const args = p.crearSuscripcion.mock.calls[0][0]
    expect(args).toMatchObject({
      motivo: 'Arándano Negocio',
      monto: 44900,
      payerEmail: 'duenio@ejemplo.test',
      backUrl: `https://${l.subdominio}.arandano.test/suscripcion`,
      inicio: null,
    })
    const filas = await suscripciones(l.tenantId)
    expect(filas).toHaveLength(1)
    expect(filas[0]).toMatchObject({
      id: args.externalReference,
      plan_id: planes.NEGOCIO,
      estado_mp: 'pending',
      monto_en_mp: '44900.00',
      payer_email: 'duenio@ejemplo.test',
      cancelada_en: null,
    })
    expect(await planDelLocal(l.tenantId)).toBe(planes.NEGOCIO)
  })

  it('un local ACTIVO con días pagos: el primer cobro arranca en acceso_hasta', async () => {
    const hasta = new Date(AHORA.getTime() + 20 * DIA)
    const l = await local('activo', { estado: 'ACTIVO', accesoHasta: hasta })
    const p = doble()

    expect((await a.suscribir(entrada(l, { clave: 'PROFESIONAL' }), p)).ok).toBe(true)

    expect(p.crearSuscripcion.mock.calls[0][0]).toMatchObject({
      inicio: hasta,
      monto: 79900,
      motivo: 'Arándano Profesional',
    })
  })

  it('un local ACTIVO con el acceso vencido (en gracia): cobra ya', async () => {
    const l = await local('gracia', { estado: 'ACTIVO', accesoHasta: new Date(AHORA.getTime() - 2 * DIA) })
    const p = doble()
    await a.suscribir(entrada(l), p)
    expect(p.crearSuscripcion.mock.calls[0][0].inicio).toBeNull()
  })

  it('con una pending previa: la cancela en Mercado Pago ANTES de crear, y queda una sola viva', async () => {
    const l = await local('previa', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    const previa = await suscripcionPrevia(l.tenantId, 'pre-previa')
    const p = doble()

    expect((await a.suscribir(entrada(l, { clave: 'BASICO' }), p)).ok).toBe(true)

    expect(p.llamadas.map(([m]) => m)).toEqual(['cancelar', 'crearSuscripcion'])
    expect(p.llamadas[0][1]).toBe('pre-previa')
    const filas = await suscripciones(l.tenantId)
    expect(filas).toHaveLength(2)
    const vieja = filas.find((f) => f.id === previa)!
    expect(vieja.cancelada_en).toEqual(AHORA)
    expect(vieja.estado_mp).toBe('canceled')
    expect(filas.filter((f) => f.cancelada_en === null)).toHaveLength(1)
    expect(await planDelLocal(l.tenantId)).toBe(planes.BASICO)
  })

  // Ruling 6, ahora contra la misma lectura que usa suscribir (minor diferido
  // de T8): con una authorized viva y el acceso al día, suscribirse de nuevo
  // cancelaría la que paga. Eso es un cambio de plan.
  it('con una authorized viva y el acceso normal: YA_SUSCRIPTO, sin tocar Mercado Pago', async () => {
    const l = await local('ya-suscripto', { estado: 'ACTIVO', accesoHasta: new Date(AHORA.getTime() + 20 * DIA) })
    await suscripcionPrevia(l.tenantId, 'pre-ya-suscripto', 'NEGOCIO', 'authorized')
    const p = doble()

    expect(await a.suscribir(entrada(l, { clave: 'BASICO' }), p)).toEqual({ ok: false, error: 'YA_SUSCRIPTO' })

    expect(p.llamadas).toEqual([])
    const filas = await suscripciones(l.tenantId)
    expect(filas).toHaveLength(1)
    expect(filas[0]).toMatchObject({ estado_mp: 'authorized', cancelada_en: null })
  })

  // Ruling 14 (revisión final, I1): Mercado Pago cancela recién al tercer
  // débito rechazado, así que un local que cae en gracia o en suspensión
  // sigue con una authorized viva. Tiene que poder pagar con otro medio: se
  // cancela la previa primero (regla 1) y se cobra ya.
  it.each([
    ['en gracia', 2],
    ['suspendido por pago', 12],
  ])('con una authorized viva y el local %s: cancela la previa y crea otra que cobra ya', async (_caso, dias) => {
    const l = await local(`otro-medio-${dias}`, {
      estado: 'ACTIVO',
      accesoHasta: new Date(AHORA.getTime() - dias * DIA),
    })
    const previa = await suscripcionPrevia(l.tenantId, `pre-otro-medio-${dias}`, 'NEGOCIO', 'authorized')
    const p = doble()

    expect((await a.suscribir(entrada(l), p)).ok).toBe(true)

    expect(p.llamadas.map(([m]) => m)).toEqual(['cancelar', 'crearSuscripcion'])
    expect(p.llamadas[0][1]).toBe(`pre-otro-medio-${dias}`)
    expect(p.crearSuscripcion.mock.calls[0][0].inicio).toBeNull()
    const filas = await suscripciones(l.tenantId)
    expect(filas.find((f) => f.id === previa)).toMatchObject({ estado_mp: 'canceled', cancelada_en: AHORA })
    expect(filas.filter((f) => f.cancelada_en === null)).toHaveLength(1)
  })

  it('si cancelar la previa falla: MP_FALLO, nunca crea, la previa sigue viva', async () => {
    const l = await local('previa-falla', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    const previa = await suscripcionPrevia(l.tenantId, 'pre-previa-falla')
    const p = doble({ falla: { cancelar: true } })
    // Mercado Pago la sigue viendo viva: cancelar falló de verdad.
    p.leerSuscripcion.mockResolvedValue(mp('pre-previa-falla', 'pending'))

    expect(await a.suscribir(entrada(l, { clave: 'BASICO' }), p)).toEqual({ ok: false, error: 'MP_FALLO' })

    expect(p.leerSuscripcion).toHaveBeenCalledWith('pre-previa-falla')
    expect(p.crearSuscripcion).not.toHaveBeenCalled()
    const filas = await suscripciones(l.tenantId)
    expect(filas).toHaveLength(1)
    expect(filas[0]).toMatchObject({ id: previa, cancelada_en: null, estado_mp: 'pending' })
    expect(await planDelLocal(l.tenantId)).toBe(planes.NEGOCIO)
  })

  it('si cancelar falla y tampoco se puede leer la previa: MP_FALLO, nunca crea', async () => {
    const l = await local('previa-sin-lectura', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    const previa = await suscripcionPrevia(l.tenantId, 'pre-previa-sin-lectura')
    const p = doble({ falla: { cancelar: true } })
    p.leerSuscripcion.mockRejectedValue(new ErrorDeMercadoPago(503, 'leer falló'))

    expect(await a.suscribir(entrada(l), p)).toEqual({ ok: false, error: 'MP_FALLO' })

    expect(p.crearSuscripcion).not.toHaveBeenCalled()
    expect((await suscripciones(l.tenantId))[0]).toMatchObject({ id: previa, cancelada_en: null })
  })

  // Ruling del coordinador sobre la Task 8: una previa que Mercado Pago ya
  // canceló (el dueño la abandonó, o la canceló él desde Mercado Pago) puede
  // rechazar un segundo cancel. Sin esto, ese dueño quedaba trabado en
  // MP_FALLO para siempre, sin ningún débito vivo que proteger.
  it('si cancelar falla pero Mercado Pago dice que ya está cancelada: la marca y sigue', async () => {
    const l = await local('previa-ya-cancelada', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    const previa = await suscripcionPrevia(l.tenantId, 'pre-previa-ya-cancelada')
    const p = doble({ falla: { cancelar: true } })
    p.leerSuscripcion.mockResolvedValue(mp('pre-previa-ya-cancelada', 'canceled'))

    const r = await a.suscribir(entrada(l, { clave: 'BASICO' }), p)

    expect(r.ok).toBe(true)
    expect(p.crearSuscripcion).toHaveBeenCalledTimes(1)
    const filas = await suscripciones(l.tenantId)
    expect(filas).toHaveLength(2)
    const vieja = filas.find((f) => f.id === previa)!
    expect(vieja.cancelada_en).toEqual(AHORA)
    expect(vieja.estado_mp).toBe('canceled')
    expect(filas.filter((f) => f.cancelada_en === null)).toHaveLength(1)
  })

  it('si crearSuscripcion falla: MP_FALLO y no queda fila', async () => {
    const l = await local('crear-falla', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    const p = doble({ falla: { crearSuscripcion: true } })

    expect(await a.suscribir(entrada(l), p)).toEqual({ ok: false, error: 'MP_FALLO' })

    expect(await suscripciones(l.tenantId)).toHaveLength(0)
    expect(await planDelLocal(l.tenantId)).toBeNull()
  })

  it('si el INSERT falla después de crear en Mercado Pago: cancela el huérfano y MP_FALLO', async () => {
    // El id que devuelve el doble ya existe en otro local: el INSERT choca con
    // el UNIQUE de mp_preapproval_id después de que Mercado Pago lo creó.
    const otro = await local('huerfano-otro', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    await suscripcionPrevia(otro.tenantId, 'pre-duplicado')
    const l = await local('huerfano', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    const p = doble({ idCreado: 'pre-duplicado' })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      expect(await a.suscribir(entrada(l), p)).toEqual({ ok: false, error: 'MP_FALLO' })
    } finally {
      error.mockRestore()
    }

    expect(p.llamadas.map(([m]) => m)).toEqual(['crearSuscripcion', 'cancelar'])
    expect(p.llamadas[1][1]).toBe('pre-duplicado')
    expect(await suscripciones(l.tenantId)).toHaveLength(0)
    expect(await planDelLocal(l.tenantId)).toBeNull()
  })

  it('si además falla cancelar el huérfano: igual MP_FALLO, y lo deja en el log', async () => {
    const otro = await local('huerfano2-otro', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    await suscripcionPrevia(otro.tenantId, 'pre-duplicado-2')
    const l = await local('huerfano2', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    const p = doble({ idCreado: 'pre-duplicado-2', falla: { cancelar: true } })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      expect(await a.suscribir(entrada(l), p)).toEqual({ ok: false, error: 'MP_FALLO' })
      expect(error.mock.calls.some((c) => String(c[0]).includes('pre-duplicado-2'))).toBe(true)
    } finally {
      error.mockRestore()
    }
  })

  it('payerEmail sin arroba: MAIL_INVALIDO sin llamar a Mercado Pago', async () => {
    const l = await local('mail', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    const p = doble()

    expect(await a.suscribir(entrada(l, { payerEmail: 'duenio.ejemplo.test' }), p)).toEqual({
      ok: false,
      error: 'MAIL_INVALIDO',
    })

    expect(p.llamadas).toEqual([])
    expect(await suscripciones(l.tenantId)).toHaveLength(0)
  })
})

describe('cambiarPlan', () => {
  it('cambia el monto en Mercado Pago y después el plan en la base', async () => {
    const l = await local('cambio', { estado: 'ACTIVO', accesoHasta: new Date(AHORA.getTime() + 20 * DIA) })
    const id = await suscripcionPrevia(l.tenantId, 'pre-cambio', 'NEGOCIO', 'authorized')
    const p = doble()

    expect(await a.cambiarPlan({ tenantId: l.tenantId, clave: 'PROFESIONAL', ahora: AHORA }, p)).toEqual({
      ok: true,
      valor: undefined,
    })

    expect(p.llamadas).toEqual([['cambiarMonto', { id: 'pre-cambio', monto: 79900 }]])
    const [fila] = await suscripciones(l.tenantId)
    expect(fila).toMatchObject({ id, plan_id: planes.PROFESIONAL, monto_en_mp: '79900.00' })
    expect(await planDelLocal(l.tenantId)).toBe(planes.PROFESIONAL)
  })

  // ARA-4: ARCA está desde Negocio. Lo que el local puede hacer sale del
  // `tenants.plan_id` que deja el cambio, así que se lee de la fila y no de lo
  // que se pidió.
  it.each([
    ['BASICO', 'NEGOCIO', false, true],
    ['PROFESIONAL', 'NEGOCIO', true, true],
    ['NEGOCIO', 'PROFESIONAL', true, true],
    ['NEGOCIO', 'BASICO', true, false],
  ] as const)('de %s a %s: ARCA pasa de %s a %s', async (desde, hacia, antes, despues) => {
    const { funcionesDelLocal } = await import('@/lib/planes/funciones')
    const nombre = `arca-${desde}-${hacia}`.toLowerCase()
    const accesoHasta = new Date(AHORA.getTime() + 20 * DIA)
    const l = await local(nombre, { estado: 'ACTIVO', accesoHasta })
    await suscripcionPrevia(l.tenantId, `pre-${nombre}`, desde, 'authorized')
    const tieneArca = async () =>
      (
        await funcionesDelLocal(
          { id: l.tenantId, accesoHasta, planId: await planDelLocal(l.tenantId) },
          new Date('2098-12-01T12:00:00Z'),
        )
      ).tiene('arca')

    expect(await tieneArca()).toBe(antes)
    expect((await a.cambiarPlan({ tenantId: l.tenantId, clave: hacia, ahora: AHORA }, doble())).ok).toBe(true)
    expect(await tieneArca()).toBe(despues)
  })

  it('si Mercado Pago falla: MP_FALLO y la base no cambia', async () => {
    const l = await local('cambio-falla', { estado: 'ACTIVO', accesoHasta: new Date(AHORA.getTime() + 20 * DIA) })
    await suscripcionPrevia(l.tenantId, 'pre-cambio-falla', 'NEGOCIO', 'authorized')
    const p = doble({ falla: { cambiarMonto: true } })

    expect(await a.cambiarPlan({ tenantId: l.tenantId, clave: 'BASICO', ahora: AHORA }, p)).toEqual({
      ok: false,
      error: 'MP_FALLO',
    })

    const [fila] = await suscripciones(l.tenantId)
    expect(fila).toMatchObject({ plan_id: planes.NEGOCIO, monto_en_mp: '44900.00' })
    expect(await planDelLocal(l.tenantId)).toBe(planes.NEGOCIO)
  })

  it('sin suscripción viva: SIN_SUSCRIPCION sin llamar a Mercado Pago', async () => {
    const l = await local('cambio-sin', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    const p = doble()
    expect(await a.cambiarPlan({ tenantId: l.tenantId, clave: 'BASICO', ahora: AHORA }, p)).toEqual({
      ok: false,
      error: 'SIN_SUSCRIPCION',
    })
    expect(p.llamadas).toEqual([])
  })
})

describe('darDeBaja', () => {
  it('cancela en Mercado Pago y después marca cancelada_en', async () => {
    const l = await local('baja', { estado: 'ACTIVO', accesoHasta: new Date(AHORA.getTime() + 20 * DIA) })
    await suscripcionPrevia(l.tenantId, 'pre-baja', 'NEGOCIO', 'authorized')
    const p = doble()

    expect(await a.darDeBaja({ tenantId: l.tenantId }, p)).toEqual({ ok: true, valor: undefined })

    expect(p.llamadas).toEqual([['cancelar', 'pre-baja']])
    const [fila] = await suscripciones(l.tenantId)
    expect(fila.cancelada_en).not.toBeNull()
    expect(fila.estado_mp).toBe('canceled')
  })

  it('si Mercado Pago falla: MP_FALLO y la suscripción sigue viva', async () => {
    const l = await local('baja-falla', { estado: 'ACTIVO', accesoHasta: new Date(AHORA.getTime() + 20 * DIA) })
    await suscripcionPrevia(l.tenantId, 'pre-baja-falla', 'NEGOCIO', 'authorized')
    const p = doble({ falla: { cancelar: true } })

    expect(await a.darDeBaja({ tenantId: l.tenantId }, p)).toEqual({ ok: false, error: 'MP_FALLO' })

    const [fila] = await suscripciones(l.tenantId)
    expect(fila).toMatchObject({ cancelada_en: null, estado_mp: 'authorized' })
  })

  it('sin suscripción: SIN_SUSCRIPCION', async () => {
    const l = await local('baja-sin', { accesoHasta: new Date(AHORA.getTime() + 3 * DIA) })
    const p = doble()
    expect(await a.darDeBaja({ tenantId: l.tenantId }, p)).toEqual({ ok: false, error: 'SIN_SUSCRIPCION' })
    expect(p.llamadas).toEqual([])
  })
})
