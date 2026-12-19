import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant, crearUsuario } from './datos'

/**
 * La tabla `comprobantes` (plan 2 de ARCA): lo que la base sostiene por su
 * cuenta —una sola factura viva por venta, AUTORIZADO sólo con número y CAE,
 * aislamiento por tenant— sin depender de que el código de emisión lo respete.
 */

let owner: Client
let app: Client

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  app = new Client({ connectionString: urlApp() })
  await owner.connect()
  await app.connect()
})

afterAll(async () => {
  await owner.end()
  await app.end()
})

let seq = 0

/** Un tenant con usuario y una venta, armados con el owner. */
async function escenario() {
  const n = `${Date.now()}-${++seq}`
  const tenant = await crearTenant(owner, `comp-${n}`)
  const usuario = await crearUsuario(owner, tenant, `comp-${n}@ejemplo.test`)
  const { rows } = await owner.query(
    `INSERT INTO ventas (id, tenant_id, numero, usuario_id, total)
     VALUES (gen_random_uuid(), $1, 1, $2, 1000) RETURNING id`,
    [tenant, usuario],
  )
  return { tenant, usuario, venta: rows[0].id as string }
}

async function comoApp<T>(tenant: string, fn: () => Promise<T>): Promise<T> {
  await app.query('BEGIN')
  try {
    await app.query(`SELECT set_config('arandano.tenant_id', $1, true)`, [tenant])
    return await fn()
  } finally {
    await app.query('ROLLBACK')
  }
}

function insertar(e: { tenant: string; usuario: string; venta: string }, estado = 'PENDIENTE') {
  return app.query(
    `INSERT INTO comprobantes (id, tenant_id, venta_id, tipo, estado, cuit_emisor, punto_de_venta,
        fecha, importe, receptor_condicion, pedido, pedido_por_id, actualizado_en)
     VALUES (gen_random_uuid(), $1, $2, 'FACTURA', $3, '20123456786', 1,
        current_date, 1000, 'CONSUMIDOR_FINAL', '{}'::jsonb, $4, now())
     RETURNING id`,
    [e.tenant, e.venta, estado, e.usuario],
  )
}

describe('comprobantes', () => {
  it('una venta no tiene dos facturas vivas', async () => {
    const e = await escenario()
    await comoApp(e.tenant, async () => {
      await insertar(e)
      await app.query('SAVEPOINT s')
      await expect(insertar(e)).rejects.toMatchObject({ code: '23505' })
      await app.query('ROLLBACK TO SAVEPOINT s')
    })
  })

  it.each(['RECHAZADO', 'CERRADO_SIN_EMITIR'])('con la primera en %s, la segunda entra', async (estado) => {
    const e = await escenario()
    await comoApp(e.tenant, async () => {
      await insertar(e, estado)
      await expect(insertar(e)).resolves.toBeDefined()
    })
  })

  it('autorizado exige número y CAE', async () => {
    const e = await escenario()
    await comoApp(e.tenant, async () => {
      const { rows } = await insertar(e)
      await app.query('SAVEPOINT s')
      await expect(
        app.query(`UPDATE comprobantes SET estado = 'AUTORIZADO', numero = 5 WHERE id = $1`, [rows[0].id]),
      ).rejects.toMatchObject({ code: '23514' })
      await app.query('ROLLBACK TO SAVEPOINT s')
      await expect(
        app.query(
          `UPDATE comprobantes SET estado = 'AUTORIZADO', numero = 5, cae = '74000000000000',
              cae_vence = current_date WHERE id = $1`,
          [rows[0].id],
        ),
      ).resolves.toBeDefined()
    })
  })

  it('un CUIT que no son 11 dígitos no entra', async () => {
    const e = await escenario()
    await comoApp(e.tenant, async () => {
      await expect(
        app.query(
          `INSERT INTO comprobantes (id, tenant_id, venta_id, tipo, cuit_emisor, punto_de_venta, fecha,
              importe, receptor_condicion, pedido, pedido_por_id, actualizado_en)
           VALUES (gen_random_uuid(), $1, $2, 'FACTURA', '123', 1, current_date, 1,
              'CONSUMIDOR_FINAL', '{}'::jsonb, $3, now())`,
          [e.tenant, e.venta, e.usuario],
        ),
      ).rejects.toMatchObject({ code: '23514' })
    })
  })

  it('un tenant no ve los comprobantes de otro', async () => {
    const a = await escenario()
    const b = await escenario()
    await owner.query(
      `INSERT INTO comprobantes (id, tenant_id, venta_id, tipo, cuit_emisor, punto_de_venta, fecha,
          importe, receptor_condicion, pedido, pedido_por_id, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, 'FACTURA', '20123456786', 1, current_date, 1,
          'CONSUMIDOR_FINAL', '{}'::jsonb, $3, now())`,
      [a.tenant, a.venta, a.usuario],
    )
    await comoApp(b.tenant, async () => {
      const { rows } = await app.query('SELECT id FROM comprobantes WHERE venta_id = $1', [a.venta])
      expect(rows).toHaveLength(0)
    })
    await comoApp(a.tenant, async () => {
      const { rows } = await app.query('SELECT id FROM comprobantes WHERE venta_id = $1', [a.venta])
      expect(rows).toHaveLength(1)
    })
  })

  it('la alícuota de un artículo y el documento de un cliente tienen CHECK', async () => {
    const e = await escenario()
    await comoApp(e.tenant, async () => {
      await app.query('SAVEPOINT s')
      await expect(
        app.query(
          `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, alicuota_iva, actualizado_en)
           VALUES (gen_random_uuid(), $1, 'X1', 'x', 'PRODUCTO', 1, 13, now())`,
          [e.tenant],
        ),
      ).rejects.toMatchObject({ code: '23514' })
      await app.query('ROLLBACK TO SAVEPOINT s')
      await expect(
        app.query(
          `INSERT INTO clientes (id, tenant_id, nombre, documento_tipo, documento_numero, actualizado_en)
           VALUES (gen_random_uuid(), $1, 'x', 'DNI', '12', now())`,
          [e.tenant],
        ),
      ).rejects.toMatchObject({ code: '23514' })
    })
  })
})
