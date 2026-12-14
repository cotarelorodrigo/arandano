import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { Client } from 'pg'
import { Prisma } from '@/generated/prisma/client'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant, crearUsuario } from './datos'
import { ErrorDeVenta } from '@/lib/ventas/errores'
import type { PuertoArca } from '@/lib/facturacion/puerto'

// Una venta con factura no se corrige ni se anula (spec, decisión 10). La
// anulación se bloquea sólo hasta el plan 3, que la reemplaza por la nota de
// crédito.

let reemplazarPagos: typeof import('@/lib/ventas/editar').reemplazarPagos
let anularVenta: typeof import('@/lib/ventas/anular').anularVenta
let cambiarClienteDeVenta: typeof import('@/lib/ventas/cliente').cambiarClienteDeVenta
let facturarVenta: typeof import('@/lib/facturacion/comprobantes').facturarVenta

let owner: Client
let tenant: string
let usuario: string
let articulo: string
let contador = 0

// Sin mandar a anular: anular una venta facturada también está bloqueado
// hasta la nota de crédito (MSJ_ANULAR), y el texto no puede ser un callejón.
const MSJ_CORREGIR =
  'Esta venta ya tiene factura: no se pueden corregir sus pagos. Cuando llegue la nota de crédito, se va a poder anular y cobrar de nuevo.'
const MSJ_ANULAR = 'Esta venta tiene factura. Anular una venta facturada llega con la nota de crédito.'

const PAGO_NUEVO = [
  {
    medio: 'TRANSFERENCIA' as const,
    moneda: 'ARS' as const,
    base: new Prisma.Decimal('1500'),
    cotizacion: new Prisma.Decimal('1'),
  },
]

/** Una venta cobrada en efectivo, con su movimiento de stock, y opcionalmente
 *  una factura en el estado dado. */
async function nuevaVenta(estadoFactura?: string): Promise<string> {
  contador += 1
  const { rows } = await owner.query(
    `INSERT INTO ventas (id, tenant_id, numero, usuario_id, total, creado_en)
     VALUES (gen_random_uuid(), $1, $2, $3, 1500, now()) RETURNING id`,
    [tenant, contador, usuario],
  )
  const venta = rows[0].id as string
  await owner.query(
    `INSERT INTO venta_items (id, tenant_id, venta_id, articulo_id, descripcion, cantidad, precio_unitario)
     VALUES (gen_random_uuid(), $1, $2, $3, 'Funda', 1, 1500)`,
    [tenant, venta, articulo],
  )
  await owner.query(
    `INSERT INTO pagos (id, tenant_id, venta_id, medio, moneda, cubre, monto, cotizacion, creado_en)
     VALUES (gen_random_uuid(), $1, $2, 'EFECTIVO', 'ARS', 'ARS', 1500, 1, now())`,
    [tenant, venta],
  )
  await owner.query(
    `INSERT INTO movimientos_stock (id, tenant_id, articulo_id, delta, motivo, venta_id, usuario_id, creado_en)
     VALUES (gen_random_uuid(), $1, $2, -1, 'VENTA', $3, $4, now())`,
    [tenant, articulo, venta, usuario],
  )
  await owner.query(`UPDATE articulos SET stock = stock - 1 WHERE id = $1`, [articulo])
  if (estadoFactura) {
    const autorizada = estadoFactura === 'AUTORIZADO'
    await owner.query(
      `INSERT INTO comprobantes_fiscales
         (id, tenant_id, venta_id, tipo, estado, cuit_emisor, punto_de_venta, clase, tipo_comprobante,
          fecha, importe, receptor_condicion, entrada, pedido_por_id, numero, cae, cae_vencimiento,
          creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, 'FACTURA', $3, '20123456786', 3, 'C', 11,
               '2026-12-14', 1500, 'CONSUMIDOR_FINAL', '{}'::jsonb, $4, $5, $6, $7, now(), now())`,
      [
        tenant, venta, estadoFactura, usuario,
        autorizada ? 12 : null, autorizada ? '75123456789012' : null, autorizada ? '2026-12-24' : null,
      ],
    )
  }
  return venta
}

async function errorDe(promesa: Promise<unknown>): Promise<unknown> {
  try {
    await promesa
  } catch (e) {
    return e
  }
  throw new Error('se esperaba un error')
}

async function pagosDe(ventaId: string): Promise<string[]> {
  const { rows } = await owner.query(`SELECT medio FROM pagos WHERE venta_id = $1`, [ventaId])
  return rows.map((r) => r.medio)
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ reemplazarPagos } = await import('@/lib/ventas/editar'))
  ;({ anularVenta } = await import('@/lib/ventas/anular'))
  ;({ cambiarClienteDeVenta } = await import('@/lib/ventas/cliente'))
  ;({ facturarVenta } = await import('@/lib/facturacion/comprobantes'))
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  tenant = await crearTenant(owner, 'bloqueos')
  usuario = await crearUsuario(owner, tenant, 'caja@bloqueos.test')
  const { rows } = await owner.query(
    `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'B-1', 'Funda', 'PRODUCTO', 1500, 10, now(), now()) RETURNING id`,
    [tenant],
  )
  articulo = rows[0].id
  await owner.query(
    `INSERT INTO configuraciones_fiscales
       (id, tenant_id, cuit, condicion, punto_de_venta, estado, verificada_en, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, '20123456786', 'MONOTRIBUTO', 3, 'VERIFICADA', now(), now(), now())`,
    [tenant],
  )
})

afterAll(async () => {
  for (const t of [
    'comprobantes_fiscales', 'configuraciones_fiscales', 'ediciones_de_venta', 'pagos_archivados', 'pagos',
    'movimientos_stock', 'venta_items', 'ventas', 'clientes', 'articulos',
  ]) {
    await owner.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [tenant]).catch(() => {})
  }
  await owner.end()
})

describe('corregir pagos', () => {
  for (const estado of ['AUTORIZADO', 'PENDIENTE', 'INDETERMINADO', 'EN_CONFLICTO']) {
    it(`no se corrigen los pagos de una venta facturada (${estado})`, async () => {
      const venta = await nuevaVenta(estado)
      const e = await errorDe(
        reemplazarPagos({ tenantId: tenant, ventaId: venta, usuarioId: usuario, pagos: PAGO_NUEVO }),
      )
      expect(e).toBeInstanceOf(ErrorDeVenta)
      expect((e as ErrorDeVenta).codigo).toBe('VENTA_FACTURADA')
      expect((e as ErrorDeVenta).message).toBe(MSJ_CORREGIR)
      expect(await pagosDe(venta)).toEqual(['EFECTIVO'])
    })
  }

  for (const estado of ['RECHAZADO', 'CERRADO_SIN_EMITIR']) {
    it(`una ${estado} no bloquea`, async () => {
      const venta = await nuevaVenta(estado)
      await reemplazarPagos({ tenantId: tenant, ventaId: venta, usuarioId: usuario, pagos: PAGO_NUEVO })
      expect(await pagosDe(venta)).toEqual(['TRANSFERENCIA'])
    })
  }
})

describe('anular', () => {
  it('no se anula una venta facturada todavía', async () => {
    const venta = await nuevaVenta('AUTORIZADO')
    const antes = await owner.query(`SELECT stock FROM articulos WHERE id = $1`, [articulo])
    const e = await errorDe(anularVenta({ tenantId: tenant, ventaId: venta, usuarioId: usuario }))
    expect(e).toBeInstanceOf(ErrorDeVenta)
    expect((e as ErrorDeVenta).codigo).toBe('VENTA_FACTURADA')
    expect((e as ErrorDeVenta).message).toBe(MSJ_ANULAR)

    const { rows } = await owner.query(`SELECT anulada_en FROM ventas WHERE id = $1`, [venta])
    expect(rows[0].anulada_en).toBeNull()
    const despues = await owner.query(`SELECT stock FROM articulos WHERE id = $1`, [articulo])
    expect(despues.rows[0].stock).toBe(antes.rows[0].stock)
    const { rows: movs } = await owner.query(
      `SELECT count(*)::int AS n FROM movimientos_stock WHERE venta_id = $1 AND motivo = 'ANULACION_VENTA'`,
      [venta],
    )
    expect(movs[0].n).toBe(0)
  })

  it('una venta con la factura rechazada sí se anula', async () => {
    const venta = await nuevaVenta('RECHAZADO')
    await anularVenta({ tenantId: tenant, ventaId: venta, usuarioId: usuario })
    const { rows } = await owner.query(`SELECT anulada_en FROM ventas WHERE id = $1`, [venta])
    expect(rows[0].anulada_en).not.toBeNull()
  })
})

describe('lo que no toca la plata ni lo fiscal sigue permitido', () => {
  // `guardarDetalle` va directo por `prismaParaTenant` desde la action: su
  // caso con factura vive en app/(app)/ventas/acciones.test.ts.
  it('asignarCliente (cambiarClienteDeVenta) funciona con la factura AUTORIZADA', async () => {
    const venta = await nuevaVenta('AUTORIZADO')
    await cambiarClienteDeVenta({
      tenantId: tenant,
      ventaId: venta,
      cliente: { tipo: 'nuevo', nombre: 'Ana', telefono: null, aceptaOfertas: false },
    })
    const { rows } = await owner.query(`SELECT cliente_id FROM ventas WHERE id = $1`, [venta])
    expect(rows[0].cliente_id).not.toBeNull()
  })
})

// Las carreras entre facturar y tocar la venta. Cada una se arma a mano con
// locks de otra conexión, sin sleeps que dependan del reloj: se espera en
// `pg_stat_activity` a que cada lado esté BLOQUEADO y recién entonces se suelta.
describe('facturar vs. corregir pagos / anular', () => {
  const arca: PuertoArca = {
    ultimoAutorizado: vi.fn(async () => 0),
    previsualizar: vi.fn(({ entrada }) => ({
      clase: 'C' as const,
      tipoComprobante: 11,
      fecha: entrada.fecha,
      totalCentavos: entrada.totalCentavos,
    })),
    emitir: vi.fn(async () => ({
      tipo: 'AUTORIZADO' as const,
      numero: 12,
      cae: '75123456789012',
      caeVencimiento: '2026-12-24',
      qr: 'https://www.afip.gob.ar/fe/qr/?p=xyz',
    })),
    conciliar: vi.fn(async () => {
      throw new Error('este test no concilia')
    }),
  }

  const facturar = (ventaId: string) =>
    facturarVenta({
      tenantId: tenant,
      ventaId,
      usuarioId: usuario,
      receptor: { condicion: 'CONSUMIDOR_FINAL' },
      arca,
      ahora: new Date('2026-12-14T15:00:00Z'),
    })

  /** Espera a que haya `n` sesiones bloqueadas en un lock, o a que `listo`
   *  (la promesa que no debería terminar) se resuelva: en ese caso no se
   *  bloqueó, y el test que sigue va a fallar por la razón correcta. */
  async function esperarBloqueadas(n: number, listo: Promise<unknown>): Promise<void> {
    let termino = false
    void listo.then(
      () => (termino = true),
      () => (termino = true),
    )
    for (let i = 0; i < 400 && !termino; i++) {
      const { rows } = await owner.query(
        `SELECT count(DISTINCT pid)::int AS n FROM pg_locks WHERE NOT granted`,
      )
      if (rows[0].n >= n) return
      await new Promise((r) => setTimeout(r, 10))
    }
    if (!termino) throw new Error(`no llegaron a bloquearse ${n} sesiones`)
  }

  // Si un test falla antes de soltar su traba, la conexión se cierra igual
  // (y Postgres hace el rollback): sin esto el resto de la suite queda colgado.
  const trabas: Client[] = []
  afterEach(async () => {
    for (const t of trabas.splice(0)) await t.end().catch(() => {})
  })

  async function conTraba(sql: string): Promise<Client> {
    const traba = new Client({ connectionString: urlOwner() })
    await traba.connect()
    trabas.push(traba)
    await traba.query('BEGIN')
    await traba.query(sql)
    return traba
  }

  async function estadoFinal(venta: string) {
    const { rows } = await owner.query(
      `SELECT (v.anulada_en IS NOT NULL) AS anulada,
              EXISTS (SELECT 1 FROM comprobantes_fiscales c
                       WHERE c.venta_id = v.id AND c.tipo = 'FACTURA'
                         AND c.estado NOT IN ('RECHAZADO', 'CERRADO_SIN_EMITIR')) AS factura_viva
         FROM ventas v WHERE v.id = $1`,
      [venta],
    )
    return rows[0] as { anulada: boolean; factura_viva: boolean }
  }

  it('facturar ya está armando la factura y llega anular: no queda anulada con factura viva', async () => {
    const venta = await nuevaVenta()
    // Facturar toma la venta y queda frenado en el INSERT del comprobante.
    const traba = await conTraba('LOCK TABLE comprobantes_fiscales IN SHARE MODE')
    const facturando = facturar(venta)
    await esperarBloqueadas(1, facturando)
    const anulando = anularVenta({ tenantId: tenant, ventaId: venta, usuarioId: usuario })
    await esperarBloqueadas(2, anulando)
    await traba.query('COMMIT')
    await Promise.allSettled([facturando, anulando])

    const f = await estadoFinal(venta)
    expect(f.anulada && f.factura_viva).toBe(false)
  })

  it('anular ya está en marcha y llega facturar: no emite sobre una venta anulada', async () => {
    const venta = await nuevaVenta()
    // Anular toma la venta y queda frenado en el stock del artículo.
    const traba = await conTraba(`SELECT 1 FROM articulos WHERE id = '${articulo}' FOR UPDATE`)
    const anulando = anularVenta({ tenantId: tenant, ventaId: venta, usuarioId: usuario })
    await esperarBloqueadas(1, anulando)
    const facturando = facturar(venta)
    await esperarBloqueadas(2, facturando)
    await traba.query('COMMIT')
    const [, f] = await Promise.allSettled([anulando, facturando])

    expect(f.status).toBe('rejected')
    expect(((f as PromiseRejectedResult).reason as ErrorDeVenta).codigo).toBe('VENTA_ANULADA')
    const fin = await estadoFinal(venta)
    expect(fin).toEqual({ anulada: true, factura_viva: false })
  })

  it('facturar ya está armando la factura y llega corregir pagos: la factura no queda sobre pagos viejos', async () => {
    const venta = await nuevaVenta()
    const traba = await conTraba('LOCK TABLE comprobantes_fiscales IN SHARE MODE')
    const facturando = facturar(venta)
    await esperarBloqueadas(1, facturando)
    const corrigiendo = reemplazarPagos({
      tenantId: tenant, ventaId: venta, usuarioId: usuario, pagos: PAGO_NUEVO,
    })
    await esperarBloqueadas(2, corrigiendo)
    await traba.query('COMMIT')
    const [, c] = await Promise.allSettled([facturando, corrigiendo])

    // O la corrección se rechazó y los pagos son los que la factura copió, o
    // no hay factura viva. Nunca una factura con pagos que ya no existen.
    expect(c.status).toBe('rejected')
    expect(((c as PromiseRejectedResult).reason as ErrorDeVenta).codigo).toBe('VENTA_FACTURADA')
    expect(await pagosDe(venta)).toEqual(['EFECTIVO'])
    const { rows } = await owner.query(
      `SELECT importe::text AS importe FROM comprobantes_fiscales WHERE venta_id = $1`,
      [venta],
    )
    expect(rows).toEqual([{ importe: '1500.00' }])
  })
})
