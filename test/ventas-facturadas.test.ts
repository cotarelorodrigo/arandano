import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { Client } from 'pg'
import { Prisma } from '@/generated/prisma/client'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant, crearUsuario } from './datos'

/**
 * Una venta con factura viva no se corrige ni se anula (plan 2 de ARCA,
 * Task 8). La factura ya dice cuánto y cómo se cobró: corregir los pagos la
 * dejaría mintiendo, y anular sin nota de crédito dejaría en ARCA una venta
 * que en Arándano no existe.
 *
 * Las actions van con la sesión y el permiso fijados por mock: lo que se
 * prueba acá es el motor contra la base y que su error llegue al cartel, no
 * el login (eso lo cubre app/(app)/ventas/acciones.test.ts).
 */

const sesion = vi.hoisted(() => ({ valor: null as unknown }))
vi.mock('@/lib/auth/sesion', () => ({ exigirSesion: async () => sesion.valor }))
vi.mock('@/lib/permisos/guarda', () => ({ exigirPermiso: async () => sesion.valor }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const VENTA_FACTURADA = 'Esta venta ya tiene factura. Para cambiar sus pagos hay que anularla y cobrarla de nuevo.'
const VENTA_FACTURADA_SIN_NC =
  'Esta venta tiene factura ARCA. Anularla tiene que emitir su nota de crédito, y eso todavía no está ' +
  'disponible: por ahora no se puede anular.'

type Acciones = typeof import('@/app/(app)/ventas/acciones')
let anularVenta: typeof import('@/lib/ventas/anular').anularVenta
let reemplazarPagos: typeof import('@/lib/ventas/editar').reemplazarPagos
let crearVenta: typeof import('@/lib/ventas/crear').crearVenta
let ErrorDeVenta: typeof import('@/lib/ventas/errores').ErrorDeVenta
let anular: Acciones['anular']
let corregirPagos: Acciones['corregirPagos']
let guardarDetalle: Acciones['guardarDetalle']

let owner: Client
let tenantId: string
let usuarioId: string
let articuloId: string

const d = (v: string) => new Prisma.Decimal(v)
const INICIAL = { error: null, aviso: null }
const TRANSFERENCIA = [{ medio: 'TRANSFERENCIA' as const, moneda: 'ARS' as const, base: d('1000'), cotizacion: d('1') }]

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ anularVenta } = await import('@/lib/ventas/anular'))
  ;({ reemplazarPagos } = await import('@/lib/ventas/editar'))
  ;({ crearVenta } = await import('@/lib/ventas/crear'))
  ;({ ErrorDeVenta } = await import('@/lib/ventas/errores'))
  ;({ anular, corregirPagos, guardarDetalle } = await import('@/app/(app)/ventas/acciones'))

  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  tenantId = await crearTenant(owner, `ventas-facturadas-${Date.now()}`)
  usuarioId = await crearUsuario(owner, tenantId, 'facturadas@ejemplo.test')
  sesion.valor = {
    tenant: { id: tenantId, nombre: 'Local', estado: 'TRIAL', accesoHasta: null, planId: null, acceso: 'normal' },
    subdominio: 'ventas-facturadas',
    usuario: { id: usuarioId, nombre: 'Dueña', email: 'facturadas@ejemplo.test', rol: 'DUENO' },
  }

  const a = await owner.query(
    `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'FAC-1', 'Funda', 'PRODUCTO', 1000.00, 100, now(), now())
     RETURNING id`,
    [tenantId],
  )
  articuloId = a.rows[0].id
  // Un PRODUCTO sin ningún costo no se vende (ciclo de cargar costo).
  await owner.query(
    `INSERT INTO movimientos_stock
       (id, tenant_id, articulo_id, delta, motivo, costo_unitario, moneda_costo, usuario_id, creado_en)
     VALUES (gen_random_uuid(), $1, $2, 0, 'COSTO', 600.00, 'ARS', $3, now())`,
    [tenantId, articuloId, usuarioId],
  )
})

afterAll(async () => {
  await owner.query(`DELETE FROM comprobantes WHERE tenant_id = $1`, [tenantId])
  await owner.end()
})

/** Una venta de 1000 cobrada en efectivo, por el motor real (con su movimiento de stock). */
async function ventaCobrada(): Promise<string> {
  const v = await crearVenta({
    tenantId,
    usuarioId,
    items: [{ articuloId, cantidad: d('1') }],
    pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
  })
  return v.id
}

// Una AUTORIZADA lleva número y CAE (`comprobantes_autorizado_completo_check`).
const SQL_FACTURA = `INSERT INTO comprobantes (id, tenant_id, venta_id, tipo, estado, cuit_emisor, punto_de_venta,
    numero, cae, cae_vence, fecha, importe, receptor_condicion, pedido, pedido_por_id, actualizado_en)
 VALUES (gen_random_uuid(), $1, $2, 'FACTURA', $3::estado_comprobante, '20111111112', 3,
    CASE WHEN $3 = 'AUTORIZADO' THEN $5::int END,
    CASE WHEN $3 = 'AUTORIZADO' THEN '74000000000001' END,
    CASE WHEN $3 = 'AUTORIZADO' THEN current_date + 10 END,
    current_date, 1000, 'CONSUMIDOR_FINAL', '{}'::jsonb, $4, now())`

let numero = 0
async function facturar(ventaId: string, estado: string, cliente: Client = owner): Promise<void> {
  numero += 1
  await cliente.query(SQL_FACTURA, [tenantId, ventaId, estado, usuarioId, numero])
}

async function foto(ventaId: string) {
  const [venta, pagos, stock, ediciones] = await Promise.all([
    owner.query(`SELECT anulada_en FROM ventas WHERE id = $1`, [ventaId]),
    owner.query(`SELECT medio, monto FROM pagos WHERE venta_id = $1 ORDER BY id`, [ventaId]),
    owner.query(`SELECT stock FROM articulos WHERE id = $1`, [articuloId]),
    owner.query(`SELECT count(*)::int AS n FROM ediciones_venta WHERE venta_id = $1`, [ventaId]),
  ])
  return {
    anuladaEn: venta.rows[0].anulada_en,
    pagos: pagos.rows,
    stock: stock.rows[0].stock,
    ediciones: ediciones.rows[0].n,
  }
}

async function codigoDe(p: Promise<unknown>): Promise<string> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(ErrorDeVenta)
  return (err as InstanceType<typeof ErrorDeVenta>).codigo
}

describe.each(['AUTORIZADO', 'PENDIENTE', 'INDETERMINADO'])('con una factura %s', (estado) => {
  it('corregir los pagos da VENTA_FACTURADA y la venta no cambia', async () => {
    const venta = await ventaCobrada()
    await facturar(venta, estado)
    const antes = await foto(venta)

    const p = reemplazarPagos({ tenantId, ventaId: venta, usuarioId, pagos: TRANSFERENCIA })
    expect(await codigoDe(p)).toBe('VENTA_FACTURADA')
    await expect(reemplazarPagos({ tenantId, ventaId: venta, usuarioId, pagos: TRANSFERENCIA })).rejects.toThrow(
      VENTA_FACTURADA,
    )
    expect(await foto(venta)).toEqual(antes)
  })

  it('anular da VENTA_FACTURADA_SIN_NC y la venta no cambia', async () => {
    const venta = await ventaCobrada()
    await facturar(venta, estado)
    const antes = await foto(venta)

    expect(await codigoDe(anularVenta({ tenantId, ventaId: venta, usuarioId }))).toBe('VENTA_FACTURADA_SIN_NC')
    await expect(anularVenta({ tenantId, ventaId: venta, usuarioId })).rejects.toThrow(VENTA_FACTURADA_SIN_NC)
    expect(await foto(venta)).toEqual(antes)
    expect(antes.anuladaEn).toBeNull()
  })
})

describe.each(['RECHAZADO', 'CERRADO_SIN_EMITIR'])('con una factura %s (no viva)', (estado) => {
  it('corregir los pagos pasa', async () => {
    const venta = await ventaCobrada()
    await facturar(venta, estado)
    await reemplazarPagos({ tenantId, ventaId: venta, usuarioId, pagos: TRANSFERENCIA })
    expect((await foto(venta)).pagos.map((p) => p.medio)).toEqual(['TRANSFERENCIA'])
  })

  it('anular pasa', async () => {
    const venta = await ventaCobrada()
    await facturar(venta, estado)
    await anularVenta({ tenantId, ventaId: venta, usuarioId })
    expect((await foto(venta)).anuladaEn).not.toBeNull()
  })
})

describe('las actions', () => {
  it('anular muestra el cartel de VENTA_FACTURADA_SIN_NC', async () => {
    const venta = await ventaCobrada()
    await facturar(venta, 'AUTORIZADO')
    const datos = new FormData()
    datos.set('ventaId', venta)
    expect(await anular(INICIAL, datos)).toEqual({ error: VENTA_FACTURADA_SIN_NC, aviso: null })
  })

  it('corregir pagos muestra el cartel de VENTA_FACTURADA', async () => {
    const venta = await ventaCobrada()
    await facturar(venta, 'AUTORIZADO')
    const r = await corregirPagos({
      ventaId: venta,
      pagos: [{ medio: 'TRANSFERENCIA', moneda: 'ARS', cubre: 'ARS', base: '1000', cotizacion: '1', planId: null }],
      nota: '',
    })
    expect(r).toEqual({ error: VENTA_FACTURADA, aviso: null })
  })

  // El detalle no es parte de lo que se cobró ni de lo que dice la factura.
  it('guardarDetalle sobre una venta facturada pasa', async () => {
    const venta = await ventaCobrada()
    await facturar(venta, 'AUTORIZADO')
    const r = await guardarDetalle({ ventaId: venta, detalle: 'Retira el martes' })
    expect(r.error).toBeNull()
    const { rows } = await owner.query(`SELECT detalle FROM ventas WHERE id = $1`, [venta])
    expect(rows[0].detalle).toBe('Retira el martes')
  })
})

describe('la carrera con facturarVenta', () => {
  // `facturarVenta` toma el lock de la venta y recién entonces inserta su
  // fila PENDIENTE. Si anular mirara la factura sin ese mismo lock, la
  // leería antes del commit, no vería nada y anularía una venta que en el
  // mismo instante sale facturada. Se imita a `facturarVenta` desde afuera:
  // lock + INSERT sin comitear, y la anulación tiene que esperar y ver la
  // factura recién comiteada.
  it('anular choca con una factura recién creada', async () => {
    const venta = await ventaCobrada()
    const facturador = new Client({ connectionString: urlOwner() })
    await facturador.connect()
    let anulacion: Promise<string> | null = null
    try {
      await facturador.query('BEGIN')
      await facturador.query('SELECT id FROM ventas WHERE id = $1 FOR UPDATE', [venta])
      await facturar(venta, 'PENDIENTE', facturador)

      anulacion = codigoDe(anularVenta({ tenantId, ventaId: venta, usuarioId }))
      await new Promise((r) => setTimeout(r, 200))
      await facturador.query('COMMIT')
    } catch (e) {
      await facturador.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      await facturador.end()
    }

    expect(await anulacion).toBe('VENTA_FACTURADA_SIN_NC')
    expect((await foto(venta)).anuladaEn).toBeNull()
  })
})
