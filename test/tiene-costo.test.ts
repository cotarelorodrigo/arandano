import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { Client } from 'pg'
import { Prisma } from '@/generated/prisma/client'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant } from './datos'

// Import DINÁMICO de todo lo que arrastre lib/db.ts, como en
// test/valuacion.test.ts: el Pool se arma al importarse, leyendo DATABASE_URL.
let ingresarStock: typeof import('@/lib/inventario/stock').ingresarStock
let cargarCosto: typeof import('@/lib/inventario/stock').cargarCosto
let prismaParaTenant: typeof import('@/lib/tenant/prisma').prismaParaTenant
let articulosConCosto: typeof import('@/lib/inventario/tiene-costo').articulosConCosto

const d = (v: string) => new Prisma.Decimal(v)

let owner: Client

async function localNuevo(): Promise<{ tenantId: string; usuarioId: string }> {
  const tenantId = await crearTenant(owner, `tiene-costo-${crypto.randomUUID()}`)
  const { rows } = await owner.query(
    `INSERT INTO users (id, tenant_id, nombre, email, rol, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'Vendedor', $2, 'EMPLEADO', now(), now())
     RETURNING id`,
    [tenantId, `v-${crypto.randomUUID()}@tc.test`],
  )
  return { tenantId, usuarioId: rows[0].id }
}

async function crearArticulo(tenantId: string, nombre: string): Promise<string> {
  const { rows } = await owner.query(
    `INSERT INTO articulos
       (id, tenant_id, sku, nombre, tipo, precio, moneda, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, $2, $3, 'PRODUCTO', 1000.00, 'ARS', 0, now(), now())
     RETURNING id`,
    [tenantId, `SKU-${crypto.randomUUID()}`, nombre],
  )
  return rows[0].id
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ ingresarStock, cargarCosto } = await import('@/lib/inventario/stock'))
  ;({ prismaParaTenant } = await import('@/lib/tenant/prisma'))
  ;({ articulosConCosto } = await import('@/lib/inventario/tiene-costo'))

  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
})

afterAll(async () => {
  await owner.end()
})

describe('articulosConCosto', () => {
  it('trae los que tienen un costo, por ingreso o tardío, y no los que no', async () => {
    const { tenantId, usuarioId } = await localNuevo()
    const porIngreso = await crearArticulo(tenantId, 'Por ingreso')
    const tardio = await crearArticulo(tenantId, 'Tardío')
    const sinCosto = await crearArticulo(tenantId, 'Sin costo')
    await ingresarStock({ tenantId, articuloId: porIngreso, cantidad: d('1'), usuarioId, costoUnitario: d('100') })
    await ingresarStock({ tenantId, articuloId: tardio, cantidad: d('1'), usuarioId })
    await cargarCosto({ tenantId, articuloId: tardio, usuarioId, costoUnitario: d('180'), monedaCosto: 'ARS' })
    // Un ingreso SIN costo no cuenta: hay movimiento, pero no costo.
    await ingresarStock({ tenantId, articuloId: sinCosto, cantidad: d('1'), usuarioId })

    const conCosto = await articulosConCosto(prismaParaTenant(tenantId), [porIngreso, tardio, sinCosto])
    expect([...conCosto].sort()).toEqual([porIngreso, tardio].sort())
  })

  it('un costo 0 cuenta como cargado', async () => {
    const { tenantId, usuarioId } = await localNuevo()
    const a = await crearArticulo(tenantId, 'Regalo')
    await cargarCosto({ tenantId, articuloId: a, usuarioId, costoUnitario: d('0'), monedaCosto: 'ARS' })

    expect(await articulosConCosto(prismaParaTenant(tenantId), [a])).toEqual(new Set([a]))
  })

  it('un costo en USD cuenta aunque el artículo se venda en pesos', async () => {
    const { tenantId, usuarioId } = await localNuevo()
    const a = await crearArticulo(tenantId, 'Importado')
    await cargarCosto({ tenantId, articuloId: a, usuarioId, costoUnitario: d('5'), monedaCosto: 'USD' })

    expect(await articulosConCosto(prismaParaTenant(tenantId), [a])).toEqual(new Set([a]))
  })

  it('sólo devuelve ids de los pedidos', async () => {
    const { tenantId, usuarioId } = await localNuevo()
    const a = await crearArticulo(tenantId, 'A')
    const b = await crearArticulo(tenantId, 'B')
    await ingresarStock({ tenantId, articuloId: a, cantidad: d('1'), usuarioId, costoUnitario: d('100') })
    await ingresarStock({ tenantId, articuloId: b, cantidad: d('1'), usuarioId, costoUnitario: d('200') })

    expect(await articulosConCosto(prismaParaTenant(tenantId), [a])).toEqual(new Set([a]))
  })

  it('con la lista vacía devuelve vacío sin consultar', async () => {
    let consultas = 0
    const db = {
      movimientoStock: {
        findMany: async () => {
          consultas++
          return []
        },
      },
    }
    expect(await articulosConCosto(db, [])).toEqual(new Set())
    expect(consultas).toBe(0)
  })
})

/**
 * El borde de datos del bot (lib/bot/catalogo.ts) dice que ninguna consulta
 * que alcance desde ahí trae el costo. La búsqueda tiene que saber SI un
 * producto tiene costo —para marcarlo `sinCosto`— y lo pregunta con el costo
 * en el `where`, nunca en el `select`. Este test fija esa forma: si alguien
 * vuelve a usar `ultimosCostos` desde la búsqueda, o le agrega el monto al
 * `select` de `articulosConCosto`, el borde vuelve a ser "nadie lo mapea" en
 * vez de "nadie lo lee", y esto falla.
 */
describe('la búsqueda pregunta si hay costo, nunca cuánto', () => {
  const sinComentarios = (archivo: string) =>
    readFileSync(archivo, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')

  for (const archivo of ['lib/ventas/buscar.ts', 'lib/inventario/tiene-costo.ts']) {
    it(`${archivo} no importa ultimo-costo`, () => {
      expect(sinComentarios(archivo)).not.toMatch(/ultimo-costo/)
    })

    it(`${archivo} no selecciona costoUnitario ni monedaCosto`, () => {
      const codigo = sinComentarios(archivo)
      expect(codigo).not.toMatch(/costoUnitario\s*:\s*true/)
      expect(codigo).not.toMatch(/monedaCosto/)
    })
  }

  it('tiene-costo.ts selecciona sólo articuloId', () => {
    const codigo = sinComentarios('lib/inventario/tiene-costo.ts')
    const selects = [...codigo.matchAll(/select:\s*\{([^}]*)\}/g)].map((m) => m[1]!.replace(/\s/g, ''))
    expect(selects.length).toBeGreaterThan(0)
    for (const s of selects) expect(s).toMatch(/^articuloId:true,?$/)
  })
})
