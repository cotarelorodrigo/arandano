import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant, crearUsuario } from './datos'
import { arcaDeMentira } from './arca-de-mentira'
import { ErrorFiscal } from '@/lib/facturacion/errores'
import {
  ErrorDeArca,
  ErrorDeDatosFiscales,
  type PuertoArca,
  type Receptor,
  type ResultadoDeEmision,
} from '@/lib/facturacion/puerto'

/**
 * El motor de comprobantes (plan 2 de ARCA, Task 5): facturar una venta
 * cobrada y reintentar lo que ARCA no resolvió, sin emitir nunca dos veces.
 * Contra la base efímera y con el ARCA de mentira: ningún test habla con ARCA.
 */

type Motor = typeof import('@/lib/facturacion/comprobantes')
let facturarVenta: Motor['facturarVenta']
let reintentarComprobante: Motor['reintentarComprobante']
let comprobantesDeVenta: Motor['comprobantesDeVenta']
let facturacionParaCobrar: Motor['facturacionParaCobrar']
let numeroVisible: Motor['numeroVisible']
let FALTA_DELEGAR: string

let owner: Client
let local: string
let otro: string
let usuario: string
let producto: string
let servicio: string

const CUIT = '20111111112'
const CF: Receptor = { condicion: 'CONSUMIDOR_FINAL', documento: null }
const CON_PLAN = { tiene: () => true }
const SIN_PLAN = { tiene: () => false }

const TEXTO = {
  RECHAZADO: (m: string) =>
    `ARCA rechazó la factura: ${m}. Si habla del punto de venta, corregilo en Facturación y volvé a facturar.`,
  INDETERMINADO: 'No sabemos si ARCA la emitió. Tocá Reintentar: primero le preguntamos a ARCA, nunca se emite dos veces.',
  EN_CONFLICTO: 'ARCA tiene otro comprobante en ese número. Lo revisa soporte; no vuelvas a facturar esta venta.',
  NO_RESPONDE: 'ARCA no respondió. La venta está cobrada; tocá Reintentar en unos minutos.',
  NO_AUTORIZADO: 'ARCA ya no nos deja facturar por tu CUIT. Revisá la delegación en Facturación.',
  FUERA_DE_FECHA:
    'Pasó demasiado tiempo para emitirla con su fecha original. Volvé a facturar la venta: sale con la fecha de hoy.',
  DATOS: 'No pudimos armar la factura. Escribinos.',
  INCOMPLETO:
    'ARCA tiene un comprobante en ese número pero no confirma que sea éste. Lo revisa soporte; no vuelvas a facturar.',
}

const autorizado = (numero: number): ResultadoDeEmision => ({
  tipo: 'AUTORIZADO',
  tipoDeComprobante: 11,
  clase: 'C',
  numero,
  cae: '74000000000001',
  caeVence: '2026-12-29',
  fecha: '2026-12-19',
  qrUrl: 'https://www.arca.gob.ar/fe/qr/?p=x',
})
const indeterminado = (consulta: 'NO_ENCONTRADO' | 'INCOMPLETO' | 'FALLO' | 'CORTADO' | 'BLOQUEADO' | 'SUPERADO') =>
  ({ tipo: 'INDETERMINADO', consulta }) as const

let seq = 0

/** Una venta cobrada de dos ítems (un producto y un servicio), con 1500 en efectivo. */
async function ventaCobrada(tenant = local, e: { clienteId?: string } = {}): Promise<string> {
  seq += 1
  const { rows } = await owner.query(
    `INSERT INTO ventas (id, tenant_id, numero, usuario_id, cliente_id, total)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, 1500) RETURNING id`,
    [tenant, 1000 + seq, usuario, e.clienteId ?? null],
  )
  const venta = rows[0].id as string
  await owner.query(
    `INSERT INTO venta_items (id, tenant_id, venta_id, articulo_id, descripcion, cantidad, precio_unitario)
     VALUES (gen_random_uuid(), $1, $2, $3, 'Funda', 1, 1000.00),
            (gen_random_uuid(), $1, $2, $4, 'Colocación', 1, 500.00)`,
    [tenant, venta, producto, servicio],
  )
  await owner.query(
    `INSERT INTO pagos (id, tenant_id, venta_id, medio, moneda, monto, cotizacion, creado_en)
     VALUES (gen_random_uuid(), $1, $2, 'EFECTIVO', 'ARS', 1500.00, 1.0000, now())`,
    [tenant, venta],
  )
  return venta
}

async function filas(venta: string) {
  const { rows } = await owner.query(`SELECT * FROM comprobantes WHERE venta_id = $1 ORDER BY creado_en`, [venta])
  return rows
}

const emisiones = (arca: { llamadas: { metodo: string }[] }) => arca.llamadas.filter((l) => l.metodo === 'emitir')

/** Factura una venta nueva con un `emitir` que lanza `NO_RESPONDE`: deja una fila PENDIENTE. */
async function pendiente(venta?: string) {
  const v = venta ?? (await ventaCobrada())
  const c = await facturarVenta({
    tenantId: local,
    usuarioId: usuario,
    ventaId: v,
    receptor: CF,
    arca: arcaDeMentira({ emitir: [new ErrorDeArca('NO_RESPONDE', 'timeout')] }),
    funciones: CON_PLAN,
  })
  expect(c.estado).toBe('PENDIENTE')
  return { venta: v, comprobante: c }
}

/** Factura una venta nueva con `emitir` → INDETERMINADO. */
async function enIndeterminado() {
  const venta = await ventaCobrada()
  const c = await facturarVenta({
    tenantId: local,
    usuarioId: usuario,
    ventaId: venta,
    receptor: CF,
    arca: arcaDeMentira({ emitir: [indeterminado('CORTADO')] }),
    funciones: CON_PLAN,
  })
  expect(c.estado).toBe('INDETERMINADO')
  return { venta, comprobante: c }
}

async function configuracion() {
  const { rows } = await owner.query(`SELECT * FROM configuraciones_fiscales WHERE tenant_id = $1`, [local])
  return rows[0]
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ facturarVenta, reintentarComprobante, comprobantesDeVenta, facturacionParaCobrar, numeroVisible } =
    await import('@/lib/facturacion/comprobantes'))
  ;({ FALTA_DELEGAR } = await import('@/lib/facturacion/verificar'))
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  local = await crearTenant(owner, 'comprobantes-mono')
  otro = await crearTenant(owner, 'comprobantes-otro')
  usuario = await crearUsuario(owner, local, 'comprobantes@ejemplo.test')
  const { rows } = await owner.query(
    `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'FUN-1', 'Funda', 'PRODUCTO', 1000.00, 100, now(), now()),
            (gen_random_uuid(), $1, 'COL-1', 'Colocación', 'SERVICIO', 500.00, 0, now(), now())
     RETURNING id, sku`,
    [local],
  )
  producto = rows.find((r) => r.sku === 'FUN-1').id
  servicio = rows.find((r) => r.sku === 'COL-1').id
})

beforeEach(async () => {
  // Cada caso arranca con el local monotributo verificado Y confirmado.
  await owner.query(`DELETE FROM configuraciones_fiscales WHERE tenant_id = $1`, [local])
  await owner.query(
    `INSERT INTO configuraciones_fiscales (id, tenant_id, cuit, condicion, punto_de_venta, estado,
        verificada_en, delegacion_aceptada_en, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, $2, 'MONOTRIBUTO', 3, 'VERIFICADA', now(), now(), now(), now())`,
    [local, CUIT],
  )
})

afterAll(async () => {
  await owner.query(`DELETE FROM comprobantes WHERE tenant_id = ANY($1)`, [[local, otro]])
  await owner.query(`DELETE FROM tenants WHERE id = ANY($1)`, [[local, otro]])
  await owner.end()
})

describe('numeroVisible', () => {
  it('punto de venta a 5 dígitos y número a 8', () => {
    expect(numeroVisible({ puntoDeVenta: 3, numero: 12 })).toBe('00003-00000012')
    expect(numeroVisible({ puntoDeVenta: 3, numero: null })).toBeNull()
  })
})

describe('facturarVenta: las tres puertas', () => {
  async function rechaza(e: { arca: PuertoArca | null; funciones: typeof CON_PLAN }, codigo: string, texto?: string) {
    const venta = await ventaCobrada()
    const err = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, ...e }).catch(
      (x) => x,
    )
    expect(err).toBeInstanceOf(ErrorFiscal)
    expect(err.codigo).toBe(codigo)
    if (texto) expect(err.message).toBe(texto)
    expect(await filas(venta)).toHaveLength(0)
  }

  it('facturación apagada', async () => {
    await rechaza({ arca: null, funciones: CON_PLAN }, 'FACTURACION_APAGADA')
  })

  it('sin ARCA en el plan', async () => {
    const arca = arcaDeMentira()
    await rechaza({ arca, funciones: SIN_PLAN }, 'SIN_PLAN', 'Facturar con ARCA no está incluido en tu plan.')
    expect(arca.llamadas).toHaveLength(0)
  })

  it('verificada pero sin la confirmación de Arándano', async () => {
    await owner.query(`UPDATE configuraciones_fiscales SET delegacion_aceptada_en = NULL WHERE tenant_id = $1`, [local])
    const arca = arcaDeMentira()
    await rechaza(
      { arca, funciones: CON_PLAN },
      'SIN_VERIFICAR',
      'La facturación del local todavía no está verificada. Revisala en Facturación.',
    )
    expect(arca.llamadas).toHaveLength(0)
  })
})

describe('facturarVenta: lo que deja cada respuesta de ARCA', () => {
  it('autorizada: número y CAE; la clave es el id y el CUIT el de la config', async () => {
    const venta = await ventaCobrada()
    const arca = arcaDeMentira({ emitir: [autorizado(12)] })
    const c = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
    expect(c).toMatchObject({
      tipo: 'FACTURA',
      estado: 'AUTORIZADO',
      clase: 'C',
      puntoDeVenta: 3,
      numero: 12,
      cae: '74000000000001',
      caeVence: '2026-12-29',
      importe: '1500.00',
      receptor: CF,
      error: null,
    })
    expect(numeroVisible(c)).toBe('00003-00000012')
    expect(emisiones(arca)).toEqual([{ metodo: 'emitir', clave: c.id, cuit: CUIT }])
    const [f] = await filas(venta)
    expect(f).toMatchObject({ estado: 'AUTORIZADO', tipo_de_comprobante: 11, qr_url: 'https://www.arca.gob.ar/fe/qr/?p=x', cuit_emisor: CUIT })
    expect(f.pedido.totalCentavos).toBe(150000)
    expect(f.pedido.concepto).toBe('PRODUCTOS_Y_SERVICIOS')
  })

  it('rechazada: guarda los motivos y explica', async () => {
    const venta = await ventaCobrada()
    const arca = arcaDeMentira({
      emitir: [
        {
          tipo: 'RECHAZADO',
          motivos: [
            { codigo: '10015', mensaje: 'El punto de venta no está habilitado' },
            { codigo: null, mensaje: 'Otro motivo' },
          ],
        },
      ],
    })
    const c = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
    expect(c.estado).toBe('RECHAZADO')
    expect(c.error).toBe(TEXTO.RECHAZADO('El punto de venta no está habilitado; Otro motivo'))
    const [f] = await filas(venta)
    expect(f.motivos).toEqual([
      { codigo: '10015', mensaje: 'El punto de venta no está habilitado' },
      { codigo: null, mensaje: 'Otro motivo' },
    ])
  })

  it('indeterminada', async () => {
    const { comprobante } = await enIndeterminado()
    expect(comprobante.error).toBe(TEXTO.INDETERMINADO)
  })

  it('en conflicto', async () => {
    const venta = await ventaCobrada()
    const arca = arcaDeMentira({ emitir: [{ tipo: 'EN_CONFLICTO', numero: 40 }] })
    const c = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
    expect(c).toMatchObject({ estado: 'EN_CONFLICTO', error: TEXTO.EN_CONFLICTO })
  })

  it.each(['NO_RESPONDE', 'OTRA'] as const)('ErrorDeArca %s: queda pendiente', async (falla) => {
    const venta = await ventaCobrada()
    const arca = arcaDeMentira({ emitir: [new ErrorDeArca(falla, 'x')] })
    const c = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
    expect(c).toMatchObject({ estado: 'PENDIENTE', error: TEXTO.NO_RESPONDE })
    expect((await configuracion()).estado).toBe('VERIFICADA')
  })

  it('NO_AUTORIZADO baja la config a SIN_VERIFICAR', async () => {
    const venta = await ventaCobrada()
    const arca = arcaDeMentira({ emitir: [new ErrorDeArca('NO_AUTORIZADO', 'x')] })
    const c = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
    expect(c).toMatchObject({ estado: 'PENDIENTE', error: TEXTO.NO_AUTORIZADO })
    expect(await configuracion()).toMatchObject({ estado: 'SIN_VERIFICAR', verificada_en: null, ultimo_error: FALTA_DELEGAR })
  })

  it('FUERA_DE_FECHA al emitir: se cierra sin emitir', async () => {
    const venta = await ventaCobrada()
    const arca = arcaDeMentira({ emitir: [new ErrorDeDatosFiscales('FUERA_DE_FECHA', 'x')] })
    const c = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
    expect(c).toMatchObject({ estado: 'CERRADO_SIN_EMITIR', error: TEXTO.FUERA_DE_FECHA })
  })

  it('otro ErrorDeDatosFiscales al emitir: se cierra sin emitir', async () => {
    const venta = await ventaCobrada()
    const arca = arcaDeMentira({ emitir: [new ErrorDeDatosFiscales('OTRA', 'x')] })
    const c = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
    expect(c).toMatchObject({ estado: 'CERRADO_SIN_EMITIR', error: TEXTO.DATOS })
  })
})

describe('facturarVenta: antes de ARCA', () => {
  it('falta identificar no crea fila', async () => {
    const venta = await ventaCobrada()
    const arca = arcaDeMentira({ validar: new ErrorDeDatosFiscales('FALTA_IDENTIFICAR', 'x') })
    const err = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN }).catch(
      (x) => x,
    )
    expect(err).toBeInstanceOf(ErrorFiscal)
    expect(err).toMatchObject({
      codigo: 'DATOS_DE_FACTURA',
      message: 'Para este importe ARCA pide identificar al comprador: cargá su DNI o CUIT.',
    })
    expect(await filas(venta)).toHaveLength(0)
    expect(emisiones(arca)).toHaveLength(0)
  })

  it('venta anulada no se factura', async () => {
    const venta = await ventaCobrada()
    await owner.query(`UPDATE ventas SET anulada_en = now(), anulada_por_id = $2 WHERE id = $1`, [venta, usuario])
    const arca = arcaDeMentira()
    const err = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN }).catch(
      (x) => x,
    )
    expect(err).toMatchObject({ codigo: 'VENTA_ANULADA' })
    expect(await filas(venta)).toHaveLength(0)
  })

  it('venta de otro local: inexistente', async () => {
    const usuarioOtro = await crearUsuario(owner, otro, 'otro-comprobantes@ejemplo.test')
    const { rows } = await owner.query(
      `INSERT INTO ventas (id, tenant_id, numero, usuario_id, total) VALUES (gen_random_uuid(), $1, 1, $2, 10) RETURNING id`,
      [otro, usuarioOtro],
    )
    const err = await facturarVenta({
      tenantId: local,
      usuarioId: usuario,
      ventaId: rows[0].id,
      receptor: CF,
      arca: arcaDeMentira(),
      funciones: CON_PLAN,
    }).catch((x) => x)
    expect(err).toMatchObject({ codigo: 'VENTA_INEXISTENTE' })
  })

  it('con documento y cliente, el dato fiscal queda en el cliente', async () => {
    const { rows } = await owner.query(
      `INSERT INTO clientes (id, tenant_id, nombre, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'Ana', now(), now()) RETURNING id`,
      [local],
    )
    const venta = await ventaCobrada(local, { clienteId: rows[0].id })
    const receptor: Receptor = { condicion: 'MONOTRIBUTO', documento: { tipo: 'CUIT', numero: '20222222223' } }
    const c = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor, arca: arcaDeMentira(), funciones: CON_PLAN })
    expect(c.receptor).toEqual(receptor)
    const cli = await owner.query(`SELECT documento_tipo, documento_numero, condicion_iva FROM clientes WHERE id = $1`, [rows[0].id])
    expect(cli.rows[0]).toEqual({ documento_tipo: 'CUIT', documento_numero: '20222222223', condicion_iva: 'MONOTRIBUTO' })
  })
})

describe('facturarVenta: nunca dos facturas', () => {
  it('facturar dos veces devuelve la misma', async () => {
    const venta = await ventaCobrada()
    const arca = arcaDeMentira()
    const a = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
    const b = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
    expect(b.id).toBe(a.id)
    expect(emisiones(arca)).toHaveLength(1)
  })

  it('facturar dos veces en paralelo', async () => {
    const venta = await ventaCobrada()
    const arca = arcaDeMentira()
    const [a, b] = await Promise.all([
      facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN }),
      facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN }),
    ])
    expect(b.id).toBe(a.id)
    expect(await filas(venta)).toHaveLength(1)
    expect(emisiones(arca)).toHaveLength(1)
  })

  it('rechazada permite volver a facturar con otra clave', async () => {
    const venta = await ventaCobrada()
    const arca = arcaDeMentira({ emitir: [{ tipo: 'RECHAZADO', motivos: [{ codigo: '1', mensaje: 'no' }] }, autorizado(5)] })
    const a = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
    const b = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
    expect(a.estado).toBe('RECHAZADO')
    expect(b).toMatchObject({ estado: 'AUTORIZADO', numero: 5 })
    expect(b.id).not.toBe(a.id)
    expect(emisiones(arca).map((l) => (l as { clave?: string }).clave)).toEqual([a.id, b.id])
    // Más nuevo primero.
    expect((await comprobantesDeVenta(local, venta)).map((c) => c.id)).toEqual([b.id, a.id])
  })
})

describe('reintentarComprobante', () => {
  const reintentar = (comprobanteId: string, arca: PuertoArca | null, funciones = CON_PLAN) =>
    reintentarComprobante({ tenantId: local, comprobanteId, arca, funciones })

  it('puertas: apagada y sin plan', async () => {
    const { comprobante } = await pendiente()
    await expect(reintentar(comprobante.id, null)).rejects.toMatchObject({ codigo: 'FACTURACION_APAGADA' })
    const arca = arcaDeMentira()
    await expect(reintentar(comprobante.id, arca, SIN_PLAN)).rejects.toMatchObject({ codigo: 'SIN_PLAN' })
    expect(arca.llamadas).toHaveLength(0)
  })

  it('un indeterminado se concilia aunque la config ya no esté verificada', async () => {
    const { comprobante } = await enIndeterminado()
    await owner.query(`UPDATE configuraciones_fiscales SET estado = 'SIN_VERIFICAR' WHERE tenant_id = $1`, [local])
    const c = await reintentar(comprobante.id, arcaDeMentira({ recuperar: [autorizado(8)] }))
    expect(c).toMatchObject({ estado: 'AUTORIZADO', numero: 8, error: null })
  })

  it('SIN_RESERVA: emite de nuevo con la misma clave y el CUIT guardado', async () => {
    const { comprobante } = await pendiente()
    // El local cambió de CUIT después: el reintento usa el congelado en la fila.
    await owner.query(`UPDATE configuraciones_fiscales SET cuit = '20333333334' WHERE tenant_id = $1`, [local])
    const arca = arcaDeMentira({ recuperar: [{ tipo: 'SIN_RESERVA' }], emitir: [autorizado(9)] })
    const c = await reintentar(comprobante.id, arca)
    expect(c).toMatchObject({ estado: 'AUTORIZADO', numero: 9 })
    expect(arca.llamadas).toEqual([
      { metodo: 'recuperar', clave: comprobante.id, cuit: CUIT },
      { metodo: 'emitir', clave: comprobante.id, cuit: CUIT },
    ])
  })

  it('INDETERMINADO/NO_ENCONTRADO: emite de nuevo', async () => {
    const { comprobante } = await enIndeterminado()
    const arca = arcaDeMentira({ recuperar: [indeterminado('NO_ENCONTRADO')], emitir: [autorizado(10)] })
    expect(await reintentar(comprobante.id, arca)).toMatchObject({ estado: 'AUTORIZADO', numero: 10 })
    expect(emisiones(arca)).toHaveLength(1)
  })

  it('el reintento manda el pedido guardado aunque la venta haya cambiado', async () => {
    const { venta, comprobante } = await pendiente()
    const [antes] = await filas(venta)
    await owner.query(`UPDATE venta_items SET precio_unitario = 99999 WHERE venta_id = $1`, [venta])
    await owner.query(`UPDATE pagos SET monto = 1 WHERE venta_id = $1`, [venta])
    let recibido: unknown
    const base = arcaDeMentira({ recuperar: [{ tipo: 'SIN_RESERVA' }] })
    const arca: PuertoArca = {
      ...base,
      async emitir(e) {
        recibido = e.pedido
        return base.emitir(e)
      },
    }
    await reintentar(comprobante.id, arca)
    expect(recibido).toEqual(antes.pedido)
  })

  it('pendiente fuera de ventana se cierra', async () => {
    const { comprobante } = await pendiente()
    const arca = arcaDeMentira({ recuperar: [{ tipo: 'SIN_RESERVA' }], emitir: [new ErrorDeDatosFiscales('FUERA_DE_FECHA', 'x')] })
    expect(await reintentar(comprobante.id, arca)).toMatchObject({ estado: 'CERRADO_SIN_EMITIR', error: TEXTO.FUERA_DE_FECHA })
  })

  it('SUPERADO: se cierra sin emitir', async () => {
    const { comprobante } = await enIndeterminado()
    const arca = arcaDeMentira({ recuperar: [indeterminado('SUPERADO')] })
    expect(await reintentar(comprobante.id, arca)).toMatchObject({ estado: 'CERRADO_SIN_EMITIR', error: TEXTO.FUERA_DE_FECHA })
    expect(emisiones(arca)).toHaveLength(0)
  })

  it.each(['BLOQUEADO', 'FALLO', 'CORTADO'] as const)('%s: sigue indeterminado', async (consulta) => {
    const { comprobante } = await pendiente()
    const arca = arcaDeMentira({ recuperar: [indeterminado(consulta)] })
    expect(await reintentar(comprobante.id, arca)).toMatchObject({ estado: 'INDETERMINADO', error: TEXTO.INDETERMINADO })
    expect(emisiones(arca)).toHaveLength(0)
  })

  it('INCOMPLETO: sigue indeterminado y lo revisa soporte', async () => {
    const { comprobante } = await enIndeterminado()
    const arca = arcaDeMentira({ recuperar: [indeterminado('INCOMPLETO')] })
    expect(await reintentar(comprobante.id, arca)).toMatchObject({ estado: 'INDETERMINADO', error: TEXTO.INCOMPLETO })
    expect(emisiones(arca)).toHaveLength(0)
  })

  it('recuperar devuelve RECHAZADO o EN_CONFLICTO: se guardan con la tabla', async () => {
    const a = await pendiente()
    const r = await reintentar(a.comprobante.id, arcaDeMentira({ recuperar: [{ tipo: 'RECHAZADO', motivos: [{ codigo: null, mensaje: 'malo' }] }] }))
    expect(r).toMatchObject({ estado: 'RECHAZADO', error: TEXTO.RECHAZADO('malo') })
    const b = await pendiente()
    const k = await reintentar(b.comprobante.id, arcaDeMentira({ recuperar: [{ tipo: 'EN_CONFLICTO', numero: 3 }] }))
    expect(k).toMatchObject({ estado: 'EN_CONFLICTO', error: TEXTO.EN_CONFLICTO })
  })

  it('recuperar no responde: sigue como estaba', async () => {
    const { comprobante } = await enIndeterminado()
    const arca = arcaDeMentira({ recuperar: [new ErrorDeArca('NO_RESPONDE', 'x')] })
    expect(await reintentar(comprobante.id, arca)).toMatchObject({ estado: 'INDETERMINADO', error: TEXTO.NO_RESPONDE })
  })

  it('un autorizado no se reintenta', async () => {
    const venta = await ventaCobrada()
    const c = await facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca: arcaDeMentira(), funciones: CON_PLAN })
    await expect(reintentar(c.id, arcaDeMentira())).rejects.toMatchObject({ codigo: 'NO_REINTENTABLE' })
  })

  it('un tenant no reintenta el comprobante de otro', async () => {
    const { comprobante } = await pendiente()
    const arca = arcaDeMentira()
    await expect(
      reintentarComprobante({ tenantId: otro, comprobanteId: comprobante.id, arca, funciones: CON_PLAN }),
    ).rejects.toMatchObject({ codigo: 'VENTA_INEXISTENTE' })
    await expect(reintentar('no-es-un-uuid', arca)).rejects.toMatchObject({ codigo: 'VENTA_INEXISTENTE' })
    expect(arca.llamadas).toHaveLength(0)
  })

  it('dos reintentos a la vez: una sola emisión', async () => {
    const { comprobante } = await pendiente()
    let soltar!: () => void
    const suelto = new Promise<void>((r) => (soltar = r))
    const base = arcaDeMentira({ emitir: [autorizado(21)] })
    const arca: PuertoArca & { llamadas: typeof base.llamadas } = {
      ...base,
      async emitir(e) {
        await suelto
        return base.emitir(e)
      },
    }
    const a = reintentar(comprobante.id, arca)
    const b = reintentar(comprobante.id, arca)
    // Las dos llegan a pedir la emisión (o una se queda afuera) antes de soltar.
    await new Promise((r) => setTimeout(r, 200))
    soltar()
    const [ra, rb] = await Promise.all([a, b])
    expect(emisiones(base)).toHaveLength(1)
    expect([ra.estado, rb.estado]).toContain('AUTORIZADO')
    const [f] = await filas((await owner.query(`SELECT venta_id FROM comprobantes WHERE id = $1`, [comprobante.id])).rows[0].venta_id)
    expect(f.estado).toBe('AUTORIZADO')
  })
})

describe('guardar: ARCA manda sobre un camino concurrente', () => {
  /** Un ARCA que contesta `r` recién cuando el test lo suelta. */
  function arcaQueEspera(r: ResultadoDeEmision) {
    let soltar!: () => void
    const suelto = new Promise<void>((ok) => (soltar = ok))
    let llego!: () => void
    const llegada = new Promise<void>((ok) => (llego = ok))
    const base = arcaDeMentira({ emitir: [r] })
    const arca: PuertoArca = {
      ...base,
      async emitir(e) {
        llego()
        await suelto
        return base.emitir(e)
      },
    }
    return { arca, soltar, llegada }
  }

  it('una fila que otro camino pasó a INDETERMINADO termina AUTORIZADA si la emisión en vuelo autoriza', async () => {
    const venta = await ventaCobrada()
    const { arca, soltar, llegada } = arcaQueEspera(autorizado(31))
    const enVuelo = facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
    await llegada
    await owner.query(`UPDATE comprobantes SET estado = 'INDETERMINADO' WHERE venta_id = $1`, [venta])
    soltar()
    const c = await enVuelo
    expect(c).toMatchObject({ estado: 'AUTORIZADO', numero: 31, error: null })
    expect((await filas(venta))[0].estado).toBe('AUTORIZADO')
  })

  it('un desenlace que no se aplica queda en el log, sólo con ids', async () => {
    const { log } = await import('@/lib/observabilidad/log')
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {})
    try {
      const venta = await ventaCobrada()
      const { arca, soltar, llegada } = arcaQueEspera({ tipo: 'RECHAZADO', motivos: [{ codigo: '1', mensaje: 'x' }] })
      const enVuelo = facturarVenta({ tenantId: local, usuarioId: usuario, ventaId: venta, receptor: CF, arca, funciones: CON_PLAN })
      await llegada
      await owner.query(`UPDATE comprobantes SET estado = 'INDETERMINADO' WHERE venta_id = $1`, [venta])
      soltar()
      const c = await enVuelo
      // Un rechazo no pisa a un INDETERMINADO: gana lo que ya está en la base.
      expect(c.estado).toBe('INDETERMINADO')
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[facturacion]'), {
        tenant_id: local,
        comprobante_id: c.id,
        venta_id: venta,
        desenlace: 'RECHAZADO',
      })
    } finally {
      warn.mockRestore()
    }
  })
})

describe('facturacionParaCobrar', () => {
  it('con la facturación apagada o sin ARCA en el plan no mira la configuración', async () => {
    // La configuración del local está verificada: si se leyera, `condicion`
    // sería MONOTRIBUTO.
    expect(await facturacionParaCobrar(local, { arca: null, funciones: CON_PLAN })).toEqual({ lista: false, condicion: null })
    expect(await facturacionParaCobrar(local, { arca: arcaDeMentira(), funciones: SIN_PLAN })).toEqual({
      lista: false,
      condicion: null,
    })
  })


  it('lista sólo con las tres puertas abiertas', async () => {
    const arca = arcaDeMentira()
    expect(await facturacionParaCobrar(local, { arca, funciones: CON_PLAN })).toEqual({ lista: true, condicion: 'MONOTRIBUTO' })
    expect((await facturacionParaCobrar(local, { arca: null, funciones: CON_PLAN })).lista).toBe(false)
    expect((await facturacionParaCobrar(local, { arca, funciones: SIN_PLAN })).lista).toBe(false)
    await owner.query(`UPDATE configuraciones_fiscales SET delegacion_aceptada_en = NULL WHERE tenant_id = $1`, [local])
    expect((await facturacionParaCobrar(local, { arca, funciones: CON_PLAN })).lista).toBe(false)
    expect(await facturacionParaCobrar(otro, { arca, funciones: CON_PLAN })).toEqual({ lista: false, condicion: null })
  })
})
