import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { crearTenant } from '@/test/datos'

/**
 * Las tres actions de /suscripcion (spec 2026-12-02-suscripcion-mercado-pago,
 * *Suscribirse* y *Cambiar de plan y darse de baja*).
 *
 * La guarda corre DE VERDAD (`exigirDuenioParaSuscripcion`): lo mockeado es lo
 * que ella consulta —el tenant del Host y la sesión de Better Auth—, igual que
 * en lib/auth/sesion-acceso.test.ts. Así "un EMPLEADO choca" y "un dueño
 * suspendido por pago pasa" prueban la action entera y no un doble de la
 * guarda.
 *
 * Las funciones de Task 7 (`suscribir`, `cambiarPlan`, `darDeBaja`) se
 * reemplazan por espías: lo que hacen contra Mercado Pago y la base ya lo
 * prueba lib/suscripcion/administrar.test.ts. Lo que va contra la base de
 * verdad es la lectura de la suscripción viva, que decide el rechazo de la
 * decisión 6 del controller (un local con una `authorized` no se suscribe de
 * nuevo: cambia de plan).
 */

const estado = vi.hoisted(() => ({
  resolucion: null as unknown,
  usuario: null as unknown,
  configurado: true,
}))

vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/lib/tenant/desde-request', () => ({ tenantDelRequest: async () => estado.resolucion }))
vi.mock('@/lib/auth/origen', () => ({ origenDelRequest: async () => 'http://x.test' }))
vi.mock('@/lib/auth/para-tenant', () => ({
  authParaTenant: () => ({
    api: { getSession: async () => (estado.usuario ? { user: estado.usuario } : null) },
  }),
}))

const nav = vi.hoisted(() => ({
  redirect: vi.fn((destino: string) => {
    throw new Error(`REDIRECT:${destino}`)
  }),
  forbidden: vi.fn(() => {
    throw new Error('FORBIDDEN')
  }),
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND')
  }),
}))
vi.mock('next/navigation', () => nav)
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const INIT_POINT = 'https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_id=x'
const administrar = vi.hoisted(() => ({
  suscribir: vi.fn(),
  cambiarPlan: vi.fn(),
  darDeBaja: vi.fn(),
}))
vi.mock('@/lib/suscripcion/administrar', () => administrar)
vi.mock('@/lib/suscripcion/configuracion', () => ({
  configuracionMercadoPago: () =>
    estado.configurado ? { accessToken: 'token-de-prueba', webhookSecret: 'secreto' } : null,
}))
const puerto = vi.hoisted(() => ({ marca: 'puerto-de-prueba' }))
vi.mock('@/lib/suscripcion/mercadopago', () => ({ puertoMercadoPago: () => puerto }))

let acciones: typeof import('./acciones')
let owner: Client
let local: string
const planes: Record<string, string> = {}

const INICIAL = { error: null, aviso: null }
const DIA = 24 * 60 * 60 * 1000

const DUENO = { id: 'u1', name: 'Flor', email: 'flor@ejemplo.test', rol: 'DUENO', desactivadoEn: null }
const EMPLEADO = { id: 'u2', name: 'Juan', email: 'juan@ejemplo.test', rol: 'EMPLEADO', desactivadoEn: null }

type Acceso = 'normal' | 'gracia' | 'suspendido_por_pago'

function resolucion(acceso: Acceso, accesoHasta: Date | null = new Date(Date.now() - 12 * DIA)) {
  return {
    tipo: 'tenant',
    tenant: { id: local, nombre: 'Flor', estado: 'ACTIVO', accesoHasta, planId: null, acceso },
    subdominio: 'susc-acciones',
  }
}

function formulario(campos: Record<string, string>): FormData {
  const f = new FormData()
  for (const [k, v] of Object.entries(campos)) f.set(k, v)
  return f
}

async function suscripcionViva(estadoMp: string) {
  await owner.query(
    `INSERT INTO suscripciones
       (id, tenant_id, plan_id, mp_preapproval_id, estado_mp, monto_en_mp, payer_email)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, 44900, 'flor@ejemplo.test')`,
    [local, planes.NEGOCIO, `pre-${crypto.randomUUID()}`, estadoMp],
  )
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  acciones = await import('./acciones')
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  local = await crearTenant(owner, 'susc-acciones')
  const { rows } = await owner.query('SELECT id, clave FROM planes_comerciales')
  for (const r of rows) planes[r.clave] = r.id
})

beforeEach(async () => {
  estado.resolucion = resolucion('suspendido_por_pago')
  estado.usuario = DUENO
  estado.configurado = true
  for (const f of [...Object.values(administrar), ...Object.values(nav)]) f.mockClear()
  administrar.suscribir.mockResolvedValue({ ok: true, valor: { initPoint: INIT_POINT } })
  administrar.cambiarPlan.mockResolvedValue({ ok: true, valor: undefined })
  administrar.darDeBaja.mockResolvedValue({ ok: true, valor: undefined })
  await owner.query('DELETE FROM suscripciones WHERE tenant_id = $1', [local])
})

afterAll(async () => {
  await owner.query('DELETE FROM suscripciones WHERE tenant_id = $1', [local])
  await owner.query('DELETE FROM tenants WHERE id = $1', [local])
  await owner.end()
})

describe('suscribir', () => {
  const datos = () => formulario({ clave: 'NEGOCIO', payerEmail: 'pagos@ejemplo.test' })

  it('un EMPLEADO choca con 403 y no llega a Mercado Pago', async () => {
    estado.resolucion = resolucion('normal', new Date(Date.now() + 3 * DIA))
    estado.usuario = EMPLEADO
    await expect(acciones.suscribir(INICIAL, datos())).rejects.toThrow('FORBIDDEN')
    expect(administrar.suscribir).not.toHaveBeenCalled()
  })

  it('un DUENO de un local suspendido por pago pasa a suscribir y va al init_point', async () => {
    await expect(acciones.suscribir(INICIAL, datos())).rejects.toThrow(`REDIRECT:${INIT_POINT}`)
    expect(administrar.suscribir).toHaveBeenCalledTimes(1)
    const [args, puertoUsado] = administrar.suscribir.mock.calls[0]
    expect(args).toMatchObject({
      tenantId: local,
      subdominio: 'susc-acciones',
      clave: 'NEGOCIO',
      payerEmail: 'pagos@ejemplo.test',
    })
    expect(args.ahora).toBeInstanceOf(Date)
    expect(puertoUsado).toBe(puerto)
  })

  // La decisión 6 (rechazar con una authorized viva y el acceso al día) se
  // toma en administrar.suscribir, contra la misma lectura con la que cancela
  // la previa (lib/suscripcion/administrar.test.ts). Acá: que la action no la
  // adelanta por su cuenta y que traduce el rechazo.
  it('con una authorized viva y el local suspendido por pago, llega a suscribir (Ruling 14)', async () => {
    await suscripcionViva('authorized')
    await expect(acciones.suscribir(INICIAL, datos())).rejects.toThrow(`REDIRECT:${INIT_POINT}`)
    expect(administrar.suscribir).toHaveBeenCalledTimes(1)
  })

  it('YA_SUSCRIPTO se traduce a "cambiá de plan"', async () => {
    administrar.suscribir.mockResolvedValueOnce({ ok: false, error: 'YA_SUSCRIPTO' })
    const r = await acciones.suscribir(INICIAL, datos())
    expect(r.error).toMatch(/ya tiene una suscripción activa/)
    expect(nav.redirect).not.toHaveBeenCalled()
  })

  it('con una pending abandonada sí sigue: suscribir la reemplaza', async () => {
    await suscripcionViva('pending')
    await expect(acciones.suscribir(INICIAL, datos())).rejects.toThrow('REDIRECT')
    expect(administrar.suscribir).toHaveBeenCalledTimes(1)
  })

  it('una clave que no es un plan no llega a Mercado Pago', async () => {
    const r = await acciones.suscribir(INICIAL, formulario({ clave: 'PREMIUM', payerEmail: 'a@b.test' }))
    expect(r.error).toBe('Elegí un plan.')
    expect(administrar.suscribir).not.toHaveBeenCalled()
  })

  it('sin credenciales de Mercado Pago dice que el cobro no está disponible', async () => {
    estado.configurado = false
    const r = await acciones.suscribir(INICIAL, datos())
    expect(r.error).toBe('El cobro todavía no está disponible.')
    expect(administrar.suscribir).not.toHaveBeenCalled()
  })

  it('un local exento no se suscribe', async () => {
    estado.resolucion = resolucion('normal', null)
    const r = await acciones.suscribir(INICIAL, datos())
    expect(r.error).toBe('Este local no tiene cobro.')
    expect(administrar.suscribir).not.toHaveBeenCalled()
  })

  it('traduce los errores de Task 7 a un mensaje para el dueño', async () => {
    administrar.suscribir.mockResolvedValueOnce({ ok: false, error: 'MAIL_INVALIDO' })
    expect((await acciones.suscribir(INICIAL, datos())).error).toMatch(/mail/)
    administrar.suscribir.mockResolvedValueOnce({ ok: false, error: 'MP_FALLO' })
    expect((await acciones.suscribir(INICIAL, datos())).error).toMatch(/Mercado Pago/)
    expect(nav.redirect).not.toHaveBeenCalled()
  })
})

describe('cambiarDePlan', () => {
  it('un EMPLEADO choca con 403', async () => {
    estado.usuario = EMPLEADO
    await expect(acciones.cambiarDePlan(INICIAL, formulario({ clave: 'BASICO' }))).rejects.toThrow('FORBIDDEN')
    expect(administrar.cambiarPlan).not.toHaveBeenCalled()
  })

  it('un DUENO cambia al plan del formulario', async () => {
    const r = await acciones.cambiarDePlan(INICIAL, formulario({ clave: 'PROFESIONAL' }))
    expect(r.error).toBeNull()
    expect(administrar.cambiarPlan).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: local, clave: 'PROFESIONAL' }),
      puerto,
    )
  })

  it('una clave que no es un plan no llega a Mercado Pago', async () => {
    const r = await acciones.cambiarDePlan(INICIAL, formulario({ clave: 'nada' }))
    expect(r.error).toBe('Elegí un plan.')
    expect(administrar.cambiarPlan).not.toHaveBeenCalled()
  })
})

describe('darDeBaja', () => {
  it('un EMPLEADO choca con 403', async () => {
    estado.usuario = EMPLEADO
    await expect(acciones.darDeBaja()).rejects.toThrow('FORBIDDEN')
    expect(administrar.darDeBaja).not.toHaveBeenCalled()
  })

  it('un DUENO da de baja la suscripción de su local', async () => {
    const r = await acciones.darDeBaja()
    expect(r.error).toBeNull()
    expect(administrar.darDeBaja).toHaveBeenCalledWith({ tenantId: local }, puerto)
  })

  it('si Mercado Pago falla, lo dice', async () => {
    administrar.darDeBaja.mockResolvedValueOnce({ ok: false, error: 'MP_FALLO' })
    expect((await acciones.darDeBaja()).error).toMatch(/Mercado Pago/)
  })
})
