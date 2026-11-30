// El `where` del filtro "Sin costo" contra la base real: es la única forma de
// afirmar QUÉ filas trae (servicio, costo 0, costo en USD, costo tardío), que
// un test sobre la forma del objeto no puede.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Client } from 'pg'
import { Prisma } from '@/generated/prisma/client'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { crearTenant, crearUsuario } from '@/test/datos'

let owner: Client
let tenantId: string
let usuarioId: string
let construirDonde: typeof import('./page').construirDonde
let prismaParaTenant: typeof import('@/lib/tenant/prisma').prismaParaTenant
let cargarCosto: typeof import('@/lib/inventario/stock').cargarCosto
const ids: Record<string, string> = {}

async function articulo(sku: string, tipo: 'PRODUCTO' | 'SERVICIO', desactivado = false) {
  const { rows } = await owner.query(
    `INSERT INTO articulos
       (id, tenant_id, sku, nombre, tipo, precio, moneda, stock, desactivado_en, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, $2, $2, $3, 100, 'ARS', 0, $4, now(), now())
     RETURNING id`,
    [tenantId, sku, tipo, desactivado ? new Date() : null],
  )
  ids[sku] = rows[0].id
}

async function skusDelFiltro(args: { verInactivos?: boolean; tipo?: 'PRODUCTO' | 'SERVICIO' | null } = {}) {
  const prisma = prismaParaTenant(tenantId)
  const filas = await prisma.articulo.findMany({
    where: construirDonde({
      busqueda: '', verInactivos: args.verInactivos ?? false, tipo: args.tipo ?? null, sinCosto: true,
    }),
    select: { sku: true },
  })
  return filas.map((f) => f.sku).sort()
}

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  tenantId = await crearTenant(owner, 'inv-sin-costo')
  usuarioId = await crearUsuario(owner, tenantId, 'inv-sin-costo@ejemplo.test')
  process.env.DATABASE_URL = urlApp()
  ;({ construirDonde } = await import('./page'))
  ;({ prismaParaTenant } = await import('@/lib/tenant/prisma'))
  ;({ cargarCosto } = await import('@/lib/inventario/stock'))

  await articulo('SC-SIN', 'PRODUCTO')
  await articulo('SC-SIN-INACTIVO', 'PRODUCTO', true)
  await articulo('SC-SERVICIO', 'SERVICIO')
  await articulo('SC-CON-COSTO', 'PRODUCTO')
  await articulo('SC-COSTO-CERO', 'PRODUCTO')
  await articulo('SC-COSTO-USD', 'PRODUCTO')
  const cargar = (sku: string, costo: string, monedaCosto: 'ARS' | 'USD') =>
    cargarCosto({
      tenantId, articuloId: ids[sku], usuarioId,
      costoUnitario: new Prisma.Decimal(costo), monedaCosto,
    })
  await cargar('SC-CON-COSTO', '500', 'ARS')
  await cargar('SC-COSTO-CERO', '0', 'ARS')
  await cargar('SC-COSTO-USD', '7', 'USD')
})

afterAll(async () => {
  await owner.end()
})

describe('construirDonde con sinCosto, contra la base', () => {
  it('trae sólo productos sin costo: no servicios ni productos con costo (0 y USD cuentan como cargado)', async () => {
    expect(await skusDelFiltro()).toEqual(['SC-SIN'])
  })

  it('compone con "ver desactivados": entran los desactivados sin costo', async () => {
    expect(await skusDelFiltro({ verInactivos: true })).toEqual(['SC-SIN', 'SC-SIN-INACTIVO'])
  })

  it('con la tab Servicios no trae nada', async () => {
    expect(await skusDelFiltro({ tipo: 'SERVICIO' })).toEqual([])
  })
})
