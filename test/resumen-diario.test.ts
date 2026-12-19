import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { Client } from 'pg'
import { Prisma } from '@/generated/prisma/client'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant, crearUsuario } from './datos'

// Imports dinámicos: lib/db.ts arma su Pool al importarse (ver test/ventas.test.ts).
let crearVenta: typeof import('@/lib/ventas/crear').crearVenta
let anularVenta: typeof import('@/lib/ventas/anular').anularVenta
let cargarCosto: typeof import('@/lib/inventario/stock').cargarCosto
let prismaParaTenant: typeof import('@/lib/tenant/prisma').prismaParaTenant
let metricasDelPeriodo: typeof import('@/lib/dashboard/metricas').metricasDelPeriodo
let m: typeof import('@/lib/notificaciones/resumen-diario')

const d = (v: string) => new Prisma.Decimal(v)
const D = '2026-12-25'
// Mediodía de D en Argentina, y las 23:30 ART del día anterior (= 02:30Z de D).
const MEDIODIA = '2026-12-25T15:00:00Z'
const ANTES = '2026-12-25T02:30:00Z'

let owner: Client
let tenantId: string
let vendedor: string
let articuloId: string

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ crearVenta } = await import('@/lib/ventas/crear'))
  ;({ anularVenta } = await import('@/lib/ventas/anular'))
  ;({ cargarCosto } = await import('@/lib/inventario/stock'))
  ;({ prismaParaTenant } = await import('@/lib/tenant/prisma'))
  ;({ metricasDelPeriodo } = await import('@/lib/dashboard/metricas'))
  m = await import('@/lib/notificaciones/resumen-diario')

  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  tenantId = await crearTenant(owner, `resumen-${Date.now()}`)
  vendedor = await crearUsuario(owner, tenantId, 'duena@resumen.test', 'DUENO')
  const a = await owner.query(
    `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'R-1', 'Cosa', 'PRODUCTO', 1000.00, 1000, now(), now())
     RETURNING id`,
    [tenantId],
  )
  articuloId = a.rows[0].id
  await cargarCosto({ tenantId, articuloId, usuarioId: vendedor, costoUnitario: d('1'), monedaCosto: 'ARS' })
})

afterAll(async () => {
  await owner.end()
})

/** Crea una venta por el camino real y la fecha en `cuando` (crearVenta sella now()). */
async function vender(
  base: string,
  moneda: 'ARS' | 'USD',
  cuando: string,
  cotizacion = '1',
): Promise<string> {
  const { id } = await crearVenta({
    tenantId,
    usuarioId: vendedor,
    items: [{ articuloId, cantidad: d(moneda === 'ARS' ? String(Number(base) / 1000) : '1') }],
    pagos: [{ medio: 'EFECTIVO', moneda, base: d(base), cotizacion: d(cotizacion) }],
  })
  await owner.query(`UPDATE ventas SET creado_en = $2 WHERE id = $1`, [id, cuando])
  return id
}

describe('resumenDelDia', () => {
  let anulable: string

  beforeAll(async () => {
    await vender('2000', 'ARS', MEDIODIA)
    anulable = await vender('3000', 'ARS', MEDIODIA)
    await vender('1', 'USD', MEDIODIA, '1000')
    // 23:30 ART de D−1: pertenece al día anterior.
    await vender('9000', 'ARS', ANTES)
  })

  it('da lo mismo que metricasDelPeriodo para ese día', async () => {
    const prisma = prismaParaTenant(tenantId)
    const r = await m.resumenDelDia(prisma, D)
    const met = await metricasDelPeriodo(prisma, { desde: D, hasta: D })
    expect(r.ars.toString()).toBe(met.cobrado.ars.toString())
    expect(r.usd.toString()).toBe(met.cobrado.usd.toString())
    expect(r.ventas).toBe(met.cobradas)
    expect(r.ventas).toBe(3)
    expect(r.ars.toString()).toBe('5000')
    expect(r.usd.toString()).toBe('1')
  })

  it('una venta del día anterior no entra', async () => {
    const r = await m.resumenDelDia(prismaParaTenant(tenantId), D)
    expect(r.ars.toString()).toBe('5000') // sin los 9000 de las 23:30 de D−1
    const ayer = await m.resumenDelDia(prismaParaTenant(tenantId), '2026-12-24')
    expect(ayer.ars.toString()).toBe('9000')
  })

  it('una venta anulada no suma ni cuenta', async () => {
    const prisma = prismaParaTenant(tenantId)
    const antes = await m.resumenDelDia(prisma, D)
    await anularVenta({ tenantId, ventaId: anulable, usuarioId: vendedor })
    const despues = await m.resumenDelDia(prisma, D)
    expect(despues.ventas).toBe(antes.ventas - 1)
    expect(despues.ars.toString()).toBe(antes.ars.minus(3000).toString())
  })
})

describe('datosDelMail', () => {
  const r = { dia: '2026-12-25', ars: d('1284500'), usd: d('320'), ventas: 23 }

  // El \u00a0 es del Intl de es-AR (formatearPesosRedondos): el mail lleva el mismo espacio fino que la app.
  it('arma fecha, importes y link', () => {
    expect(m.datosDelMail(r, 'flor')).toEqual({
      fecha: 'viernes 25/12',
      ars: '$\u00a01.284.500',
      usd: 'US$ 320',
      ventas: 23,
      url: 'https://flor.arandano.app/ventas?desde=2026-12-25&hasta=2026-12-25',
    })
  })

  it('todo en dólares: ars "$ 0" y usd presente', () => {
    const x = m.datosDelMail({ ...r, ars: d('0') }, 'flor')
    expect(x.ars).toBe('$\u00a00')
    expect(x.usd).toBe('US$ 320')
  })

  it('usd cero → cadena vacía', () => {
    expect(m.datosDelMail({ ...r, usd: d('0') }, 'flor').usd).toBe('')
  })
})

describe('claveDeIdempotencia', () => {
  it('lleva tenant y día, y :prueba:<casilla> en los envíos de prueba', () => {
    expect(m.claveDeIdempotencia('t', '2026-12-25')).toBe('resumen-diario:t:2026-12-25')
    expect(m.claveDeIdempotencia('t', '2026-12-25', 'yo@x.test')).toBe('resumen-diario:t:2026-12-25:prueba:yo@x.test')
  })

  it('la prueba a otra casilla no queda deduplicada por la anterior', () => {
    expect(m.claveDeIdempotencia('t', '2026-12-25', 'mal@x.test')).not.toBe(
      m.claveDeIdempotencia('t', '2026-12-25', 'bien@x.test'),
    )
  })
})

describe('enviarResumen', () => {
  let conVentas: { id: string; subdominio: string }
  let vacio: { id: string; subdominio: string }
  let sinDuenos: { id: string; subdominio: string }
  const dueno = (email: string) => ({ id: expect.any(String), email, name: email.split('@')[0] })

  async function armarLocal(prefijo: string) {
    const sub = `${prefijo}-${Date.now()}`
    return { id: await crearTenant(owner, sub), subdominio: sub }
  }

  beforeAll(async () => {
    conVentas = await armarLocal('rc')
    await crearUsuario(owner, conVentas.id, 'a@rc.test', 'DUENO')
    await crearUsuario(owner, conVentas.id, 'b@rc.test', 'DUENO')
    await crearUsuario(owner, conVentas.id, 'emp@rc.test', 'EMPLEADO')
    const baja = await crearUsuario(owner, conVentas.id, 'baja@rc.test', 'DUENO')
    await owner.query(`UPDATE users SET desactivado_en = now() WHERE id = $1`, [baja])
    const op = await crearUsuario(owner, conVentas.id, 'op@rc.test', 'EMPLEADO')
    const art = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'R-1', 'Cosa', 'PRODUCTO', 1000.00, 100, now(), now()) RETURNING id`,
      [conVentas.id],
    )
    await cargarCosto({ tenantId: conVentas.id, articuloId: art.rows[0].id, usuarioId: op,
      costoUnitario: d('1'), monedaCosto: 'ARS' })
    const { id } = await crearVenta({
      tenantId: conVentas.id, usuarioId: op,
      items: [{ articuloId: art.rows[0].id, cantidad: d('2') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('2000'), cotizacion: d('1') }],
    })
    await owner.query(`UPDATE ventas SET creado_en = $2 WHERE id = $1`, [id, MEDIODIA])

    vacio = await armarLocal('rv')
    await crearUsuario(owner, vacio.id, 'a@rv.test', 'DUENO')

    sinDuenos = await armarLocal('rs')
    const op2 = await crearUsuario(owner, sinDuenos.id, 'emp@rs.test', 'EMPLEADO')
    const art2 = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'R-1', 'Cosa', 'PRODUCTO', 1000.00, 100, now(), now()) RETURNING id`,
      [sinDuenos.id],
    )
    await cargarCosto({ tenantId: sinDuenos.id, articuloId: art2.rows[0].id, usuarioId: op2,
      costoUnitario: d('1'), monedaCosto: 'ARS' })
    const v2 = await crearVenta({
      tenantId: sinDuenos.id, usuarioId: op2,
      items: [{ articuloId: art2.rows[0].id, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })
    await owner.query(`UPDATE ventas SET creado_en = $2 WHERE id = $1`, [v2.id, MEDIODIA])
  })

  it('sin ventas no dispara; con aunqueSeaCero sí', async () => {
    const disparar = vi.fn().mockResolvedValue(undefined)
    expect(await m.enviarResumen(vacio, D, { apiKey: 'k', disparar })).toBe('sin_ventas')
    expect(disparar).not.toHaveBeenCalled()
    expect(await m.enviarResumen(vacio, D, { apiKey: 'k', aunqueSeaCero: true, disparar })).toBe('enviado')
    expect(disparar).toHaveBeenCalledTimes(1)
  })

  it('manda a los DUENO activos y no al EMPLEADO ni al desactivado', async () => {
    const disparar = vi.fn().mockResolvedValue(undefined)
    expect(await m.enviarResumen(conVentas, D, { apiKey: 'k', disparar })).toBe('enviado')
    const [disparo, opciones] = disparar.mock.calls[0]
    expect(disparo.destinatarios).toEqual([dueno('a@rc.test'), dueno('b@rc.test')])
    expect(disparo.workflow).toBe('resumen-diario')
    expect(disparo.tenant).toBe(conVentas.id)
    expect(disparo.idempotencia).toBe(`resumen-diario:${conVentas.id}:${D}`)
    expect(disparo.data).toMatchObject({ ars: '$\u00a02.000', usd: '', ventas: 1 })
    expect(opciones).toEqual({ apiKey: 'k' })
  })

  it('sin dueños activos → sin_duenos y no dispara', async () => {
    const disparar = vi.fn().mockResolvedValue(undefined)
    expect(await m.enviarResumen(sinDuenos, D, { apiKey: 'k', disparar })).toBe('sin_duenos')
    expect(disparar).not.toHaveBeenCalled()
  })

  it('con a: un solo destinatario y clave :prueba', async () => {
    const disparar = vi.fn().mockResolvedValue(undefined)
    await m.enviarResumen(conVentas, D, { apiKey: 'k', a: 'yo@x.test', disparar })
    const [disparo] = disparar.mock.calls[0]
    expect(disparo.destinatarios).toEqual([{ id: 'prueba:yo@x.test', email: 'yo@x.test', name: 'yo@x.test' }])
    expect(disparo.idempotencia).toBe(`resumen-diario:${conVentas.id}:${D}:prueba:yo@x.test`)
  })
})
