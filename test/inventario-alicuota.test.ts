import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Client } from 'pg'
import { Prisma } from '@/generated/prisma/client'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant, crearUsuario } from './datos'

// Import dinámico: lib/db.ts arma su Pool al importarse (ver inventario.test.ts).
let crearArticulo: typeof import('@/lib/inventario/articulos').crearArticulo
let editarArticulo: typeof import('@/lib/inventario/articulos').editarArticulo

const d = (v: string) => new Prisma.Decimal(v)

let owner: Client
let tenantId: string
let usuarioId: string

async function alicuotaDe(id: string): Promise<string | null> {
  const { rows } = await owner.query(`SELECT alicuota_iva FROM articulos WHERE id = $1`, [id])
  return rows[0].alicuota_iva === null ? null : new Prisma.Decimal(rows[0].alicuota_iva).toString()
}

const editar = (id: string, alicuotaIva: string | null) =>
  editarArticulo({
    tenantId, articuloId: id, nombre: 'Artículo', sku: `SKU-${id}`, precio: d('100'),
    categoriaId: null, moneda: 'ARS', alicuotaIva,
  })

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ crearArticulo, editarArticulo } = await import('@/lib/inventario/articulos'))
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  tenantId = await crearTenant(owner, `inv-alicuota-${Date.now()}`)
  usuarioId = await crearUsuario(owner, tenantId, `alicuota-${Date.now()}@inv.test`)
})

afterAll(async () => {
  await owner.end()
})

describe('la alícuota de IVA del artículo', () => {
  it('crear con 10.5 guarda 10.50', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Con IVA reducido', tipo: 'PRODUCTO', precio: d('100'),
      alicuotaIva: '10.5',
    })
    const { rows } = await owner.query(`SELECT alicuota_iva::text AS a FROM articulos WHERE id = $1`, [a.id])
    expect(rows[0].a).toBe('10.50')
  })

  it('crear sin alicuotaIva la deja en null: la del local', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Sin alícuota', tipo: 'PRODUCTO', precio: d('100'),
    })
    expect(await alicuotaDe(a.id)).toBeNull()
  })

  it('crear con una alícuota fuera de la lista falla y no crea nada', async () => {
    await expect(
      crearArticulo({
        tenantId, usuarioId, nombre: 'Alícuota rara', tipo: 'PRODUCTO', precio: d('100'),
        alicuotaIva: '19',
      }),
    ).rejects.toMatchObject({ codigo: 'ALICUOTA_INVALIDA' })
    const { rows } = await owner.query(
      `SELECT 1 FROM articulos WHERE tenant_id = $1 AND nombre = 'Alícuota rara'`, [tenantId],
    )
    expect(rows).toHaveLength(0)
  })

  it('editar con null borra la alícuota', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Para borrar', tipo: 'PRODUCTO', precio: d('100'),
      alicuotaIva: '21',
    })
    expect(await alicuotaDe(a.id)).toBe('21')
    await editar(a.id, null)
    expect(await alicuotaDe(a.id)).toBeNull()
  })

  it('editar con un valor de la lista lo guarda', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Para cambiar', tipo: 'PRODUCTO', precio: d('100'),
    })
    await editar(a.id, '27')
    expect(await alicuotaDe(a.id)).toBe('27')
    await editar(a.id, '0')
    expect(await alicuotaDe(a.id)).toBe('0')
  })

  it('editar con una alícuota fuera de la lista falla y deja la que había', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Para no pisar', tipo: 'PRODUCTO', precio: d('100'),
      alicuotaIva: '5',
    })
    await expect(editar(a.id, '19')).rejects.toMatchObject({ codigo: 'ALICUOTA_INVALIDA' })
    expect(await alicuotaDe(a.id)).toBe('5')
  })
})
