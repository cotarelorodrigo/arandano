import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { crearTenant } from '@/test/datos'
import {
  ErrorDeMercadoPago,
  type CobroMp,
  type PuertoMercadoPago,
  type SuscripcionMp,
} from './puerto'
import { HORAS_DE_ACCESO_PROVISORIO } from './acceso'

/**
 * El procesamiento de las notificaciones de Mercado Pago contra la base
 * efímera, con un doble del puerto (spec 2026-12-02-suscripcion-mercado-pago,
 * *El webhook* y *El acceso es una fecha*).
 *
 * Cada caso usa su propio local. Todos los locales de este archivo vuelven a
 * `acceso_hasta = NULL` en el afterAll: test/suscripcion-schema.test.ts afirma
 * que `hay_locales_con_cobro()` da false con todos exentos.
 */

const AHORA = new Date('2026-12-02T12:00:00.000Z')
const DIA = 24 * 60 * 60 * 1000
const PREFIJO = 'notif-mp-'

let owner: Client
let n: typeof import('./notificacion')
let planNegocio: string

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  process.env.DATABASE_URL = urlApp()
  n = await import('./notificacion')
  const { rows } = await owner.query(`SELECT id FROM planes_comerciales WHERE clave = 'NEGOCIO'`)
  planNegocio = rows[0].id
})

afterAll(async () => {
  await owner.query(`UPDATE tenants SET acceso_hasta = NULL WHERE subdominio LIKE $1`, [`${PREFIJO}%`])
  await owner.end()
})

type Local = { tenantId: string; preapproval: string; suscripcionId: string }

async function local(
  nombre: string,
  e: { accesoHasta: Date | null; canceladaEn?: Date | null; estadoMp?: string },
): Promise<Local> {
  const tenantId = await crearTenant(owner, `${PREFIJO}${nombre}`)
  await owner.query('UPDATE tenants SET acceso_hasta = $1 WHERE id = $2', [e.accesoHasta, tenantId])
  const preapproval = `pre-${nombre}`
  const { rows } = await owner.query(
    `INSERT INTO suscripciones
       (id, tenant_id, plan_id, mp_preapproval_id, estado_mp, monto_en_mp, payer_email, cancelada_en)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, 44900, 'duenio@ejemplo.test', $5)
     RETURNING id`,
    [tenantId, planNegocio, preapproval, e.estadoMp ?? 'pending', e.canceladaEn ?? null],
  )
  return { tenantId, preapproval, suscripcionId: rows[0].id }
}

async function tenant(id: string) {
  const { rows } = await owner.query(
    'SELECT estado, acceso_hasta, plan_id FROM tenants WHERE id = $1',
    [id],
  )
  return rows[0] as { estado: string; acceso_hasta: Date | null; plan_id: string | null }
}

async function cobros(tenantId: string) {
  const { rows } = await owner.query(
    `SELECT mp_authorized_payment_id, mp_payment_id, monto::text AS monto, estado, fecha_debito,
            plan_id, suscripcion_id
       FROM cobros_de_suscripcion WHERE tenant_id = $1`,
    [tenantId],
  )
  return rows
}

async function suscripcion(id: string) {
  const { rows } = await owner.query(
    'SELECT estado_mp, cancelada_en FROM suscripciones WHERE id = $1',
    [id],
  )
  return rows[0] as { estado_mp: string; cancelada_en: Date | null }
}

function doble(e: {
  suscripcion?: Partial<SuscripcionMp>
  cobro?: Partial<CobroMp>
  /** Lo que devuelve la búsqueda de cobros de la suscripción; por defecto, ninguno. */
  buscados?: Partial<CobroMp>[]
}): PuertoMercadoPago & { suscripcion: SuscripcionMp; cobro: CobroMp; buscados: CobroMp[] } {
  const s: SuscripcionMp = {
    id: 'pre-x',
    estado: 'authorized',
    monto: 44900,
    externalReference: null,
    proximoDebito: new Date(AHORA.getTime() + 30 * DIA),
    initPoint: null,
    ...e.suscripcion,
  }
  const c: CobroMp = {
    id: 'cobro-x',
    preapprovalId: s.id,
    monto: 44900,
    fechaDebito: AHORA,
    pagoId: 'pago-x',
    pagoEstado: 'approved',
    ...e.cobro,
  }
  const buscados: CobroMp[] = (e.buscados ?? []).map((b, i) => ({
    ...c,
    id: `buscado-${i}`,
    pagoId: `pago-buscado-${i}`,
    ...b,
  }))
  const puerto = {
    suscripcion: s,
    cobro: c,
    buscados,
    crearSuscripcion: vi.fn(),
    leerSuscripcion: vi.fn(async () => ({ ...puerto.suscripcion })),
    leerCobro: vi.fn(async () => ({ ...puerto.cobro })),
    buscarCobros: vi.fn(async () => puerto.buscados.map((b) => ({ ...b }))),
    cambiarMonto: vi.fn(),
    cancelar: vi.fn(),
  }
  return puerto
}

const notifCobro = (id: string) => ({ tipo: 'subscription_authorized_payment', dataId: id })
const notifPre = (id: string) => ({ tipo: 'subscription_preapproval', dataId: id })

describe('subscription_authorized_payment', () => {
  it('un cobro approved de un local en TRIAL: una fila, acceso hasta el próximo débito, ACTIVO', async () => {
    const l = await local('trial', { accesoHasta: new Date(AHORA.getTime() + 2 * DIA) })
    const proximo = new Date(AHORA.getTime() + 31 * DIA)
    const p = doble({
      suscripcion: { id: l.preapproval, proximoDebito: proximo },
      cobro: { id: 'cobro-trial', preapprovalId: l.preapproval, pagoId: 'pago-trial' },
    })

    expect(await n.procesarNotificacion(notifCobro('cobro-trial'), p, AHORA)).toBe('procesada')

    const filas = await cobros(l.tenantId)
    expect(filas).toHaveLength(1)
    expect(filas[0]).toMatchObject({
      mp_authorized_payment_id: 'cobro-trial',
      mp_payment_id: 'pago-trial',
      monto: '44900.00',
      estado: 'approved',
      plan_id: planNegocio,
      suscripcion_id: l.suscripcionId,
    })
    expect(filas[0].fecha_debito.getTime()).toBe(AHORA.getTime())
    const t = await tenant(l.tenantId)
    expect(t.acceso_hasta?.getTime()).toBe(proximo.getTime())
    expect(t.estado).toBe('ACTIVO')
    expect(t.plan_id).toBe(planNegocio)
  })

  it('el mismo cobro dos veces: una sola fila, y la segunda no mueve acceso_hasta', async () => {
    const l = await local('doble', { accesoHasta: new Date(AHORA.getTime() + 2 * DIA) })
    const primero = new Date(AHORA.getTime() + 40 * DIA)
    const p = doble({
      suscripcion: { id: l.preapproval, proximoDebito: primero },
      cobro: { id: 'cobro-doble', preapprovalId: l.preapproval },
    })
    await n.procesarNotificacion(notifCobro('cobro-doble'), p, AHORA)
    // Si la segunda acreditara, esta fecha más lejana movería acceso_hasta.
    p.suscripcion.proximoDebito = new Date(AHORA.getTime() + 70 * DIA)

    expect(await n.procesarNotificacion(notifCobro('cobro-doble'), p, AHORA)).toBe('procesada')

    expect(await cobros(l.tenantId)).toHaveLength(1)
    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(primero.getTime())
  })

  it('un cobro rejected: sin fila y sin cambios', async () => {
    const hasta = new Date(AHORA.getTime() + 2 * DIA)
    const l = await local('rechazado', { accesoHasta: hasta })
    const p = doble({
      suscripcion: { id: l.preapproval },
      cobro: { id: 'cobro-rechazado', preapprovalId: l.preapproval, pagoEstado: 'rejected' },
    })

    expect(await n.procesarNotificacion(notifCobro('cobro-rechazado'), p, AHORA)).toBe('procesada')

    expect(await cobros(l.tenantId)).toHaveLength(0)
    const t = await tenant(l.tenantId)
    expect(t.acceso_hasta?.getTime()).toBe(hasta.getTime())
    expect(t.estado).toBe('TRIAL')
    expect(t.plan_id).toBeNull()
  })

  it('con un próximo débito anterior al acceso actual, acceso_hasta no retrocede', async () => {
    const hasta = new Date(AHORA.getTime() + 40 * DIA)
    const l = await local('no-retrocede', { accesoHasta: hasta })
    const p = doble({
      suscripcion: { id: l.preapproval, proximoDebito: new Date(AHORA.getTime() + 30 * DIA) },
      cobro: { id: 'cobro-no-retrocede', preapprovalId: l.preapproval },
    })

    await n.procesarNotificacion(notifCobro('cobro-no-retrocede'), p, AHORA)

    expect(await cobros(l.tenantId)).toHaveLength(1)
    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(hasta.getTime())
  })

  it('sin próximo débito, el acceso va a la fecha del cobro más un mes', async () => {
    const l = await local('sin-proximo', { accesoHasta: new Date(AHORA.getTime() - DIA) })
    const p = doble({
      suscripcion: { id: l.preapproval, proximoDebito: null },
      cobro: { id: 'cobro-sin-proximo', preapprovalId: l.preapproval },
    })

    await n.procesarNotificacion(notifCobro('cobro-sin-proximo'), p, AHORA)

    expect((await tenant(l.tenantId)).acceso_hasta?.toISOString()).toBe('2027-01-02T12:00:00.000Z')
  })

  // Revisión final, I2: un next_payment_date que Mercado Pago todavía no
  // corrió (o el viejo de un PreApproval cancelado) no puede dejar sin acreditar
  // un cobro: gana fechaDebito + 1 mes.
  it('con un próximo débito viejo, el acceso va igual a la fecha del cobro más un mes', async () => {
    const l = await local('proximo-viejo', { accesoHasta: new Date(AHORA.getTime() - DIA) })
    const p = doble({
      suscripcion: { id: l.preapproval, proximoDebito: new Date(AHORA.getTime() - DIA) },
      cobro: { id: 'cobro-proximo-viejo', preapprovalId: l.preapproval },
    })

    await n.procesarNotificacion(notifCobro('cobro-proximo-viejo'), p, AHORA)

    expect((await tenant(l.tenantId)).acceso_hasta?.toISOString()).toBe('2027-01-02T12:00:00.000Z')
  })

  // Revisión final, minor 1: si la notificación authorized se perdió, el
  // primer cobro aprobado es la prueba de que está autorizada. Sin esto queda
  // pending para siempre y aplicar-precios nunca le sube el monto.
  it('un cobro aprobado de una suscripción todavía pending la pasa a authorized, sin las 48 h', async () => {
    const l = await local('cobro-sin-authorized', { accesoHasta: new Date(AHORA.getTime() - 12 * DIA) })
    const proximo = new Date(AHORA.getTime() + 40 * DIA)
    const p = doble({
      suscripcion: { id: l.preapproval, proximoDebito: proximo },
      cobro: { id: 'cobro-sin-authorized', preapprovalId: l.preapproval },
    })

    await n.procesarNotificacion(notifCobro('cobro-sin-authorized'), p, AHORA)

    expect((await suscripcion(l.suscripcionId)).estado_mp).toBe('authorized')
    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(proximo.getTime())
  })

  it('un cobro aprobado de una suscripción cancelada no la revive como authorized', async () => {
    const l = await local('cobro-cancelada-pending', {
      accesoHasta: new Date(AHORA.getTime() - DIA),
      canceladaEn: new Date(AHORA.getTime() - 2 * DIA),
      estadoMp: 'pending',
    })
    const p = doble({
      suscripcion: { id: l.preapproval, estado: 'canceled' },
      cobro: { id: 'cobro-cancelada-pending', preapprovalId: l.preapproval },
    })

    await n.procesarNotificacion(notifCobro('cobro-cancelada-pending'), p, AHORA)

    expect((await suscripcion(l.suscripcionId)).estado_mp).toBe('pending')
  })

  it('un local exento sigue exento: acceso_hasta NULL no se toca', async () => {
    const l = await local('exento', { accesoHasta: null })
    const p = doble({
      suscripcion: { id: l.preapproval },
      cobro: { id: 'cobro-exento', preapprovalId: l.preapproval },
    })

    await n.procesarNotificacion(notifCobro('cobro-exento'), p, AHORA)

    expect(await cobros(l.tenantId)).toHaveLength(1)
    expect((await tenant(l.tenantId)).acceso_hasta).toBeNull()
  })

  it('el cobro de una suscripción cancelada en Arándano se acredita igual', async () => {
    const l = await local('cancelada', {
      accesoHasta: new Date(AHORA.getTime() - 3 * DIA),
      canceladaEn: new Date(AHORA.getTime() - 5 * DIA),
      estadoMp: 'canceled',
    })
    const proximo = new Date(AHORA.getTime() + 40 * DIA)
    const p = doble({
      suscripcion: { id: l.preapproval, estado: 'canceled', proximoDebito: proximo },
      cobro: { id: 'cobro-cancelada', preapprovalId: l.preapproval },
    })

    expect(await n.procesarNotificacion(notifCobro('cobro-cancelada'), p, AHORA)).toBe('procesada')

    expect(await cobros(l.tenantId)).toHaveLength(1)
    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(proximo.getTime())
  })

  it('un cobro tardío de la suscripción cancelada acredita, pero no le pisa el plan a la viva', async () => {
    const l = await local('cambio-de-plan', {
      accesoHasta: new Date(AHORA.getTime() - DIA),
      canceladaEn: new Date(AHORA.getTime() - 2 * DIA),
      estadoMp: 'canceled',
    })
    const { rows } = await owner.query(`SELECT id FROM planes_comerciales WHERE clave = 'BASICO'`)
    const planBasico: string = rows[0].id
    // La cancelada era BASICO; la viva, NEGOCIO, y el local ya está en NEGOCIO.
    await owner.query('UPDATE suscripciones SET plan_id = $1 WHERE id = $2', [planBasico, l.suscripcionId])
    await owner.query(
      `INSERT INTO suscripciones
         (id, tenant_id, plan_id, mp_preapproval_id, estado_mp, monto_en_mp, payer_email)
       VALUES (gen_random_uuid(), $1, $2, 'pre-cambio-de-plan-viva', 'authorized', 44900, 'duenio@ejemplo.test')`,
      [l.tenantId, planNegocio],
    )
    await owner.query('UPDATE tenants SET plan_id = $1 WHERE id = $2', [planNegocio, l.tenantId])
    const proximo = new Date(AHORA.getTime() + 40 * DIA)
    const p = doble({
      suscripcion: { id: l.preapproval, estado: 'canceled', proximoDebito: proximo },
      cobro: { id: 'cobro-cambio-de-plan', preapprovalId: l.preapproval },
    })

    expect(await n.procesarNotificacion(notifCobro('cobro-cambio-de-plan'), p, AHORA)).toBe('procesada')

    const filas = await cobros(l.tenantId)
    expect(filas).toHaveLength(1)
    expect(filas[0]).toMatchObject({ plan_id: planBasico, suscripcion_id: l.suscripcionId })
    const t = await tenant(l.tenantId)
    expect(t.acceso_hasta?.getTime()).toBe(proximo.getTime())
    expect(t.plan_id).toBe(planNegocio)
  })

  it('un cobro de un PreApproval que Arándano no creó: ignorada, sin escrituras', async () => {
    const p = doble({ cobro: { id: 'cobro-ajeno', preapprovalId: 'pre-que-no-existe' } })

    expect(await n.procesarNotificacion(notifCobro('cobro-ajeno'), p, AHORA)).toBe('ignorada')

    const { rows } = await owner.query(
      `SELECT 1 FROM cobros_de_suscripcion WHERE mp_authorized_payment_id = 'cobro-ajeno'`,
    )
    expect(rows).toHaveLength(0)
    expect(p.leerSuscripcion).not.toHaveBeenCalled()
  })

  it('dos cobros distintos a la vez: el acceso queda en el máximo de los dos', async () => {
    const l = await local('concurrentes', { accesoHasta: new Date(AHORA.getTime() + DIA) })
    const lejos = new Date(AHORA.getTime() + 60 * DIA)
    const cerca = new Date(AHORA.getTime() + 30 * DIA)
    const a = doble({
      suscripcion: { id: l.preapproval, proximoDebito: lejos },
      cobro: { id: 'cobro-conc-a', preapprovalId: l.preapproval },
    })
    const b = doble({
      suscripcion: { id: l.preapproval, proximoDebito: cerca },
      cobro: { id: 'cobro-conc-b', preapprovalId: l.preapproval },
    })

    await Promise.all([
      n.procesarNotificacion(notifCobro('cobro-conc-a'), a, AHORA),
      n.procesarNotificacion(notifCobro('cobro-conc-b'), b, AHORA),
    ])

    expect(await cobros(l.tenantId)).toHaveLength(2)
    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(lejos.getTime())
  })

  it.each<[string, string, { cobro?: Partial<CobroMp>; suscripcion?: Partial<SuscripcionMp> }]>([
    ['un monto NaN', 'roto-monto', { cobro: { monto: Number.NaN } }],
    ['una fecha de débito inválida', 'roto-fecha', { cobro: { fechaDebito: new Date('x') } }],
    ['un próximo débito inválido', 'roto-proximo', { suscripcion: { proximoDebito: new Date('x') } }],
  ])('con %s tira ErrorDeMercadoPago y no escribe nada', async (_caso, nombre, roto) => {
    const hasta = new Date(AHORA.getTime() + DIA)
    const l = await local(nombre, { accesoHasta: hasta })
    const p = doble({
      suscripcion: { id: l.preapproval, ...roto.suscripcion },
      cobro: { id: `cobro-${nombre}`, preapprovalId: l.preapproval, ...roto.cobro },
    })

    await expect(n.procesarNotificacion(notifCobro(`cobro-${nombre}`), p, AHORA)).rejects.toBeInstanceOf(
      ErrorDeMercadoPago,
    )

    expect(await cobros(l.tenantId)).toHaveLength(0)
    const t = await tenant(l.tenantId)
    expect(t.acceso_hasta?.getTime()).toBe(hasta.getTime())
    expect(t.estado).toBe('TRIAL')
  })
})

describe('subscription_preapproval', () => {
  it('authorized sin cobros y con el acceso vencido hace 12 días: ahora + 48 h', async () => {
    const l = await local('autorizada', { accesoHasta: new Date(AHORA.getTime() - 12 * DIA) })
    const p = doble({ suscripcion: { id: l.preapproval, estado: 'authorized' } })

    expect(await n.procesarNotificacion(notifPre(l.preapproval), p, AHORA)).toBe('procesada')

    expect((await suscripcion(l.suscripcionId)).estado_mp).toBe('authorized')
    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(
      AHORA.getTime() + HORAS_DE_ACCESO_PROVISORIO * 60 * 60 * 1000,
    )
  })

  it('authorized con cobros previos: el acceso no cambia', async () => {
    const hasta = new Date(AHORA.getTime() - 12 * DIA)
    const l = await local('autorizada-con-cobros', { accesoHasta: hasta })
    await owner.query(
      `INSERT INTO cobros_de_suscripcion
         (id, tenant_id, suscripcion_id, plan_id, mp_authorized_payment_id, monto, estado, fecha_debito)
       VALUES (gen_random_uuid(), $1, $2, $3, 'cobro-previo', 44900, 'approved', $4)`,
      [l.tenantId, l.suscripcionId, planNegocio, new Date(AHORA.getTime() - 42 * DIA)],
    )
    const p = doble({ suscripcion: { id: l.preapproval, estado: 'authorized' } })

    await n.procesarNotificacion(notifPre(l.preapproval), p, AHORA)

    expect((await suscripcion(l.suscripcionId)).estado_mp).toBe('authorized')
    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(hasta.getTime())
  })

  // Las 48 h son por el PASO a authorized, no por cada notificación que diga
  // authorized: un cambiarMonto, un reintento de un débito rechazado o un
  // replay de una notificación firmada no pueden comprar otra ventana.
  it('ya authorized, sin cobros y con el acceso vencido: otra notificación no lo extiende', async () => {
    const hasta = new Date(AHORA.getTime() - 12 * DIA)
    const l = await local('ya-autorizada', { accesoHasta: hasta, estadoMp: 'authorized' })
    const p = doble({ suscripcion: { id: l.preapproval, estado: 'authorized' } })

    expect(await n.procesarNotificacion(notifPre(l.preapproval), p, AHORA)).toBe('procesada')

    expect((await suscripcion(l.suscripcionId)).estado_mp).toBe('authorized')
    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(hasta.getTime())
  })

  it('la misma notificación authorized dos veces: la segunda, más tarde, no vuelve a extender', async () => {
    const l = await local('autorizada-dos-veces', { accesoHasta: new Date(AHORA.getTime() - 12 * DIA) })
    const p = doble({ suscripcion: { id: l.preapproval, estado: 'authorized' } })
    await n.procesarNotificacion(notifPre(l.preapproval), p, AHORA)
    const despues = new Date(AHORA.getTime() + 47 * 60 * 60 * 1000)

    await n.procesarNotificacion(notifPre(l.preapproval), p, despues)

    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(
      AHORA.getTime() + HORAS_DE_ACCESO_PROVISORIO * 60 * 60 * 1000,
    )
  })

  // Ruling 13 (revisión final, I4): baja, alta de nuevo y una tarjeta que
  // autoriza pero no paga compraban 48 h + 10 días de gracia en cada vuelta.
  // Las 48 h van una sola vez: no si el local ya tiene una suscripción que
  // terminó sin ningún cobro.
  it('authorized sin cobros, con una suscripción anterior cancelada sin cobros: no extiende', async () => {
    const hasta = new Date(AHORA.getTime() - 12 * DIA)
    const l = await local('vuelta-sin-pagar', {
      accesoHasta: hasta,
      canceladaEn: new Date(AHORA.getTime() - DIA),
      estadoMp: 'canceled',
    })
    await owner.query(
      `INSERT INTO suscripciones
         (id, tenant_id, plan_id, mp_preapproval_id, estado_mp, monto_en_mp, payer_email)
       VALUES (gen_random_uuid(), $1, $2, 'pre-vuelta-sin-pagar-nueva', 'pending', 44900, 'duenio@ejemplo.test')`,
      [l.tenantId, planNegocio],
    )
    const p = doble({ suscripcion: { id: 'pre-vuelta-sin-pagar-nueva', estado: 'authorized' } })

    expect(await n.procesarNotificacion(notifPre('pre-vuelta-sin-pagar-nueva'), p, AHORA)).toBe('procesada')

    const { rows } = await owner.query(
      `SELECT estado_mp FROM suscripciones WHERE mp_preapproval_id = 'pre-vuelta-sin-pagar-nueva'`,
    )
    expect(rows[0].estado_mp).toBe('authorized')
    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(hasta.getTime())
  })

  it('authorized sin cobros, con una suscripción anterior cancelada que SÍ cobró: extiende', async () => {
    const l = await local('vuelta-pagada', {
      accesoHasta: new Date(AHORA.getTime() - 12 * DIA),
      canceladaEn: new Date(AHORA.getTime() - DIA),
      estadoMp: 'canceled',
    })
    await owner.query(
      `INSERT INTO cobros_de_suscripcion
         (id, tenant_id, suscripcion_id, plan_id, mp_authorized_payment_id, monto, estado, fecha_debito)
       VALUES (gen_random_uuid(), $1, $2, $3, 'cobro-vuelta-pagada', 44900, 'approved', $4)`,
      [l.tenantId, l.suscripcionId, planNegocio, new Date(AHORA.getTime() - 42 * DIA)],
    )
    await owner.query(
      `INSERT INTO suscripciones
         (id, tenant_id, plan_id, mp_preapproval_id, estado_mp, monto_en_mp, payer_email)
       VALUES (gen_random_uuid(), $1, $2, 'pre-vuelta-pagada-nueva', 'pending', 44900, 'duenio@ejemplo.test')`,
      [l.tenantId, planNegocio],
    )
    const p = doble({ suscripcion: { id: 'pre-vuelta-pagada-nueva', estado: 'authorized' } })

    await n.procesarNotificacion(notifPre('pre-vuelta-pagada-nueva'), p, AHORA)

    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(
      AHORA.getTime() + HORAS_DE_ACCESO_PROVISORIO * 60 * 60 * 1000,
    )
  })

  // Minor diferido de T6: un authorized tardío de una suscripción que Arándano
  // ya canceló no compra 48 h ni pisa el estado.
  it('authorized tardío de una suscripción ya cancelada en Arándano: ni 48 h ni estado nuevo', async () => {
    const hasta = new Date(AHORA.getTime() - 12 * DIA)
    const l = await local('authorized-tardio', {
      accesoHasta: hasta,
      canceladaEn: new Date(AHORA.getTime() - DIA),
      estadoMp: 'canceled',
    })
    const p = doble({ suscripcion: { id: l.preapproval, estado: 'authorized' } })

    await n.procesarNotificacion(notifPre(l.preapproval), p, AHORA)

    expect((await suscripcion(l.suscripcionId)).estado_mp).toBe('canceled')
    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(hasta.getTime())
  })

  it('canceled: anota estado y cancelada_en, sin tocar el acceso', async () => {
    const hasta = new Date(AHORA.getTime() + 10 * DIA)
    const l = await local('cancela-mp', { accesoHasta: hasta, estadoMp: 'authorized' })
    const p = doble({ suscripcion: { id: l.preapproval, estado: 'canceled' } })

    await n.procesarNotificacion(notifPre(l.preapproval), p, AHORA)

    const s = await suscripcion(l.suscripcionId)
    expect(s.estado_mp).toBe('canceled')
    expect(s.cancelada_en?.getTime()).toBe(AHORA.getTime())
    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(hasta.getTime())
  })

  it('un PreApproval que no está en suscripciones: ignorada, sin escrituras', async () => {
    const p = doble({ suscripcion: { id: 'pre-ajeno', estado: 'authorized' } })

    expect(await n.procesarNotificacion(notifPre('pre-ajeno'), p, AHORA)).toBe('ignorada')

    const { rows } = await owner.query(`SELECT 1 FROM suscripciones WHERE mp_preapproval_id = 'pre-ajeno'`)
    expect(rows).toHaveLength(0)
  })
})

it('cualquier otro tipo: ignorada, sin pedirle nada a Mercado Pago', async () => {
  const p = doble({})
  expect(await n.procesarNotificacion({ tipo: 'payment', dataId: '1' }, p, AHORA)).toBe('ignorada')
  expect(p.leerCobro).not.toHaveBeenCalled()
  expect(p.leerSuscripcion).not.toHaveBeenCalled()
})

/**
 * El webhook de un cobro puede llegar ANTES de que el cobro exista en la API de
 * Mercado Pago: lo vimos en la verificación del 2026-12-03 (dos 404 en GET
 * /authorized_payments/{id}, y Mercado Pago no reintentó en la media hora
 * siguiente). Por eso un cobro no depende de que su notificación se entregue:
 * cada notificación de la suscripción, y la pasada diaria del timer, le piden a
 * Mercado Pago todos los cobros de esa suscripción y acreditan los que falten.
 */
describe('reconciliación de cobros', () => {
  it('la notificación de la suscripción acredita un cobro aprobado cuyo webhook no entró', async () => {
    const l = await local('reconc-trial', { accesoHasta: new Date(AHORA.getTime() + 5 * DIA) })
    await owner.query(`UPDATE tenants SET estado = 'TRIAL' WHERE id = $1`, [l.tenantId])
    const proximo = new Date(AHORA.getTime() + 31 * DIA)
    const p = doble({
      suscripcion: { id: l.preapproval, estado: 'authorized', proximoDebito: proximo },
      buscados: [{ id: 'reconc-1', preapprovalId: l.preapproval, pagoId: 'pago-reconc-1' }],
    })

    expect(await n.procesarNotificacion(notifPre(l.preapproval), p, AHORA)).toBe('procesada')

    expect(p.buscarCobros).toHaveBeenCalledWith(l.preapproval)
    const filas = await cobros(l.tenantId)
    expect(filas).toHaveLength(1)
    expect(filas[0]).toMatchObject({ mp_authorized_payment_id: 'reconc-1', mp_payment_id: 'pago-reconc-1' })
    const t = await tenant(l.tenantId)
    expect(t.estado).toBe('ACTIVO')
    expect(t.acceso_hasta?.getTime()).toBe(proximo.getTime())
  })

  it('un cobro ya acreditado por su webhook no se duplica ni mueve el acceso', async () => {
    const l = await local('reconc-ya', { accesoHasta: new Date(AHORA.getTime() + 2 * DIA) })
    const primero = new Date(AHORA.getTime() + 35 * DIA)
    const p = doble({
      suscripcion: { id: l.preapproval, estado: 'authorized', proximoDebito: primero },
      cobro: { id: 'reconc-ya-1', preapprovalId: l.preapproval },
      buscados: [{ id: 'reconc-ya-1', preapprovalId: l.preapproval }],
    })
    await n.procesarNotificacion(notifCobro('reconc-ya-1'), p, AHORA)
    // Si la reconciliación volviera a acreditar, esta fecha movería el acceso.
    p.suscripcion.proximoDebito = new Date(AHORA.getTime() + 70 * DIA)

    expect(await n.reconciliarCobros(l.preapproval, p)).toBe(0)

    expect(await cobros(l.tenantId)).toHaveLength(1)
    expect((await tenant(l.tenantId)).acceso_hasta?.getTime()).toBe(primero.getTime())
  })

  it('sólo acredita los aprobados, y devuelve cuántos cobros nuevos registró', async () => {
    const l = await local('reconc-mixto', { accesoHasta: new Date(AHORA.getTime() + 2 * DIA) })
    const p = doble({
      suscripcion: { id: l.preapproval, estado: 'authorized' },
      buscados: [
        { id: 'reconc-rech', preapprovalId: l.preapproval, pagoEstado: 'rejected' },
        { id: 'reconc-sin-pago', preapprovalId: l.preapproval, pagoId: null, pagoEstado: null },
        { id: 'reconc-ok', preapprovalId: l.preapproval },
      ],
    })

    expect(await n.reconciliarCobros(l.preapproval, p)).toBe(1)

    const filas = await cobros(l.tenantId)
    expect(filas.map((f) => f.mp_authorized_payment_id)).toEqual(['reconc-ok'])
  })

  it('un cobro roto no frena a los demás, pero la reconciliación igual falla al final', async () => {
    const l = await local('reconc-roto', { accesoHasta: new Date(AHORA.getTime() + 2 * DIA) })
    const p = doble({
      suscripcion: { id: l.preapproval, estado: 'authorized' },
      buscados: [
        { id: 'reconc-roto-1', preapprovalId: l.preapproval, monto: Number.NaN },
        { id: 'reconc-sano-1', preapprovalId: l.preapproval },
      ],
    })

    await expect(n.reconciliarCobros(l.preapproval, p)).rejects.toBeInstanceOf(ErrorDeMercadoPago)

    const filas = await cobros(l.tenantId)
    expect(filas.map((f) => f.mp_authorized_payment_id)).toEqual(['reconc-sano-1'])
  })

  it('un resultado de otra suscripción no se acredita a ésta', async () => {
    const l = await local('reconc-ajeno', { accesoHasta: new Date(AHORA.getTime() + 2 * DIA) })
    const p = doble({
      suscripcion: { id: l.preapproval, estado: 'authorized' },
      buscados: [{ id: 'reconc-de-otro', preapprovalId: 'pre-de-otro-local' }],
    })

    expect(await n.reconciliarCobros(l.preapproval, p)).toBe(0)
    expect(await cobros(l.tenantId)).toHaveLength(0)
  })

  it('un PreApproval que Arándano no creó: 0, sin pedirle cobros a Mercado Pago', async () => {
    const p = doble({ buscados: [{ id: 'reconc-x' }] })
    expect(await n.reconciliarCobros('pre-nadie', p)).toBe(0)
    expect(p.buscarCobros).not.toHaveBeenCalled()
  })

  it('si la búsqueda falla, la notificación de la suscripción falla para que Mercado Pago reintente', async () => {
    const l = await local('reconc-falla', { accesoHasta: new Date(AHORA.getTime() + 2 * DIA) })
    const p = doble({ suscripcion: { id: l.preapproval, estado: 'authorized' } })
    vi.mocked(p.buscarCobros).mockRejectedValueOnce(new ErrorDeMercadoPago(503, 'caído'))

    await expect(n.procesarNotificacion(notifPre(l.preapproval), p, AHORA)).rejects.toBeInstanceOf(
      ErrorDeMercadoPago,
    )
    // El estado de la suscripción ya quedó escrito: el reintento es idempotente.
    expect((await suscripcion(l.suscripcionId)).estado_mp).toBe('authorized')
  })
})
