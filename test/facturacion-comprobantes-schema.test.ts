import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Client } from 'pg'
import { urlOwner } from './postgres-efimero'
import { crearTenant, crearUsuario } from './datos'

// La segunda capa de la facturación: lo que la base garantiza aunque la
// aplicación se equivoque. De una factura duplicada o de un AUTORIZADO sin CAE
// no se vuelve con un UPDATE.

let owner: Client
let tenant: string
let usuario: string
let articulo: string
let contador = 0

async function nuevaVenta(): Promise<string> {
  contador += 1
  const { rows } = await owner.query(
    `INSERT INTO ventas (id, tenant_id, numero, usuario_id, total, creado_en)
     VALUES (gen_random_uuid(), $1, $2, $3, 100, now()) RETURNING id`,
    [tenant, contador, usuario],
  )
  return rows[0].id
}

async function insertarComprobante(
  ventaId: string,
  estado: string,
  extra: { cae?: string | null; numero?: number | null; vencimiento?: string | null } = {},
) {
  await owner.query(
    `INSERT INTO comprobantes_fiscales
       (id, tenant_id, venta_id, tipo, estado, cuit_emisor, punto_de_venta, clase,
        tipo_comprobante, numero, cae, cae_vencimiento, fecha, importe,
        receptor_condicion, entrada, pedido_por_id, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, $2, 'FACTURA', $3, '20123456786', 3, 'C',
        11, $4, $5, $6, current_date, 100, 'CONSUMIDOR_FINAL', '{}'::jsonb, $7, now(), now())`,
    [tenant, ventaId, estado, extra.numero ?? null, extra.cae ?? null, extra.vencimiento ?? null, usuario],
  )
}

async function codigoDe(promesa: Promise<unknown>): Promise<string> {
  try {
    await promesa
    return 'OK'
  } catch (e) {
    return (e as { code?: string }).code ?? 'SIN_CODIGO'
  }
}

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  tenant = await crearTenant(owner, 'comprobantes-schema')
  usuario = await crearUsuario(owner, tenant, 'caja@comprobantes-schema.test')
  const { rows } = await owner.query(
    `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'A-1', 'Cable', 'PRODUCTO', 100, 0, now(), now()) RETURNING id`,
    [tenant],
  )
  articulo = rows[0].id
  // El owner de la base saltea RLS, pero el SET deja el test igual de fiel.
  await owner.query(`SELECT set_config('arandano.tenant_id', $1, false)`, [tenant])
})

afterAll(async () => {
  await owner.query(`DELETE FROM comprobantes_fiscales WHERE tenant_id = $1`, [tenant])
  await owner.query(`DELETE FROM ventas WHERE tenant_id = $1`, [tenant])
  await owner.query(`DELETE FROM articulos WHERE tenant_id = $1`, [tenant])
  await owner.query(`DELETE FROM users WHERE tenant_id = $1`, [tenant])
  await owner.query(`DELETE FROM tenants WHERE id = $1`, [tenant])
  await owner.end()
})

describe('comprobantes_fiscales', () => {
  it('una venta no puede tener dos facturas vivas', async () => {
    const v = await nuevaVenta()
    await insertarComprobante(v, 'PENDIENTE')
    expect(await codigoDe(insertarComprobante(v, 'PENDIENTE'))).toBe('23505')
  })

  it('una rechazada no cuenta como viva', async () => {
    const v = await nuevaVenta()
    await insertarComprobante(v, 'RECHAZADO')
    expect(await codigoDe(insertarComprobante(v, 'PENDIENTE'))).toBe('OK')
  })

  it('autorizado sin CAE no entra', async () => {
    const v = await nuevaVenta()
    expect(
      await codigoDe(insertarComprobante(v, 'AUTORIZADO', { numero: 1, cae: null, vencimiento: '2026-12-31' })),
    ).toBe('23514')
  })

  it('autorizado completo entra', async () => {
    const v = await nuevaVenta()
    expect(
      await codigoDe(
        insertarComprobante(v, 'AUTORIZADO', { numero: 1, cae: '70123456789012', vencimiento: '2026-12-31' }),
      ),
    ).toBe('OK')
  })

  it('alícuota de artículo fuera de la lista no entra', async () => {
    expect(await codigoDe(owner.query(`UPDATE articulos SET alicuota_iva = 19 WHERE id = $1`, [articulo]))).toBe('23514')
    expect(await codigoDe(owner.query(`UPDATE articulos SET alicuota_iva = 10.5 WHERE id = $1`, [articulo]))).toBe('OK')
  })

  it('el cliente guarda los datos del receptor', async () => {
    const { rows } = await owner.query(
      `INSERT INTO clientes (id, tenant_id, nombre, cuit, dni, condicion_iva, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'Receptor', '20123456786', NULL, 'RESPONSABLE_INSCRIPTO', now(), now())
       RETURNING condicion_iva`,
      [tenant],
    )
    expect(rows[0].condicion_iva).toBe('RESPONSABLE_INSCRIPTO')
    await owner.query(`DELETE FROM clientes WHERE tenant_id = $1`, [tenant])
  })
})
