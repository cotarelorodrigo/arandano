import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant, crearUsuario } from './datos'
import { ErrorFiscal } from '@/lib/facturacion/errores'
import { ErrorDeVenta } from '@/lib/ventas/errores'
import {
  ErrorDeArca,
  ErrorDeInputFiscal,
  type EntradaFiscal,
  type PuertoArca,
  type ResultadoDeEmision,
} from '@/lib/facturacion/puerto'

// Facturar una venta ya cobrada, reintentar lo que quedó abierto y guardar lo
// que dijo ARCA. Ningún test habla con ARCA: el doble es del PUERTO propio
// (`PuertoArca`), no de `facturas`.

type Modulo = typeof import('@/lib/facturacion/comprobantes')
let facturarVenta: Modulo['facturarVenta']
let reintentarComprobante: Modulo['reintentarComprobante']
let facturaDeLaVenta: Modulo['facturaDeLaVenta']
let hayFacturaQueBloquea: Modulo['hayFacturaQueBloquea']
let ESTADOS_QUE_RETIENEN_LA_VENTA: Modulo['ESTADOS_QUE_RETIENEN_LA_VENTA']
let enTransaccionDeTenant: typeof import('@/lib/tenant/transaccion').enTransaccionDeTenant

let owner: Client
let tenant: string
let ajeno: string
let usuario: string
let articulo: string
let contador = 0

const CUIT = '20123456786'
// 12:00 de Buenos Aires del 14 de diciembre.
const AHORA = new Date('2026-12-14T15:00:00Z')

const AUTORIZADA: ResultadoDeEmision = {
  tipo: 'AUTORIZADO',
  numero: 12,
  cae: '75123456789012',
  caeVencimiento: '2026-12-24',
  qr: 'https://www.afip.gob.ar/fe/qr/?p=xyz',
}

/** Un ARCA de mentira con `vi.fn()`: `previsualizar` contesta lo que mandaría
 *  `emitir` (Factura C con el total de la entrada); el resto, lo que diga cada
 *  test. */
function arcaDoble(): PuertoArca & {
  emitir: ReturnType<typeof vi.fn<PuertoArca['emitir']>>
  conciliar: ReturnType<typeof vi.fn<PuertoArca['conciliar']>>
  previsualizar: ReturnType<typeof vi.fn<PuertoArca['previsualizar']>>
} {
  return {
    ultimoAutorizado: vi.fn(async () => 0),
    previsualizar: vi.fn<PuertoArca['previsualizar']>(({ entrada }) => ({
      clase: 'C',
      tipoComprobante: 11,
      fecha: entrada.fecha,
      totalCentavos: entrada.totalCentavos,
    })),
    emitir: vi.fn<PuertoArca['emitir']>(async () => AUTORIZADA),
    conciliar: vi.fn<PuertoArca['conciliar']>(async () => {
      throw new Error('este test no concilia')
    }),
  }
}

async function nuevaVenta(e: { clienteId?: string; creadoEn?: string } = {}): Promise<string> {
  contador += 1
  const { rows } = await owner.query(
    `INSERT INTO ventas (id, tenant_id, numero, usuario_id, cliente_id, total, creado_en)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, 1500, COALESCE($5::timestamptz, now())) RETURNING id`,
    [tenant, contador, usuario, e.clienteId ?? null, e.creadoEn ?? null],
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
  return venta
}

async function filas(ventaId: string) {
  const { rows } = await owner.query(
    `SELECT id, estado, numero, cae, to_char(cae_vencimiento, 'YYYY-MM-DD') AS cae_vencimiento,
            detalle_error, cuit_emisor, punto_de_venta, clase, tipo_comprobante,
            to_char(fecha, 'YYYY-MM-DD') AS fecha, importe::text AS importe,
            receptor_condicion, receptor_cuit, receptor_dni, entrada, pedido_por_id
       FROM comprobantes_fiscales WHERE venta_id = $1 ORDER BY creado_en`,
    [ventaId],
  )
  return rows
}

async function configurar(e: { estado?: string; cuit?: string; puntoDeVenta?: number } = {}) {
  await owner.query(`DELETE FROM configuraciones_fiscales WHERE tenant_id = $1`, [tenant])
  await owner.query(
    `INSERT INTO configuraciones_fiscales
       (id, tenant_id, cuit, condicion, punto_de_venta, estado, verificada_en, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, $2, 'MONOTRIBUTO', $3, $4, now(), now(), now())`,
    [tenant, e.cuit ?? CUIT, e.puntoDeVenta ?? 3, e.estado ?? 'VERIFICADA'],
  )
}

function facturar(ventaId: string, arca: PuertoArca, receptor = { condicion: 'CONSUMIDOR_FINAL' as const }) {
  return facturarVenta({ tenantId: tenant, ventaId, usuarioId: usuario, receptor, arca, ahora: AHORA })
}

async function errorDe(promesa: Promise<unknown>): Promise<unknown> {
  try {
    await promesa
  } catch (e) {
    return e
  }
  throw new Error('se esperaba un error')
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ facturarVenta, reintentarComprobante, facturaDeLaVenta, hayFacturaQueBloquea, ESTADOS_QUE_RETIENEN_LA_VENTA } =
    await import('@/lib/facturacion/comprobantes'))
  ;({ enTransaccionDeTenant } = await import('@/lib/tenant/transaccion'))
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  tenant = await crearTenant(owner, 'comprobantes')
  ajeno = await crearTenant(owner, 'comprobantes-ajeno')
  usuario = await crearUsuario(owner, tenant, 'caja@comprobantes.test')
  const { rows } = await owner.query(
    `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'F-1', 'Funda', 'PRODUCTO', 1500, 10, now(), now()) RETURNING id`,
    [tenant],
  )
  articulo = rows[0].id
})

beforeEach(async () => {
  await configurar()
})

afterAll(async () => {
  await owner.query(`DELETE FROM comprobantes_fiscales WHERE tenant_id = $1`, [tenant])
  await owner.query(`DELETE FROM pagos WHERE tenant_id = $1`, [tenant])
  await owner.query(`DELETE FROM venta_items WHERE tenant_id = $1`, [tenant])
  await owner.query(`DELETE FROM ventas WHERE tenant_id = $1`, [tenant])
  await owner.query(`DELETE FROM clientes WHERE tenant_id = $1`, [tenant])
  await owner.query(`DELETE FROM articulos WHERE tenant_id = $1`, [tenant])
  await owner.query(`DELETE FROM configuraciones_fiscales WHERE tenant_id = $1`, [tenant])
  await owner.query(`DELETE FROM users WHERE tenant_id = $1`, [tenant])
  await owner.query(`DELETE FROM tenants WHERE id = ANY($1)`, [[tenant, ajeno]])
  await owner.end()
})

describe('facturarVenta', () => {
  it('factura y queda autorizada', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    const r = await facturar(venta, arca)

    expect(r).toMatchObject({
      estado: 'AUTORIZADO',
      clase: 'C',
      puntoDeVenta: 3,
      numero: 12,
      cae: '75123456789012',
      caeVencimiento: '2026-12-24',
      qrUrl: AUTORIZADA.tipo === 'AUTORIZADO' ? AUTORIZADA.qr : null,
      detalleError: null,
    })
    const [fila] = await filas(venta)
    expect(fila).toMatchObject({
      id: r.id,
      estado: 'AUTORIZADO',
      numero: 12,
      cae: '75123456789012',
      cae_vencimiento: '2026-12-24',
      cuit_emisor: CUIT,
      punto_de_venta: 3,
      clase: 'C',
      tipo_comprobante: 11,
      fecha: '2026-12-14',
      importe: '1500.00',
      receptor_condicion: 'CONSUMIDOR_FINAL',
      pedido_por_id: usuario,
    })
    expect(arca.emitir).toHaveBeenCalledTimes(1)
    const pedido = arca.emitir.mock.calls[0][0]
    expect(pedido.clave).toBe(fila.id)
    expect(pedido.cuitRepresentado).toBe('20123456786')
    expect(pedido.entrada.items).toEqual([{ centavos: 150_000, alicuota: null }])
    expect(pedido.entrada.fecha).toBe('2026-12-14')
    expect(fila.entrada).toEqual(pedido.entrada)
  })

  it('factura dos veces la misma venta: devuelve la misma fila', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    // La carrera de verdad: sin esto el primero suele confirmar antes de que el
    // segundo pregunte. Un SHARE sobre la tabla deja leer pero no insertar: el
    // primero toma el lock de la venta y queda esperando en el INSERT, y el
    // segundo espera en el lock de la venta (Task 5: `facturarVenta` la
    // bloquea antes de leer). Al soltar, el segundo ve la factura ya
    // confirmada y la devuelve por el camino "EXISTENTE": ya no llega al
    // índice. El P2002 sigue cubierto por el test de más abajo, que ejercita
    // el índice directo, y por el `catch` de `facturarVenta` como red.
    const traba = new Client({ connectionString: urlOwner() })
    await traba.connect()
    await traba.query('BEGIN')
    await traba.query('LOCK TABLE comprobantes_fiscales IN SHARE MODE')
    const pedidos = Promise.all([facturar(venta, arca), facturar(venta, arca)])
    try {
      for (let i = 0; ; i++) {
        const { rows } = await traba.query(
          `SELECT count(DISTINCT pid)::int AS n FROM pg_locks WHERE NOT granted`,
        )
        if (rows[0].n === 2) break
        if (i > 200) throw new Error('los dos pedidos no quedaron esperando')
        await new Promise((r) => setTimeout(r, 25))
      }
    } catch (err) {
      await traba.end()
      throw err
    }
    await traba.query('COMMIT')
    await traba.end()
    const [a, b] = await pedidos
    expect(a.id).toBe(b.id)
    expect(await filas(venta)).toHaveLength(1)
    // Emite sólo el que creó la fila.
    expect(arca.emitir).toHaveBeenCalledTimes(1)

    // Ya autorizada: un tercer pedido la devuelve sin llamar a ARCA.
    const c = await facturar(venta, arca)
    expect(c).toMatchObject({ id: a.id, estado: 'AUTORIZADO' })
    expect(arca.emitir.mock.calls.length).toBeLessThanOrEqual(1)
  })

  // La carrera de arriba depende de que Prisma reporte la violación del índice
  // PARCIAL como P2002 (con el adapter de pg no es obvio): si cambiara, el que
  // pierde lanzaría en vez de devolver la del otro.
  it('el índice de factura viva llega como P2002', async () => {
    const venta = await nuevaVenta()
    const r = await facturar(venta, arcaDoble())
    const { Prisma } = await import('@/generated/prisma/client')
    const e = await errorDe(
      enTransaccionDeTenant(tenant, (tx) =>
        tx.comprobanteFiscal.create({
          data: {
            tenantId: tenant, ventaId: venta, tipo: 'FACTURA', estado: 'PENDIENTE', cuitEmisor: CUIT,
            puntoDeVenta: 3, clase: 'C', tipoComprobante: 11, fecha: new Date('2026-12-14'),
            importe: 1500, receptorCondicion: 'CONSUMIDOR_FINAL', entrada: {}, pedidoPorId: usuario,
          },
        }),
      ),
    )
    expect(e).toBeInstanceOf(Prisma.PrismaClientKnownRequestError)
    expect((e as { code: string }).code).toBe('P2002')
    expect(r.estado).toBe('AUTORIZADO')
  })

  it('sin verificar no factura', async () => {
    await configurar({ estado: 'SIN_VERIFICAR' })
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    const e = await errorDe(facturar(venta, arca))
    expect(e).toBeInstanceOf(ErrorFiscal)
    expect((e as ErrorFiscal).codigo).toBe('DELEGACION_FALTA')
    expect(await filas(venta)).toHaveLength(0)
    expect(arca.emitir).not.toHaveBeenCalled()
  })

  it('sin configuración no factura', async () => {
    await owner.query(`DELETE FROM configuraciones_fiscales WHERE tenant_id = $1`, [tenant])
    const venta = await nuevaVenta()
    const e = await errorDe(facturar(venta, arcaDoble()))
    expect((e as ErrorFiscal).codigo).toBe('SIN_CONFIGURAR')
  })

  it('venta inexistente o anulada no se factura', async () => {
    const arca = arcaDoble()
    const e1 = await errorDe(facturar('00000000-0000-7000-8000-000000000000', arca))
    expect(e1).toBeInstanceOf(ErrorDeVenta)
    expect((e1 as ErrorDeVenta).codigo).toBe('VENTA_INEXISTENTE')

    const venta = await nuevaVenta()
    await owner.query(`UPDATE ventas SET anulada_en = now(), anulada_por_id = $2 WHERE id = $1`, [venta, usuario])
    const e2 = await errorDe(facturar(venta, arca))
    expect((e2 as ErrorDeVenta).codigo).toBe('VENTA_ANULADA')
    expect(await filas(venta)).toHaveLength(0)
  })

  it('ARCA no responde: queda pendiente y no lanza', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    arca.emitir.mockRejectedValue(new ErrorDeArca('NO_RESPONDE', 'timeout'))
    const r = await facturar(venta, arca)
    expect(r).toMatchObject({ estado: 'PENDIENTE', detalleError: 'ARCA no respondió' })
    const { rows } = await owner.query(`SELECT estado FROM configuraciones_fiscales WHERE tenant_id = $1`, [tenant])
    expect(rows[0].estado).toBe('VERIFICADA')
  })

  it('delegación revocada: pendiente y el local vuelve a sin verificar', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    arca.emitir.mockRejectedValue(new ErrorDeArca('NO_AUTORIZADO', 'no autorizado'))
    const r = await facturar(venta, arca)
    const texto = 'ARCA no nos deja facturar por este CUIT: revisá la delegación en /facturacion'
    expect(r).toMatchObject({ estado: 'PENDIENTE', detalleError: texto })
    const { rows } = await owner.query(
      `SELECT estado, verificada_en, ultimo_error FROM configuraciones_fiscales WHERE tenant_id = $1`,
      [tenant],
    )
    expect(rows[0]).toMatchObject({ estado: 'SIN_VERIFICAR', verificada_en: null, ultimo_error: texto })
  })

  it('un error de input al emitir: rechazada, se puede volver a facturar', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    arca.emitir.mockRejectedValue(
      new ErrorDeInputFiscal('FALTA_IDENTIFICAR', 'Desde $ 10.000.000 ARCA pide identificar al consumidor final: cargá su DNI o CUIT.'),
    )
    const r = await facturar(venta, arca)
    expect(r).toMatchObject({
      estado: 'RECHAZADO',
      detalleError: 'Desde $ 10.000.000 ARCA pide identificar al consumidor final: cargá su DNI o CUIT.',
    })
  })

  it('rechazo: queda rechazada y se puede volver a facturar con otra clave', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    arca.emitir.mockResolvedValueOnce({ tipo: 'RECHAZADO', numero: null, motivos: ['El DNI no es válido', 'Otro motivo'] })
    const r1 = await facturar(venta, arca)
    expect(r1).toMatchObject({ estado: 'RECHAZADO', detalleError: 'El DNI no es válido · Otro motivo' })

    const r2 = await facturar(venta, arca)
    expect(r2.id).not.toBe(r1.id)
    expect(r2.estado).toBe('AUTORIZADO')
    expect(arca.emitir.mock.calls[1][0].clave).toBe(r2.id)
    expect(await filas(venta)).toHaveLength(2)
  })

  it('superado directo de emitir: cerrada sin emitir', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    arca.emitir.mockResolvedValue({ tipo: 'INDETERMINADO', numero: 12, consulta: 'SUPERADO' })
    const r = await facturar(venta, arca)
    expect(r.estado).toBe('CERRADO_SIN_EMITIR')
  })

  it('identificar al receptor lo guarda en el cliente', async () => {
    const { rows } = await owner.query(
      `INSERT INTO clientes (id, tenant_id, nombre, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'Ana', now(), now()) RETURNING id`,
      [tenant],
    )
    const cliente = rows[0].id
    const venta = await nuevaVenta({ clienteId: cliente })
    const arca = arcaDoble()
    await facturarVenta({
      tenantId: tenant,
      ventaId: venta,
      usuarioId: usuario,
      receptor: { condicion: 'CONSUMIDOR_FINAL', dni: '30123456' },
      arca,
      ahora: AHORA,
    })
    const c = await owner.query(`SELECT dni, cuit, condicion_iva FROM clientes WHERE id = $1`, [cliente])
    expect(c.rows[0]).toEqual({ dni: '30123456', cuit: null, condicion_iva: 'CONSUMIDOR_FINAL' })
    const [fila] = await filas(venta)
    expect(fila).toMatchObject({ receptor_dni: '30123456', receptor_cuit: null })
    expect(arca.emitir.mock.calls[0][0].entrada.receptor).toEqual({ condicion: 'CONSUMIDOR_FINAL', dni: '30123456' })
  })

  it('receptor inválido no factura', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    const sinCuit = await errorDe(
      facturarVenta({
        tenantId: tenant, ventaId: venta, usuarioId: usuario, arca, ahora: AHORA,
        receptor: { condicion: 'RESPONSABLE_INSCRIPTO' },
      }),
    )
    expect((sinCuit as ErrorFiscal).codigo).toBe('RECEPTOR_INVALIDO')
    const dniCorto = await errorDe(
      facturarVenta({
        tenantId: tenant, ventaId: venta, usuarioId: usuario, arca, ahora: AHORA,
        receptor: { condicion: 'CONSUMIDOR_FINAL', dni: '123' },
      }),
    )
    expect((dniCorto as ErrorFiscal).codigo).toBe('RECEPTOR_INVALIDO')
    const cuitMalo = await errorDe(
      facturarVenta({
        tenantId: tenant, ventaId: venta, usuarioId: usuario, arca, ahora: AHORA,
        receptor: { condicion: 'MONOTRIBUTO', cuit: '20123456780' },
      }),
    )
    expect((cuitMalo as ErrorFiscal).codigo).toBe('CUIT_INVALIDO')
    expect(await filas(venta)).toHaveLength(0)
  })

  it('el importe que no cierra no emite', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    arca.previsualizar.mockImplementation(({ entrada }) => ({
      clase: 'C',
      tipoComprobante: 11,
      fecha: entrada.fecha,
      totalCentavos: entrada.totalCentavos + 1,
    }))
    const e = await errorDe(facturar(venta, arca))
    expect(e).toBeInstanceOf(ErrorFiscal)
    expect((e as ErrorFiscal).codigo).toBe('IMPORTE_NO_CIERRA')
    expect(await filas(venta)).toHaveLength(0)
    expect(arca.emitir).not.toHaveBeenCalled()
  })

  it('un error de input en la previa se relanza tal cual y no crea fila', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    arca.previsualizar.mockImplementation(() => {
      throw new ErrorDeInputFiscal('OTRO', 'falta la alícuota')
    })
    const e = await errorDe(facturar(venta, arca))
    expect(e).toBeInstanceOf(ErrorDeInputFiscal)
    expect(await filas(venta)).toHaveLength(0)
  })

  // M4 de la review final: pedir de nuevo la factura de una venta que ya la
  // tiene devuelve la que hay, aunque la delegación se haya caído en el medio.
  // Si se validara la configuración primero, el re-envío del cobro (doble
  // click, F5) diría "falta verificar" sobre una venta que SÍ está facturada.
  it('una venta ya facturada devuelve su factura aunque la configuración ya no esté verificada', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    const r1 = await facturar(venta, arca)
    await configurar({ estado: 'SIN_VERIFICAR' })
    const r2 = await facturar(venta, arca)
    expect(r2).toMatchObject({ id: r1.id, estado: 'AUTORIZADO' })
    await owner.query(`DELETE FROM configuraciones_fiscales WHERE tenant_id = $1`, [tenant])
    const r3 = await facturar(venta, arca)
    expect(r3.id).toBe(r1.id)
    expect(arca.emitir).toHaveBeenCalledTimes(1)
  })

  // M9 de la review final (spec, decisión 6): con servicios, el período es el
  // día de la VENTA —el servicio se prestó y se cobró ese día—, y el
  // comprobante lleva la fecha de hoy. Facturar desde el detalle días después
  // no puede declarar el servicio como prestado hoy.
  it('la entrada lleva el día de Buenos Aires de la venta, aparte de la fecha del comprobante', async () => {
    // 23:30 del 10 en Buenos Aires: en UTC ya es el 11.
    const venta = await nuevaVenta({ creadoEn: '2026-12-11T02:30:00Z' })
    const arca = arcaDoble()
    await facturar(venta, arca)
    const pedido = arca.emitir.mock.calls[0][0]
    expect(pedido.entrada.fecha).toBe('2026-12-14')
    expect(pedido.entrada.fechaDeLaVenta).toBe('2026-12-10')
  })
})

describe('reintentarComprobante', () => {
  async function pendiente(arca: PuertoArca & { emitir: ReturnType<typeof vi.fn<PuertoArca['emitir']>> }) {
    const venta = await nuevaVenta()
    arca.emitir.mockRejectedValueOnce(new ErrorDeArca('NO_RESPONDE', 'timeout'))
    const r = await facturar(venta, arca)
    expect(r.estado).toBe('PENDIENTE')
    arca.emitir.mockClear()
    return { venta, id: r.id }
  }

  it('indeterminado se reintenta conciliando primero', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    arca.emitir.mockResolvedValueOnce({ tipo: 'INDETERMINADO', numero: 12, consulta: 'FALLO' })
    const r1 = await facturar(venta, arca)
    expect(r1).toMatchObject({ estado: 'INDETERMINADO', detalleError: null })

    arca.conciliar.mockResolvedValueOnce({ tipo: 'INDETERMINADO', numero: 12, consulta: 'VACIO' })
    arca.emitir.mockResolvedValueOnce(AUTORIZADA)
    const r2 = await reintentarComprobante({ tenantId: tenant, comprobanteId: r1.id, arca })
    expect(r2).toMatchObject({ id: r1.id, estado: 'AUTORIZADO', numero: 12 })
    expect(arca.conciliar).toHaveBeenCalledWith({ clave: r1.id, cuitRepresentado: CUIT })
    const conciliado = arca.conciliar.mock.invocationCallOrder[0]
    const reemitido = arca.emitir.mock.invocationCallOrder[1]
    expect(conciliado).toBeLessThan(reemitido)
    expect(arca.emitir.mock.calls[1][0].clave).toBe(r1.id)
  })

  it('indeterminado con detalle: incompleto y bloqueado lo dicen', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    arca.emitir.mockResolvedValueOnce({ tipo: 'INDETERMINADO', numero: 12, consulta: 'INCOMPLETO' })
    const r1 = await facturar(venta, arca)
    expect(r1).toMatchObject({
      estado: 'INDETERMINADO',
      detalleError: 'ARCA tiene un comprobante en ese número pero no alcanza para saber si es este',
    })
    arca.conciliar.mockResolvedValueOnce({ tipo: 'INDETERMINADO', numero: 12, consulta: 'BLOQUEADO' })
    const r2 = await reintentarComprobante({ tenantId: tenant, comprobanteId: r1.id, arca })
    expect(r2).toMatchObject({
      estado: 'INDETERMINADO',
      detalleError: 'Otra factura de este local espera resolverse; reintentá esa primero',
    })
    expect(arca.emitir).toHaveBeenCalledTimes(1)
  })

  it('superseded cierra sin emitir', async () => {
    const arca = arcaDoble()
    const { id } = await pendiente(arca)
    arca.conciliar.mockResolvedValueOnce({ tipo: 'INDETERMINADO', numero: 12, consulta: 'SUPERADO' })
    const r = await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    expect(r.estado).toBe('CERRADO_SIN_EMITIR')
    expect(arca.emitir).not.toHaveBeenCalled()
  })

  it('pendiente sin reserva emite con la misma clave', async () => {
    const arca = arcaDoble()
    const { id } = await pendiente(arca)
    arca.conciliar.mockRejectedValueOnce(new ErrorDeInputFiscal('SIN_RESERVA', 'no hay reserva'))
    const r = await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    expect(r.estado).toBe('AUTORIZADO')
    expect(arca.emitir).toHaveBeenCalledTimes(1)
    expect(arca.emitir.mock.calls[0][0].clave).toBe(id)
  })

  it('fuera de la ventana después de confirmar vacío: cerrada', async () => {
    const arca = arcaDoble()
    const { id } = await pendiente(arca)
    arca.conciliar.mockResolvedValueOnce({ tipo: 'INDETERMINADO', numero: null, consulta: 'VACIO' })
    arca.emitir.mockRejectedValueOnce(new ErrorDeInputFiscal('FECHA_FUERA_DE_VENTANA', 'fuera de ventana'))
    const r = await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    expect(r.estado).toBe('CERRADO_SIN_EMITIR')
  })

  // Review de Task 4: con VACIO la librería ya tiene una reserva de esta
  // clave. Si `emitir` la rechaza por input (p. ej. ARCA_INPUT_IDEMPOTENCY_MISMATCH
  // → OTRO) y la fila pasara a RECHAZADO, esa reserva abierta bloquearía toda
  // factura siguiente del punto de venta sin que nada en la pantalla pueda
  // resolverla. Queda reintentable. Misma regla con SIN_RESERVA: una sola en
  // el reintento.
  it('un error de input al reemitir no cierra la fila: queda como estaba', async () => {
    const arca = arcaDoble()
    const { id } = await pendiente(arca)
    arca.conciliar.mockResolvedValueOnce({ tipo: 'INDETERMINADO', numero: null, consulta: 'VACIO' })
    arca.emitir.mockRejectedValueOnce(new ErrorDeInputFiscal('OTRO', 'idempotency mismatch'))
    const r1 = await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    expect(r1).toMatchObject({ id, estado: 'PENDIENTE', detalleError: 'ARCA no respondió' })

    arca.conciliar.mockRejectedValueOnce(new ErrorDeInputFiscal('SIN_RESERVA', 'no hay reserva'))
    arca.emitir.mockRejectedValueOnce(new ErrorDeInputFiscal('FALTA_IDENTIFICAR', 'cargá su DNI'))
    const r2 = await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    expect(r2).toMatchObject({ id, estado: 'PENDIENTE', detalleError: 'ARCA no respondió' })
  })

  it('conflicto queda en conflicto', async () => {
    const arca = arcaDoble()
    const { id } = await pendiente(arca)
    arca.conciliar.mockResolvedValueOnce({ tipo: 'CONFLICTO', numero: 12 })
    const r = await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    expect(r).toMatchObject({ estado: 'EN_CONFLICTO', numero: 12 })
    expect(arca.emitir).not.toHaveBeenCalled()
  })

  it('ARCA no responde al reintentar: queda como estaba', async () => {
    const arca = arcaDoble()
    const { id } = await pendiente(arca)
    arca.conciliar.mockRejectedValueOnce(new ErrorDeArca('NO_RESPONDE', 'timeout'))
    const r1 = await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    expect(r1).toMatchObject({ estado: 'PENDIENTE', detalleError: 'ARCA no respondió' })

    arca.conciliar.mockRejectedValueOnce(new ErrorDeInputFiscal('SIN_RESERVA', 'no hay reserva'))
    arca.emitir.mockRejectedValueOnce(new ErrorDeArca('OTRA', 'algo'))
    const r2 = await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    expect(r2.estado).toBe('PENDIENTE')
  })

  it('una autorizada no se toca', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    const r1 = await facturar(venta, arca)
    const r2 = await reintentarComprobante({ tenantId: tenant, comprobanteId: r1.id, arca })
    expect(r2).toEqual({ ...r1, ventaId: venta })
    expect(arca.conciliar).not.toHaveBeenCalled()
  })

  it('reintentar usa la entrada guardada aunque cambie la configuración', async () => {
    const arca = arcaDoble()
    const { venta, id } = await pendiente(arca)
    const [antes] = await filas(venta)
    await configurar({ cuit: '20111111112', puntoDeVenta: 7 })
    arca.conciliar.mockRejectedValueOnce(new ErrorDeInputFiscal('SIN_RESERVA', 'no hay reserva'))
    await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    const pedido = arca.emitir.mock.calls[0][0]
    expect(pedido.cuitRepresentado).toBe('20123456786')
    expect(pedido.entrada).toEqual(antes.entrada as EntradaFiscal)
    expect(pedido.entrada.puntoDeVenta).toBe(3)
  })

  // M2 de la review final: la action revalida el detalle de la venta con lo
  // que devuelve esto, sin otra consulta que pueda fallar después del éxito.
  it('devuelve el id de la venta del comprobante', async () => {
    const arca = arcaDoble()
    const { venta, id } = await pendiente(arca)
    arca.conciliar.mockRejectedValueOnce(new ErrorDeInputFiscal('SIN_RESERVA', 'no hay reserva'))
    const r = await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    expect(r).toMatchObject({ id, ventaId: venta, estado: 'AUTORIZADO' })
    // También cuando no hay nada que hacer.
    const otra = await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    expect(otra.ventaId).toBe(venta)
  })

  // M8 de la review final: el reintento se entera de la delegación revocada
  // igual que la emisión, y hace lo mismo.
  it('delegación revocada al conciliar: queda abierta y el local vuelve a sin verificar', async () => {
    const arca = arcaDoble()
    const { id } = await pendiente(arca)
    arca.conciliar.mockRejectedValueOnce(new ErrorDeArca('NO_AUTORIZADO', 'no autorizado'))
    const r = await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    const texto = 'ARCA no nos deja facturar por este CUIT: revisá la delegación en /facturacion'
    expect(r).toMatchObject({ id, estado: 'PENDIENTE', detalleError: texto })
    const { rows } = await owner.query(
      `SELECT estado, verificada_en, ultimo_error FROM configuraciones_fiscales WHERE tenant_id = $1`,
      [tenant],
    )
    expect(rows[0]).toMatchObject({ estado: 'SIN_VERIFICAR', verificada_en: null, ultimo_error: texto })
    expect(arca.emitir).not.toHaveBeenCalled()
  })

  it('delegación revocada al reemitir: lo mismo', async () => {
    const arca = arcaDoble()
    const { id } = await pendiente(arca)
    arca.conciliar.mockRejectedValueOnce(new ErrorDeInputFiscal('SIN_RESERVA', 'no hay reserva'))
    arca.emitir.mockRejectedValueOnce(new ErrorDeArca('NO_AUTORIZADO', 'no autorizado'))
    const r = await reintentarComprobante({ tenantId: tenant, comprobanteId: id, arca })
    expect(r).toMatchObject({ id, estado: 'PENDIENTE' })
    const { rows } = await owner.query(`SELECT estado FROM configuraciones_fiscales WHERE tenant_id = $1`, [tenant])
    expect(rows[0].estado).toBe('SIN_VERIFICAR')
  })

  // M6 de la review final: `blocked` nombra la clave —el id de otra fila de
  // comprobantes_fiscales— que ocupa la secuencia. La pantalla la necesita para
  // llevar a reintentar ESA; el texto de la persona no cambia.
  it('bloqueado dice por cuál, y el texto sigue siendo el de la persona', async () => {
    const arca = arcaDoble()
    const otra = await pendiente(arca)
    const venta = await nuevaVenta()
    arca.emitir.mockResolvedValueOnce({ tipo: 'INDETERMINADO', numero: null, consulta: 'BLOQUEADO', bloqueadoPor: otra.id })
    const r1 = await facturar(venta, arca)
    expect(r1).toMatchObject({
      estado: 'INDETERMINADO',
      detalleError: 'Otra factura de este local espera resolverse; reintentá esa primero',
      bloqueadoPor: otra.id,
    })
    expect(await facturaDeLaVenta(tenant, venta)).toMatchObject({ bloqueadoPor: otra.id })

    // Al resolverse deja de estar bloqueada.
    arca.conciliar.mockResolvedValueOnce(AUTORIZADA)
    const r2 = await reintentarComprobante({ tenantId: tenant, comprobanteId: r1.id, arca })
    expect(r2).toMatchObject({ estado: 'AUTORIZADO', detalleError: null, bloqueadoPor: null })
  })

  it('sin bloqueo, bloqueadoPor es null', async () => {
    const venta = await nuevaVenta()
    const r = await facturar(venta, arcaDoble())
    expect(r.bloqueadoPor).toBeNull()
  })

  it('un tenant no reintenta el comprobante de otro', async () => {
    const arca = arcaDoble()
    const { id } = await pendiente(arca)
    const e = await errorDe(reintentarComprobante({ tenantId: ajeno, comprobanteId: id, arca }))
    expect(e).toBeInstanceOf(ErrorFiscal)
    expect((e as ErrorFiscal).codigo).toBe('COMPROBANTE_INEXISTENTE')
    expect(arca.conciliar).not.toHaveBeenCalled()
  })
})

describe('facturaDeLaVenta y hayFacturaQueBloquea', () => {
  it('sin factura: null y no bloquea', async () => {
    const venta = await nuevaVenta()
    expect(await facturaDeLaVenta(tenant, venta)).toBeNull()
    expect(await enTransaccionDeTenant(tenant, (tx) => hayFacturaQueBloquea(tx, venta))).toBe(false)
  })

  it('la viva antes que la última rechazada; la rechazada sola no bloquea', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    arca.emitir.mockResolvedValueOnce({ tipo: 'RECHAZADO', numero: null, motivos: ['no'] })
    const rechazada = await facturar(venta, arca)
    expect(await facturaDeLaVenta(tenant, venta)).toMatchObject({ id: rechazada.id, estado: 'RECHAZADO' })
    expect(await enTransaccionDeTenant(tenant, (tx) => hayFacturaQueBloquea(tx, venta))).toBe(false)

    const viva = await facturar(venta, arca)
    expect(await facturaDeLaVenta(tenant, venta)).toMatchObject({ id: viva.id, estado: 'AUTORIZADO' })
    expect(await enTransaccionDeTenant(tenant, (tx) => hayFacturaQueBloquea(tx, venta))).toBe(true)
    // Otro tenant no la ve.
    expect(await facturaDeLaVenta(ajeno, venta)).toBeNull()
  })

  it('en conflicto bloquea', async () => {
    const venta = await nuevaVenta()
    const arca = arcaDoble()
    arca.emitir.mockResolvedValueOnce({ tipo: 'CONFLICTO', numero: 12 })
    expect((await facturar(venta, arca)).estado).toBe('EN_CONFLICTO')
    expect(await enTransaccionDeTenant(tenant, (tx) => hayFacturaQueBloquea(tx, venta))).toBe(true)
  })
})

// M3 de la review final: "la factura retiene la venta" está escrita en un solo
// lugar. La usan `facturarVenta` (devolver la existente), `facturaDeLaVenta`,
// `hayFacturaQueBloquea` (corregir pagos, anular) y `facturasVivasDeVentas`
// (el listado).
describe('ESTADOS_QUE_RETIENEN_LA_VENTA', () => {
  it('son todos salvo RECHAZADO y CERRADO_SIN_EMITIR', async () => {
    const { EstadoComprobante } = await import('@/generated/prisma/client')
    const todos = Object.values(EstadoComprobante)
    expect([...ESTADOS_QUE_RETIENEN_LA_VENTA].sort()).toEqual(
      todos.filter((e) => e !== 'RECHAZADO' && e !== 'CERRADO_SIN_EMITIR').sort(),
    )
  })
})
