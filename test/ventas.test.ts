import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Client } from 'pg'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Prisma } from '@/generated/prisma/client'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant } from './datos'

// Import DINÁMICO de todo lo que arrastre `lib/db.ts`: ese módulo construye su
// Pool de pg AL IMPORTARSE, leyendo DATABASE_URL, que no está seteada
// globalmente en el repo. Un import estático moriría con ECONNREFUSED contra
// localhost:5432 antes de que corra un solo test. Es el patrón que ya usan
// lib/tenant/prisma.test.ts y lib/tenant/transaccion.test.ts.
//
// `Prisma` y `ErrorDeVenta` sí van estáticos: no tocan la base.
let enTransaccionDeTenant: typeof import('@/lib/tenant/transaccion').enTransaccionDeTenant
let crearVenta: typeof import('@/lib/ventas/crear').crearVenta
let anularVenta: typeof import('@/lib/ventas/anular').anularVenta
let ajustarStock: typeof import('@/lib/inventario/stock').ajustarStock
// Para la carrera real de la Task 4: el otro escritor que toma una unidad sin
// pasar por `proximoNumero` y por lo tanto sin el lock de tenant que serializa
// dos `crearVenta` entre sí.
let darDeBajaUnidad: typeof import('@/lib/inventario/stock').darDeBajaUnidad
// Para recargar un IMEI ya vendido en un artículo que YA lleva serie: es lo
// que produce el choque contra el índice parcial que `anularVenta` traduce.
// `prenderSerie` no sirve para esto — rechaza con `SERIE_YA_PRENDIDA` un
// artículo que ya se maneja por IMEI.
let ingresarStock: typeof import('@/lib/inventario/stock').ingresarStock
// El costo tardío, sin mover stock (ciclo de cargar costo): es lo que destraba
// la venta de un producto que entró sin costo.
let cargarCosto: typeof import('@/lib/inventario/stock').cargarCosto
let buscarArticulosVendibles: typeof import('@/lib/ventas/buscar').buscarArticulosVendibles
let facturasVivasDeVentas: typeof import('@/lib/facturacion/comprobantes').facturasVivasDeVentas
let prismaParaTenant: typeof import('@/lib/tenant/prisma').prismaParaTenant
// Sólo para el test de `buscarArticulosVendibles` que necesita un artículo en
// dólares: el resto del archivo sigue dando de alta artículos con SQL crudo
// contra `owner` (ver el `beforeAll`), y así se queda.
let crearArticulo: typeof import('@/lib/inventario/articulos').crearArticulo
// Para el escenario de unidades por IMEI: la misma razón de import dinámico
// que el resto — `lib/inventario/unidades.ts` arrastra `enTransaccionDeTenant`
// y con él `lib/db.ts`.
let unidadesLibres: typeof import('@/lib/inventario/unidades').unidadesLibres
let crearUnidadesEnTx: typeof import('@/lib/inventario/unidades').crearUnidadesEnTx
// Para dejar unidades SIN identificar por el camino real (Task 4): prender el
// switch de un artículo que todavía no lleva serie crea `stock` unidades sin
// IMEI y listo.
let prenderSerie: typeof import('@/lib/inventario/unidades').prenderSerie
let crearPlan: typeof import('@/lib/planes/administrar').crearPlan
let desactivarPlan: typeof import('@/lib/planes/administrar').desactivarPlan
// De app/(app)/ventas/page.tsx, no de lib/: es la regla de negocio que arma
// el tile "Total del período" de esa pantalla, y este archivo es donde vive
// el arnés de base efímera que la puede ejercitar de verdad — page.test.tsx
// (colocado con la pantalla) sólo prueba funciones que no tocan la base.
let totalDelPeriodo: typeof import('@/app/(app)/ventas/page').totalDelPeriodo
// De lib/ventas/cobrado.ts (movida desde la página en la Task 7 del ciclo
// del dashboard: un módulo de lib/ no puede importar de app/, y
// lib/dashboard/metricas.ts necesita esta misma función).
let pagosDelPeriodo: typeof import('@/lib/ventas/cobrado').pagosDelPeriodo
let metricasDelPeriodo: typeof import('@/lib/dashboard/metricas').metricasDelPeriodo
// Task 9 del ciclo del dashboard: itemsDelPeriodo() es la otra mitad de la
// regla I3 —anuladaEn: null— aplicada a un tercer módulo que consume el
// mismo período.
let itemsDelPeriodo: typeof import('@/lib/dashboard/composicion').itemsDelPeriodo
// De app/(app)/ventas/[id]/page.tsx (Task 10): `datosDelDetalle` es la
// consulta + el armado de props del detalle, separada del Server Component
// por el mismo motivo que `totalDelPeriodo`/`pagosDelPeriodo` de arriba —
// page.test.tsx (colocado) sólo prueba funciones puras, y ésta abre Prisma.
// `Detalle` no toca la base (recibe todo ya resuelto a texto) pero viaja
// DINÁMICO igual: page.tsx la exporta desde el MISMO módulo que
// `datosDelDetalle`, y ese módulo arrastra `lib/db.ts` — importarla estática
// construiría el Pool antes de que este archivo setee `DATABASE_URL`.
let datosDelDetalle: typeof import('@/app/(app)/ventas/[id]/page').datosDelDetalle
let Detalle: typeof import('@/app/(app)/ventas/[id]/page').Detalle
// Task 2 del ciclo de editar-venta: `resolverPagosConRecargo` es pura salvo la
// consulta de planes, así que se prueba directo y no sólo a través de
// `crearVenta` — es lo que permite ejercitar `porcentajesPrevios` sin tener
// que fabricar todavía el llamador real (`reemplazarPagos`, Task futura).
let resolverPagosConRecargo: typeof import('@/lib/ventas/pagos').resolverPagosConRecargo
let normalizarPagos: typeof import('@/lib/ventas/pagos').normalizarPagos
// Task 5 del ciclo de editar-venta: el motor de la corrección de pagos. El
// mismo import dinámico que el resto — `lib/ventas/editar.ts` arrastra
// `enTransaccionDeTenant` y con él `lib/db.ts`.
let reemplazarPagos: typeof import('@/lib/ventas/editar').reemplazarPagos

const d = (v: string) => new Prisma.Decimal(v)

/**
 * Espera a que ALGÚN backend, distinto de `cliente`, quede bloqueado
 * esperando un lock — o falla si eso no pasa dentro de `timeoutMs`.
 * `descripcion` sólo identifica el escenario en el mensaje de error; no filtra
 * nada (ver el comentario de más abajo sobre por qué no se puede filtrar por
 * la consulta ni por el tipo de lock).
 *
 * Reemplaza un `setTimeout` fijo entre el `UPDATE` que toma el lock y el
 * arranque de la operación que se supone queda esperándolo: con un tiempo
 * fijo, si la operación tarda más de lo previsto en LLEGAR al lock —una
 * corrida lenta de CI, por ejemplo—, el test sigue de largo sin haber forzado
 * ningún solape real. Eso no falla ruidoso: degenera en silencio a un caso
 * que pasaría igual con la protección rota, que es exactamente el modo de
 * falla que este archivo ya documentó dos veces para esta misma carrera. Con
 * el poll, o se observa el bloqueo de verdad, o el test falla diciendo que
 * nunca lo vio — nunca pasa por casualidad.
 */
async function esperarBloqueoEn(
  cliente: Client,
  descripcion: string,
  { timeoutMs = 5_000, intervaloMs = 20 } = {},
): Promise<void> {
  // `pg_stat_activity` no sirve para esto: `arandano_owner` no es superusuario
  // ni miembro de `pg_read_all_stats`, y Postgres le devuelve NULL en `state`,
  // `wait_event_type` y `query` para las sesiones de OTROS roles —confirmado a
  // mano contra la conexión de `crearVenta`, que corre como `arandano_app`—,
  // así que un filtro por esa vista habría dado falso negativo SIEMPRE, sin
  // importar si el bloqueo ocurrió de verdad. `pg_locks` no tiene esa
  // restricción de rol: expone el estado del lock manager entero a cualquiera.
  // Y ahí, esperar un lock de FILA no aparece como `locktype = 'tuple'`, sino
  // como `transactionid`/`granted = false` — Postgres resuelve la espera de un
  // `UPDATE` sobre una fila ya bloqueada esperando el XID de quien la tiene
  // tomada, no la fila en sí. Confirmado empíricamente contra este mismo test.
  const limite = Date.now() + timeoutMs
  while (Date.now() < limite) {
    const { rows } = await cliente.query(
      `SELECT 1
         FROM pg_locks
        WHERE granted = false
          AND pid <> pg_backend_pid()
        LIMIT 1`,
    )
    if (rows.length > 0) return
    await new Promise((resolve) => setTimeout(resolve, intervaloMs))
  }
  throw new Error(
    `nadie quedó esperando un lock (${descripcion}) dentro de ${timeoutMs}ms: ` +
      'la carrera que este test fuerza no llegó a solapar',
  )
}

let owner: Client
let tenantId: string
let usuarioId: string
let remera: string
let servicio: string
// Sólo se toca a través del motor: es lo que hace significativo el test de
// reconciliación. Ver su comentario más abajo.
let recon: string
// Dedicados, para que el escenario que cada uno necesita —un stock al borde del
// desborde, un artículo que cambia de tipo— no le mueva el piso a los demás.
let desbordable: string
let mutante: string
let clientePropio: string
// El otro negocio. Existe para probar que sus filas NO son usables desde acá:
// las FKs de Postgres las aceptan (sus triggers corren como dueño de la tabla,
// exento de RLS) y el daño lo sufre él, no quien las manda.
let otroTenantId: string
let clienteAjeno: string
let usuarioAjeno: string

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ enTransaccionDeTenant } = await import('@/lib/tenant/transaccion'))
  ;({ crearVenta } = await import('@/lib/ventas/crear'))
  ;({ anularVenta } = await import('@/lib/ventas/anular'))
  ;({ ajustarStock, darDeBajaUnidad, ingresarStock, cargarCosto } = await import('@/lib/inventario/stock'))
  ;({ buscarArticulosVendibles } = await import('@/lib/ventas/buscar'))
  ;({ facturasVivasDeVentas } = await import('@/lib/facturacion/comprobantes'))
  ;({ prismaParaTenant } = await import('@/lib/tenant/prisma'))
  ;({ crearArticulo } = await import('@/lib/inventario/articulos'))
  ;({ unidadesLibres, crearUnidadesEnTx, prenderSerie } = await import('@/lib/inventario/unidades'))
  ;({ crearPlan, desactivarPlan } = await import('@/lib/planes/administrar'))
  ;({ totalDelPeriodo } = await import('@/app/(app)/ventas/page'))
  ;({ pagosDelPeriodo } = await import('@/lib/ventas/cobrado'))
  ;({ metricasDelPeriodo } = await import('@/lib/dashboard/metricas'))
  ;({ itemsDelPeriodo } = await import('@/lib/dashboard/composicion'))
  ;({ datosDelDetalle, Detalle } = await import('@/app/(app)/ventas/[id]/page'))
  ;({ resolverPagosConRecargo, normalizarPagos } = await import('@/lib/ventas/pagos'))
  ;({ reemplazarPagos } = await import('@/lib/ventas/editar'))

  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  tenantId = await crearTenant(owner, `ventas-${Date.now()}`)

  const u = await owner.query(
    `INSERT INTO users (id, tenant_id, nombre, email, rol, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'Vendedor', 'v@x.test', 'EMPLEADO', now(), now())
     RETURNING id`,
    [tenantId],
  )
  usuarioId = u.rows[0].id

  const a = await owner.query(
    `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'REM-1', 'Remera', 'PRODUCTO', 1000.00, 1000, now(), now()),
            (gen_random_uuid(), $1, 'SRV-1', 'Arreglo', 'SERVICIO', 500.00, 0, now(), now()),
            (gen_random_uuid(), $1, 'REC-1', 'Reconciliable', 'PRODUCTO', 100.00, 0, now(), now()),
            (gen_random_uuid(), $1, 'DES-1', 'Desbordable', 'PRODUCTO', 1000.00, 0, now(), now()),
            (gen_random_uuid(), $1, 'MUT-1', 'Mutante', 'PRODUCTO', 100.00, 10, now(), now())
     RETURNING id, sku`,
    [tenantId],
  )
  const porSku = (sku: string) =>
    a.rows.find((r: { sku: string }) => r.sku === sku).id
  remera = porSku('REM-1')
  servicio = porSku('SRV-1')
  recon = porSku('REC-1')
  desbordable = porSku('DES-1')
  mutante = porSku('MUT-1')
  // Costo para los cuatro productos: sin él ninguno se vende. El de la remera
  // es distinto de los 600/900 que carga el describe "el costo se congela al
  // cobrar", para que esos tests sigan distinguiendo qué costo gana.
  await conCosto(remera, '400')
  await conCosto(recon, '60')
  await conCosto(desbordable, '600')
  await conCosto(mutante, '60')

  const c = await owner.query(
    `INSERT INTO clientes (id, tenant_id, nombre, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'Cliente propio', now(), now())
     RETURNING id`,
    [tenantId],
  )
  clientePropio = c.rows[0].id

  otroTenantId = await crearTenant(owner, `ventas-otro-${Date.now()}`)
  const ca = await owner.query(
    `INSERT INTO clientes (id, tenant_id, nombre, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'Cliente del otro', now(), now())
     RETURNING id`,
    [otroTenantId],
  )
  clienteAjeno = ca.rows[0].id
  const ua = await owner.query(
    `INSERT INTO users (id, tenant_id, nombre, email, rol, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'Vendedor del otro', 'v@otro.test', 'EMPLEADO', now(), now())
     RETURNING id`,
    [otroTenantId],
  )
  usuarioAjeno = ua.rows[0].id
})

afterAll(async () => {
  await owner.end()
})

/** El stock actual de un artículo, leído desde la transacción del tenant. */
async function stockDe(articuloId: string): Promise<string> {
  return enTransaccionDeTenant(tenantId, async (tx) => {
    const a = await tx.articulo.findUniqueOrThrow({ where: { id: articuloId } })
    return a.stock.toString()
  })
}

/**
 * Le da un costo al artículo por el camino real (`cargarCosto`, delta 0, no
 * mueve stock). Desde el ciclo de cargar costo un PRODUCTO sin ningún costo no
 * se vende, y casi todos los artículos de este archivo nacen con SQL crudo, sin
 * movimiento: éste es el paso que los deja vendibles. El valor no le importa a
 * casi ningún test; los que miran costo o margen lo cargan explícito.
 */
async function conCosto(
  articuloId: string,
  costo = '1',
  tenant = tenantId,
  usuario = usuarioId,
): Promise<void> {
  await cargarCosto({ tenantId: tenant, articuloId, usuarioId: usuario,
    costoUnitario: d(costo), monedaCosto: 'ARS' })
}

describe('crearVenta', () => {
  it('crea la venta, descuenta el stock y deja el movimiento', async () => {
    const antes = await stockDe(remera)

    const { id, numero } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('2') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('2000'), cotizacion: d('1') }],
    })

    expect(numero).toBeGreaterThan(0)

    const { venta, movs } = await enTransaccionDeTenant(tenantId, async (tx) => ({
      venta: await tx.venta.findUniqueOrThrow({
        where: { id },
        include: { items: true, pagos: true },
      }),
      movs: await tx.movimientoStock.findMany({ where: { ventaId: id } }),
    }))

    expect(venta.total.toString()).toBe('2000')
    expect(venta.items).toHaveLength(1)
    expect(venta.pagos).toHaveLength(1)
    expect(movs).toHaveLength(1)
    expect(movs[0].delta.toString()).toBe('-2')
    expect(movs[0].motivo).toBe('VENTA')

    expect(new Prisma.Decimal(await stockDe(remera)).toString()).toBe(
      new Prisma.Decimal(antes).minus(2).toString(),
    )
  })

  it('congela el precio: cambiarlo después no cambia lo cobrado', async () => {
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })

    await owner.query(`UPDATE articulos SET precio = 9999 WHERE id = $1`, [remera])

    const item = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.ventaItem.findFirstOrThrow({ where: { ventaId: id } }),
    )
    expect(item.precioUnitario.toString()).toBe('1000')
    expect(item.descripcion).toBe('Remera')

    await owner.query(`UPDATE articulos SET precio = 1000 WHERE id = $1`, [remera])
  })

  it('un servicio no mueve stock', async () => {
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: servicio, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500'), cotizacion: d('1') }],
    })

    const movs = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findMany({ where: { ventaId: id } }),
    )
    expect(movs).toHaveLength(0)
  })

  it('acepta pago partido en dos monedas', async () => {
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [
        { medio: 'EFECTIVO', moneda: 'ARS', base: d('500'), cotizacion: d('1') },
        { medio: 'EFECTIVO', moneda: 'USD', base: d('0.5'), cotizacion: d('1000') },
      ],
    })

    const pagos = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.pago.findMany({ where: { ventaId: id } }),
    )
    expect(pagos).toHaveLength(2)
  })

  it('rechaza si los pagos no cierran, y no deja nada a medias', async () => {
    const stockAntes = await stockDe(remera)
    const numeroAntes = await enTransaccionDeTenant(tenantId, async (tx) =>
      (await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } })).proximoNumeroVenta,
    )

    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: remera, cantidad: d('1') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('999'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'PAGOS_NO_CIERRAN' })

    // Atomicidad: ni stock, ni contador.
    expect(await stockDe(remera)).toBe(stockAntes)
    const numeroDespues = await enTransaccionDeTenant(tenantId, async (tx) =>
      (await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } })).proximoNumeroVenta,
    )
    expect(numeroDespues).toBe(numeroAntes)
  })

  // El caso de arriba prueba PAGOS_NO_CIERRAN, que se valida ANTES de escribir
  // nada — así que "no se movió nada" es cierto ahí incluso sin transacción, y
  // no ejercita ningún rollback real. Éste sí.
  //
  // POR QUÉ EL DESBORDE DEL STOCK Y NO OTRA COSA. Este test usaba un `clienteId`
  // inexistente, que explotaba en `venta.create` por la FK. Desde que
  // `crearVenta` resuelve `clienteId` y `usuarioId` contra el cliente
  // transaccional —el arreglo del hallazgo de las FKs entre tenants—, ese fallo
  // se mudó a ANTES del contador y el test se volvía trivial. Los candidatos que
  // quedaban se descartan solos: la FK del artículo también se valida antes, y
  // el correlativo lo asigna el motor, así que una colisión de `numero` sólo se
  // fabrica adivinando el próximo número desde el test, o sea acoplándolo a los
  // internos de `proximoNumero`.
  //
  // El desborde no se puede mudar temprano, y no por descuido: el UPDATE del
  // stock es RELATIVO (`stock = stock + delta`) a propósito —es lo que hace que
  // dos ventas simultáneas no se pisen—, así que el valor resultante sólo se
  // conoce adentro de la transacción y con el lock ya tomado. Validarlo antes
  // sería releer el stock afuera, que es exactamente la carrera que el UPDATE
  // relativo existe para evitar. Y es además la ÚLTIMA sentencia de la
  // transacción: cuando falla ya están escritos el contador, la venta, su ítem,
  // su pago y el movimiento de stock. Es el rollback más exigente que el motor
  // admite.
  it('un fallo después de incrementar el contador también revierte todo', async () => {
    // Al borde de lo que entra en Decimal(12,3): un descuento de 1000 más lo
    // lleva a diez dígitos enteros y Postgres lo rechaza con 22003.
    await owner.query(`UPDATE articulos SET stock = -999999999 WHERE id = $1`, [desbordable])
    const numeroAntes = await enTransaccionDeTenant(tenantId, async (tx) =>
      (await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } })).proximoNumeroVenta,
    )

    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: desbordable, cantidad: d('1000') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000000'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'FUERA_DE_RANGO' })

    const numeroDespues = await enTransaccionDeTenant(tenantId, async (tx) =>
      (await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } })).proximoNumeroVenta,
    )
    expect(numeroDespues).toBe(numeroAntes)

    // Y tampoco quedó nada de lo que sí se había escrito antes del desborde.
    const { movs, items } = await enTransaccionDeTenant(tenantId, async (tx) => ({
      movs: await tx.movimientoStock.findMany({ where: { articuloId: desbordable } }),
      items: await tx.ventaItem.findMany({ where: { articuloId: desbordable } }),
    }))
    // El único movimiento es el COSTO que el `beforeAll` le cargó para que se
    // pueda vender: nada de la venta que desbordó.
    expect(movs.map((m) => m.motivo)).toEqual(['COSTO'])
    expect(items).toHaveLength(0)
    expect(await stockDe(desbordable)).toBe('-999999999')
  })

  // Las FKs de Postgres NO alcanzan para esto: sus triggers corren como dueño de
  // la tabla referenciada, y el dueño está exento de RLS mientras no haya FORCE
  // ROW LEVEL SECURITY. O sea que la fila entraba, y el que lo pagaba era el
  // OTRO negocio: a partir de ahí no podía borrar a su propio cliente, porque el
  // onDelete Restrict se lo impedía nombrando una fila que RLS le esconde.
  it('rechaza un clienteId de otro tenant, y acepta el propio', async () => {
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        clienteId: clienteAjeno,
        items: [{ articuloId: remera, cantidad: d('1') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'CLIENTE_INEXISTENTE' })

    // La otra mitad: si el chequeo rechazara TODO clienteId, el assert de arriba
    // pasaría igual y no probaría nada sobre tenants.
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      clienteId: clientePropio,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })
    const venta = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.venta.findUniqueOrThrow({ where: { id } }),
    )
    expect(venta.clienteId).toBe(clientePropio)

    // Y la consecuencia que se medía en el review: el otro tenant sigue pudiendo
    // borrar a su cliente, porque ninguna venta ajena quedó apuntándole.
    await expect(
      owner.query('DELETE FROM clientes WHERE id = $1', [clienteAjeno]),
    ).resolves.toBeDefined()
  })

  it('rechaza un usuarioId de otro tenant', async () => {
    await expect(
      crearVenta({
        tenantId,
        usuarioId: usuarioAjeno,
        items: [{ articuloId: remera, cantidad: d('1') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'USUARIO_INEXISTENTE' })
  })

  // El caso exacto que se midió: `1.0005` a $1000 validaba contra un pago de
  // 1000,50 y la fila guardada terminaba diciendo `1.001 × 1000 = 1001`. La
  // venta no explicaba su propio total y el motor reportaba éxito. Se rechaza en
  // vez de recortar: ver el porqué en `excedeEscala`, en lib/ventas/totales.ts.
  it('rechaza una cantidad con más decimales de los que la columna guarda', async () => {
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: remera, cantidad: d('1.0005') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000.50'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'ESCALA_EXCEDIDA' })
  })

  // La otra mitad, y no es redundante: si el chequeo mirara los decimales
  // ESCRITOS en vez de los significativos, `1.000` —tres ceros de cola, que es
  // como sale de un input de moneda— se rechazaría sin motivo.
  it('acepta la escala exacta de la columna, ceros de cola incluidos', async () => {
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1.000') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000.00'), cotizacion: d('1.0000') }],
    })
    expect(id).toBeTruthy()
  })

  it('rechaza un monto con más de dos decimales', async () => {
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: remera, cantidad: d('1') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000.005'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'ESCALA_EXCEDIDA' })
  })

  it('rechaza una cotización con más de cuatro decimales', async () => {
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: remera, cantidad: d('1') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'USD', base: d('1'), cotizacion: d('1000.00005') }],
      }),
    ).rejects.toMatchObject({ codigo: 'ESCALA_EXCEDIDA' })
  })

  // Cierra contra el total y aun así es mentira: la caja va a pedir 900 mil
  // pesos en efectivo que nunca entraron. Una devolución es una venta anulada,
  // no un pago en negativo.
  it('rechaza un pago negativo aunque la suma cierre', async () => {
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: remera, cantidad: d('1') }],
        pagos: [
          { medio: 'EFECTIVO', moneda: 'ARS', base: d('900000'), cotizacion: d('1') },
          { medio: 'TARJETA_DEBITO', moneda: 'ARS', base: d('-899000'), cotizacion: d('1') },
        ],
      }),
    ).rejects.toMatchObject({ codigo: 'MONTO_INVALIDO' })
  })

  // Sin cotización no se puede reconstruir a qué valor se tomó el dólar, que es
  // exactamente para lo que el campo existe.
  it('rechaza una cotización en cero', async () => {
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: remera, cantidad: d('1') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'USD', base: d('1'), cotizacion: d('0') }],
      }),
    ).rejects.toMatchObject({ codigo: 'COTIZACION_INVALIDA' })
  })

  it('rechaza un artículo que no existe', async () => {
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: '00000000-0000-7000-8000-000000000000', cantidad: d('1') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'ARTICULO_INEXISTENTE' })
  })

  it('rechaza una venta sin ítems', async () => {
    await expect(
      crearVenta({ tenantId, usuarioId, items: [], pagos: [] }),
    ).rejects.toMatchObject({ codigo: 'SIN_ITEMS' })
  })

  it('rechaza cantidad cero', async () => {
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: remera, cantidad: d('0') }],
        pagos: [],
      }),
    ).rejects.toMatchObject({ codigo: 'CANTIDAD_INVALIDA' })
  })

  it('rechaza cantidad negativa', async () => {
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: remera, cantidad: d('-1') }],
        pagos: [],
      }),
    ).rejects.toMatchObject({ codigo: 'CANTIDAD_INVALIDA' })
  })

  // Decisión de negocio explícita del spec: el cliente está parado en el
  // mostrador y la plata es real. Arranca poniendo el stock en 1 con un
  // UPDATE directo: sin eso, el test depende de que los casos anteriores
  // hayan dejado a `remera` con poco stock, y reordenarlos lo rompería sin
  // que el motor tenga ningún bug.
  it('permite dejar el stock negativo', async () => {
    await owner.query(`UPDATE articulos SET stock = 1 WHERE id = $1`, [remera])

    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1000') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000000'), cotizacion: d('1') }],
    })
    expect(id).toBeTruthy()
    expect(new Prisma.Decimal(await stockDe(remera)).isNegative()).toBe(true)
  })

  // La prueba del UPDATE relativo. Con `SET stock = $leido - $cantidad` una de
  // las dos se pierde y este test lo detecta.
  it('dos ventas simultáneas del mismo artículo no se pisan', async () => {
    const antes = new Prisma.Decimal(await stockDe(remera))
    const venta = () =>
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: remera, cantidad: d('1') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
      })

    await Promise.all([venta(), venta(), venta(), venta()])

    expect(new Prisma.Decimal(await stockDe(remera)).toString()).toBe(
      antes.minus(4).toString(),
    )
  })

  // La reconciliación que justifica tener el campo denormalizado. Es un test y
  // no una intención — ver el comentario de `Articulo.stock` en
  // `prisma/schema.prisma`, que promete exactamente esto.
  //
  // Corre sobre `recon`, un artículo que SÓLO se toca a través del motor.
  // Usar `remera` no serviría: otros tests le escriben el stock con UPDATE
  // directo para armar su escenario, y eso rompe la invariante a propósito —
  // el test daría rojo por el andamiaje del test, no por un bug del motor.
  //
  // Ahora que `ajustarStock` existe (Task 5), el test ejercita las DOS vías de
  // movimiento antes de reconciliar: un ingreso de 40 y una venta de 7.5. Si
  // sólo probara una de las dos, no distinguiría un bug que afecte a la otra.
  it('el stock cierra contra la suma de sus movimientos', async () => {
    await ajustarStock({
      tenantId,
      articuloId: recon,
      delta: d('40'),
      motivo: 'INGRESO',
      usuarioId,
      nota: 'stock inicial para la reconciliación',
    })
    await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: recon, cantidad: d('7.5') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('750'), cotizacion: d('1') }],
    })

    const { stock, suma } = await enTransaccionDeTenant(tenantId, async (tx) => {
      const a = await tx.articulo.findUniqueOrThrow({ where: { id: recon } })
      const agg = await tx.movimientoStock.aggregate({
        where: { articuloId: recon },
        _sum: { delta: true },
      })
      return { stock: a.stock, suma: agg._sum.delta ?? new Prisma.Decimal(0) }
    })
    expect(stock.toString()).toBe(suma.toString())
    expect(stock.toString()).toBe('32.5')
  })

  it('guarda el detalle, saneado', async () => {
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
      detalle: '  Lo retira el hermano el jueves  ',
    })

    const venta = await enTransaccionDeTenant(tenantId, (tx) =>
      tx.venta.findUniqueOrThrow({ where: { id } }),
    )
    expect(venta.detalle).toBe('Lo retira el hermano el jueves')
  })

  // El caso por defecto: la enorme mayoría de las ventas no anota nada, y las
  // tres formas de decirlo tienen que llegar a la misma fila.
  it('sin detalle, o con uno vacío, la venta queda en NULL', async () => {
    const sinCampo = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })
    const conEspacios = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
      detalle: '   ',
    })

    const ventas = await enTransaccionDeTenant(tenantId, (tx) =>
      tx.venta.findMany({ where: { id: { in: [sinCampo.id, conEspacios.id] } } }),
    )
    expect(ventas).toHaveLength(2)
    for (const v of ventas) expect(v.detalle).toBeNull()
  })

  // Se corta y NO se rechaza: un cartel rojo en el mostrador por una nota
  // larga sería frenar un cobro por lo único de esa pantalla que no es plata.
  it('un detalle larguísimo se corta en el tope y la venta se cobra igual', async () => {
    const { TOPE_DETALLE } = await import('@/lib/ventas/detalle')
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
      detalle: 'x'.repeat(TOPE_DETALLE + 200),
    })

    const venta = await enTransaccionDeTenant(tenantId, (tx) =>
      tx.venta.findUniqueOrThrow({ where: { id } }),
    )
    expect(venta.detalle).toHaveLength(TOPE_DETALLE)
  })

  it('los números de venta son correlativos y sin huecos', async () => {
    const numeros = await enTransaccionDeTenant(tenantId, async (tx) =>
      (await tx.venta.findMany({ orderBy: { numero: 'asc' } })).map((v) => v.numero),
    )
    // Sin esta línea el test pasa con CERO ventas: `[]` es igual a `[]`. Es la
    // misma trampa que test/rls-cobertura.test.ts ya documenta — una aserción
    // que se cumple por vacío no prueba nada, y encima tapa el caso en que las
    // ventas dejaron de escribirse.
    expect(numeros.length, 'no hay ventas; los tests de arriba no escribieron nada').toBeGreaterThan(0)
    expect(numeros).toEqual(numeros.map((_, i) => i + 1))
  })
})

describe('cobrar con un plan de pago', () => {
  /** La venta con sus pagos, leída desde la transacción del tenant. */
  async function ventaConPagos(id: string) {
    return enTransaccionDeTenant(tenantId, async (tx) =>
      tx.venta.findUniqueOrThrow({ where: { id }, include: { pagos: true } }),
    )
  }

  // Diez remeras de 1000: 10.000 de mercadería, que es el total redondo con el
  // que se leen a ojo los porcentajes de todos los casos de abajo. Función y no
  // constante porque `remera` se resuelve recién en el `beforeAll`.
  const items = () => [{ articuloId: remera, cantidad: d('10') }]

  it('un plan del 25 % cobra 25 % más, y la venta guarda el recargo', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: 'Crédito 3 cuotas',
      medio: 'TARJETA_CREDITO',
      cuotas: 3,
      recargoPorcentaje: d('25'),
    })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: items(),
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('10000'),
          cotizacion: d('1'),
          planId: plan.id,
        },
      ],
    })

    const venta = await ventaConPagos(id)
    // La mercadería NO cambia: el margen del artículo se sigue midiendo contra
    // el precio de lista.
    expect(venta.total.toString()).toBe('10000')
    expect(venta.recargo.toString()).toBe('2500')
    expect(venta.pagos[0].monto.toString()).toBe('12500')
    expect(venta.pagos[0].recargo.toString()).toBe('2500')
    expect(venta.pagos[0].planDePagoId).toBe(plan.id)
  })

  it('un plan con porcentaje negativo descuenta', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: 'Contado',
      medio: 'EFECTIVO',
      cuotas: 1,
      recargoPorcentaje: d('-10'),
    })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: items(),
      pagos: [
        { medio: 'EFECTIVO', moneda: 'ARS', base: d('10000'), cotizacion: d('1'), planId: plan.id },
      ],
    })

    const venta = await ventaConPagos(id)
    expect(venta.recargo.toString()).toBe('-1000')
    expect(venta.pagos[0].monto.toString()).toBe('9000')
  })

  it('pago partido: el recargo cae SÓLO sobre la parte financiada', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: 'Crédito 6 cuotas',
      medio: 'TARJETA_CREDITO',
      cuotas: 6,
      recargoPorcentaje: d('40'),
    })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: items(),
      pagos: [
        { medio: 'EFECTIVO', moneda: 'ARS', base: d('4000'), cotizacion: d('1') },
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('6000'),
          cotizacion: d('1'),
          planId: plan.id,
        },
      ],
    })

    const venta = await ventaConPagos(id)
    expect(venta.total.toString()).toBe('10000')
    // 40 % de 6.000, no de 10.000: los 4.000 en efectivo no pagan el costo de
    // la tarjeta. Si el recargo se aplicara a la venta entera, acá diría 4000.
    expect(venta.recargo.toString()).toBe('2400')
    const enEfectivo = venta.pagos.find((p) => p.medio === 'EFECTIVO')!
    expect(enEfectivo.monto.toString()).toBe('4000')
    expect(enEfectivo.recargo.toString()).toBe('0')
    const conTarjeta = venta.pagos.find((p) => p.medio === 'TARJETA_CREDITO')!
    expect(conTarjeta.monto.toString()).toBe('8400')
    expect(conTarjeta.recargo.toString()).toBe('2400')
  })

  it('sin plan, todo sigue exactamente como antes', async () => {
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: items(),
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('10000'), cotizacion: d('1') }],
    })

    const venta = await ventaConPagos(id)
    expect(venta.recargo.toString()).toBe('0')
    expect(venta.pagos[0].monto.toString()).toBe('10000')
    expect(venta.pagos[0].recargo.toString()).toBe('0')
    expect(venta.pagos[0].planDePagoId).toBeNull()
  })

  it('rechaza un plan que no existe', async () => {
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: items(),
        pagos: [
          {
            medio: 'TARJETA_CREDITO',
            moneda: 'ARS',
            base: d('10000'),
            cotizacion: d('1'),
            planId: '00000000-0000-7000-8000-000000000000',
          },
        ],
      }),
    ).rejects.toMatchObject({ codigo: 'PLAN_INEXISTENTE' })
  })

  // El MENSAJE y no sólo el código: `traducir` (app/(app)/vender/acciones.ts)
  // muestra `e.message` tal cual en el cartel del mostrador, así que este texto
  // es copy de producto y no un detalle de log. Llevaba el UUID del plan
  // adentro, que no le dice nada a quien está cobrando ni le indica qué hacer.
  it('el mensaje que ve el mostrador no lleva el id adentro, y dice qué hacer', async () => {
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: items(),
        pagos: [
          {
            medio: 'TARJETA_CREDITO',
            moneda: 'ARS',
            base: d('10000'),
            cotizacion: d('1'),
            planId: '00000000-0000-7000-8000-000000000000',
          },
        ],
      }),
    ).rejects.toMatchObject({
      codigo: 'PLAN_INEXISTENTE',
      message: 'Ese plan de pago ya no está disponible. Recargá la pantalla y elegí otro.',
    })
  })

  it('rechaza un plan desactivado', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: 'Viejo',
      medio: 'TARJETA_CREDITO',
      cuotas: 3,
      recargoPorcentaje: d('20'),
    })
    await desactivarPlan({ tenantId, id: plan.id })

    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: items(),
        pagos: [
          {
            medio: 'TARJETA_CREDITO',
            moneda: 'ARS',
            base: d('10000'),
            cotizacion: d('1'),
            planId: plan.id,
          },
        ],
      }),
    ).rejects.toMatchObject({ codigo: 'PLAN_INEXISTENTE' })
  })

  it('rechaza un plan de OTRO tenant', async () => {
    const ajeno = await crearPlan({
      tenantId: otroTenantId,
      nombre: 'Ajeno',
      medio: 'TARJETA_CREDITO',
      cuotas: 3,
      recargoPorcentaje: d('20'),
    })

    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: items(),
        pagos: [
          {
            medio: 'TARJETA_CREDITO',
            moneda: 'ARS',
            base: d('10000'),
            cotizacion: d('1'),
            planId: ajeno.id,
          },
        ],
      }),
    ).rejects.toMatchObject({ codigo: 'PLAN_INEXISTENTE' })
  })

  it('rechaza un plan de crédito en un pago en efectivo', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: 'Crédito 12 cuotas',
      medio: 'TARJETA_CREDITO',
      cuotas: 12,
      recargoPorcentaje: d('60'),
    })

    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: items(),
        pagos: [
          { medio: 'EFECTIVO', moneda: 'ARS', base: d('10000'), cotizacion: d('1'), planId: plan.id },
        ],
      }),
    ).rejects.toMatchObject({ codigo: 'PLAN_NO_CORRESPONDE' })
  })

  // La otra mitad del mismo guard, y la que NO se veía mirando la moneda —
  // párrafo escrito en pasado a propósito, porque describe cómo era ANTES de
  // Task 3 y hoy ya no es cierto: el invariante medía `base × cotizacion`
  // mientras el recargo se calculaba sobre `base` a secas, así que las dos
  // mitades sólo hablaban del mismo número con la cotización en 1, y un pago en
  // pesos "a cotización 2" con plan sub-cobraba el recargo. La pantalla nunca
  // lo mandaba —en ARS ni dibujaba el campo—, un POST armado a mano sí.
  // Task 3 (2026-08-29) le sacó esa mitad a la guarda: antes rechazaba
  // moneda ≠ ARS O cotización ≠ 1, ahora sólo la moneda (ver el comentario de
  // `PLAN_EN_DOLARES` en crear.ts). Un pago ARS que cubre el total en ARS
  // ignora la cotización —no hay ningún cruce de moneda que multiplicar—, así
  // que una cotización rara ya no es un caso especial: el pago simplemente
  // aporta su `base` tal cual, no cierra contra el total, y el invariante
  // general (`PAGOS_NO_CIERRAN`) es quien lo frena.
  it('un plan en un pago en pesos ignora la cotización: si no cierra, no cierra por el invariante general', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: 'Contado con cotización rara',
      medio: 'EFECTIVO',
      cuotas: 1,
      recargoPorcentaje: d('-10'),
    })

    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: items(),
        pagos: [
          { medio: 'EFECTIVO', moneda: 'ARS', base: d('5000'), cotizacion: d('2'), planId: plan.id },
        ],
      }),
    ).rejects.toMatchObject({ codigo: 'PAGOS_NO_CIERRAN' })
  })

  it('rechaza un plan en un pago en dólares', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: 'Contado dólar',
      medio: 'EFECTIVO',
      cuotas: 1,
      recargoPorcentaje: d('-10'),
    })

    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: items(),
        pagos: [
          { medio: 'EFECTIVO', moneda: 'USD', base: d('10'), cotizacion: d('1000'), planId: plan.id },
        ],
      }),
    ).rejects.toMatchObject({ codigo: 'PLAN_EN_DOLARES' })
  })

  // Task 8 (las ventas muestran el recargo): `app/(app)/ventas/[id]/page.tsx`
  // pide el plan de cada pago SIN filtrar por `desactivadoEn` — la FK
  // `Pago.planDePagoId` es `Restrict` y la baja es lógica (Task 1), así que la
  // fila sigue estando. Este test ejercita el mecanismo de verdad, con la
  // MISMA forma de `select` que usa esa pantalla: una venta de marzo tiene
  // que seguir diciendo con qué plan se cobró, aunque el local ya haya dado
  // de baja ese plan para hoy.
  it('un plan dado de baja sigue apareciendo en el detalle de la venta que lo usó', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: 'Crédito 18 cuotas',
      medio: 'TARJETA_CREDITO',
      cuotas: 18,
      recargoPorcentaje: d('60'),
    })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: items(),
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('10000'),
          cotizacion: d('1'),
          planId: plan.id,
        },
      ],
    })

    await desactivarPlan({ tenantId, id: plan.id })

    const venta = await prismaParaTenant(tenantId).venta.findUniqueOrThrow({
      where: { id },
      select: { pagos: { select: { plan: { select: { nombre: true, cuotas: true } } } } },
    })
    expect(venta.pagos[0].plan).not.toBeNull()
    expect(venta.pagos[0].plan?.nombre).toBe('Crédito 18 cuotas')
    expect(venta.pagos[0].plan?.cuotas).toBe(18)
  })

  // Task 2 del ciclo de editar-venta: `Pago.porcentaje` congela el porcentaje
  // del plan, no sólo el recargo en pesos. Las tres primeras pruebas van
  // directo contra `resolverPagosConRecargo`, que es pura salvo la consulta
  // de planes — no hace falta pasar por `crearVenta` para ejercitar
  // `porcentajesPrevios`.
  it('resolverPagosConRecargo: un plan que la venta YA tenía conserva su porcentaje', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: 'Crédito congelado',
      medio: 'TARJETA_CREDITO',
      cuotas: 12,
      recargoPorcentaje: d('45'),
    })
    // El plan está hoy en 45 %; la venta lo había congelado en 40 %.
    await enTransaccionDeTenant(tenantId, async (tx) => {
      const previos = new Map([[plan.id, d('40')]])
      const [pago] = await resolverPagosConRecargo(
        tx,
        normalizarPagos([
          {
            medio: 'TARJETA_CREDITO',
            moneda: 'ARS',
            base: d('1000'),
            cotizacion: d('1'),
            planId: plan.id,
          },
        ]),
        previos,
      )
      expect(pago.porcentaje?.toString()).toBe('40')
      expect(pago.recargo.toString()).toBe('400')
      expect(pago.monto.toString()).toBe('1400')
    })
  })

  it('resolverPagosConRecargo: un plan que NO estaba en la venta entra con el porcentaje de hoy', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: 'Crédito de hoy',
      medio: 'TARJETA_CREDITO',
      cuotas: 12,
      recargoPorcentaje: d('45'),
    })
    await enTransaccionDeTenant(tenantId, async (tx) => {
      const [pago] = await resolverPagosConRecargo(
        tx,
        normalizarPagos([
          {
            medio: 'TARJETA_CREDITO',
            moneda: 'ARS',
            base: d('1000'),
            cotizacion: d('1'),
            planId: plan.id,
          },
        ]),
        new Map(),
      )
      // El porcentaje vigente del plan, no uno viejo: sin entrada previa para
      // este plan, es un cobro nuevo.
      expect(pago.porcentaje?.toString()).toBe('45')
      expect(pago.recargo.toString()).toBe('450')
    })
  })

  it('resolverPagosConRecargo: sin plan no hay porcentaje ni recargo', async () => {
    await enTransaccionDeTenant(tenantId, async (tx) => {
      const [pago] = await resolverPagosConRecargo(
        tx,
        normalizarPagos([
          { medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') },
        ]),
      )
      expect(pago.porcentaje).toBeNull()
      expect(pago.recargo.toString()).toBe('0')
    })
  })

  it('crearVenta congela el porcentaje del plan en el pago', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: 'Crédito 45',
      medio: 'TARJETA_CREDITO',
      cuotas: 12,
      recargoPorcentaje: d('45'),
    })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('1000'),
          cotizacion: d('1'),
          planId: plan.id,
        },
      ],
    })
    const pagos = await prismaParaTenant(tenantId).pago.findMany({ where: { ventaId: id } })
    expect(pagos[0].porcentaje?.toString()).toBe('45')
  })
})

describe('crearVenta con unidades identificadas (IMEI)', () => {
  // `crearArticulo` de lib/inventario/articulos.ts pide tenantId/usuarioId y
  // no sirve para armar un artículo sin serie de una línea, así que este
  // describe se hace el suyo propio, con firma posicional — mismo patrón que
  // el describe de dólares de arriba, que también sombrea el `crearArticulo`
  // importado en vez de reusarlo.
  async function crearArticulo(nombre: string, stock: string, precio: string) {
    const a = await enTransaccionDeTenant(tenantId, (tx) =>
      tx.articulo.create({
        data: {
          tenantId,
          sku: `SKU-${crypto.randomUUID()}`,
          nombre,
          tipo: 'PRODUCTO',
          precio: d(precio),
          stock: d(stock),
        },
      }),
    )
    // Sin costo no se vende (ciclo de cargar costo).
    await conCosto(a.id)
    return a
  }

  /** Un artículo que YA lleva serie, con una unidad libre IDENTIFICADA por
   *  cada IMEI de la lista. Ya NO pasa por `prenderSerie` —que desde el ciclo
   *  "unidades sin identificar" no acepta ningún IMEI puntual, sólo crea
   *  unidades sin identificar—, así que arma el mismo estado con la pieza que
   *  `prenderSerie` usa por dentro: `crearUnidadesEnTx` más el
   *  `llevaSerie: true` que dejaría el switch. */
  async function crearArticuloConSerie(nombre: string, imeis: string[], precio: string) {
    const a = await crearArticulo(nombre, imeis.length.toString(), precio)
    await enTransaccionDeTenant(tenantId, async (tx) => {
      await crearUnidadesEnTx(tx, { tenantId, articuloId: a.id, imeis, usuarioId })
      await tx.articulo.update({ where: { id: a.id }, data: { llevaSerie: true } })
    })
    return a
  }

  async function leerArticulo(articuloId: string) {
    return enTransaccionDeTenant(tenantId, (tx) =>
      tx.articulo.findUniqueOrThrow({ where: { id: articuloId } }),
    )
  }

  async function leerUnidad(unidadId: string) {
    return enTransaccionDeTenant(tenantId, (tx) =>
      tx.unidadDeArticulo.findUniqueOrThrow({ where: { id: unidadId } }),
    )
  }

  async function movimientosDe(articuloId: string) {
    return enTransaccionDeTenant(tenantId, (tx) =>
      tx.movimientoStock.findMany({ where: { articuloId }, orderBy: { creadoEn: 'asc' } }),
    )
  }

  it('vender un artículo con serie descuenta el stock y marca la unidad', async () => {
    const a = await crearArticuloConSerie('iPhone 13', ['P1', 'P2'], '500000')
    const [p1] = await unidadesLibres(tenantId, a.id)

    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: p1.id }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
    })

    expect((await leerArticulo(a.id)).stock.toString()).toBe('1')
    expect((await unidadesLibres(tenantId, a.id)).map((u) => u.imei)).toEqual(['P2'])
    expect((await leerUnidad(p1.id)).ventaId).toBe(venta.id)
  })

  // Dos equipos del MISMO modelo en una sola venta, que es el carrito que
  // `CANTIDAD_CON_SERIE` vuelve obligatorio (dos teléfonos son dos líneas) y
  // el que produce la secuencia de locks `u1, A, u2, A` que el hallazgo I3
  // desarmó. Después del arreglo son dos bucles —todas las unidades primero,
  // todos los artículos después— y el resultado no cambia: las dos unidades
  // salen, el stock baja dos, y quedan dos movimientos, uno por unidad.
  it('dos unidades del mismo artículo en una venta: las dos salen y el stock baja dos', async () => {
    const a = await crearArticuloConSerie('iPhone 13 x2', ['P3', 'P4'], '500000')
    const [p3, p4] = await unidadesLibres(tenantId, a.id)

    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [
        { articuloId: a.id, cantidad: d('1'), unidadId: p3.id },
        { articuloId: a.id, cantidad: d('1'), unidadId: p4.id },
      ],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000000'), cotizacion: d('1') }],
    })

    expect((await leerArticulo(a.id)).stock.toString()).toBe('0')
    expect(await unidadesLibres(tenantId, a.id)).toHaveLength(0)
    expect((await leerUnidad(p3.id)).ventaId).toBe(venta.id)
    expect((await leerUnidad(p4.id)).ventaId).toBe(venta.id)

    const movs = (await movimientosDe(a.id)).filter((m) => m.motivo === 'VENTA')
    expect(movs).toHaveLength(2)
    expect(movs.map((m) => m.unidadId).sort()).toEqual([p3.id, p4.id].sort())
  })

  it('un artículo con serie sin unidadId se rechaza', async () => {
    const a = await crearArticuloConSerie('iPhone 14', ['Q1'], '500000')
    await expect(
      crearVenta({
        tenantId, usuarioId,
        items: [{ articuloId: a.id, cantidad: d('1') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
      }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'UNIDAD_REQUERIDA' }))
  })

  it('un artículo con serie con cantidad 2 se rechaza: dos equipos son dos líneas', async () => {
    const a = await crearArticuloConSerie('iPhone 15', ['R1', 'R2'], '500000')
    const [r1] = await unidadesLibres(tenantId, a.id)
    await expect(
      crearVenta({
        tenantId, usuarioId,
        items: [{ articuloId: a.id, cantidad: d('2'), unidadId: r1.id }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000000'), cotizacion: d('1') }],
      }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'CANTIDAD_CON_SERIE' }))
  })

  it('un artículo SIN serie con unidadId se rechaza, no se ignora', async () => {
    const conSerie = await crearArticuloConSerie('iPhone 12', ['S1'], '500000')
    const [s1] = await unidadesLibres(tenantId, conSerie.id)
    const sinSerie = await crearArticulo('Funda', '10', '10000')
    await expect(
      crearVenta({
        tenantId, usuarioId,
        items: [{ articuloId: sinSerie.id, cantidad: d('1'), unidadId: s1.id }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('10000'), cotizacion: d('1') }],
      }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'UNIDAD_NO_CORRESPONDE' }))
  })

  it('una unidad de OTRO artículo se rechaza', async () => {
    const a = await crearArticuloConSerie('iPhone 11', ['T1'], '500000')
    const b = await crearArticuloConSerie('iPhone X', ['U1'], '400000')
    const [u1] = await unidadesLibres(tenantId, b.id)
    await expect(
      crearVenta({
        tenantId, usuarioId,
        items: [{ articuloId: a.id, cantidad: d('1'), unidadId: u1.id }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
      }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'UNIDAD_INEXISTENTE' }))
  })

  it('la misma unidad dos veces en el mismo carrito se rechaza', async () => {
    const a = await crearArticuloConSerie('iPhone XR', ['V1'], '500000')
    const [v1] = await unidadesLibres(tenantId, a.id)
    await expect(
      crearVenta({
        tenantId, usuarioId,
        items: [
          { articuloId: a.id, cantidad: d('1'), unidadId: v1.id },
          { articuloId: a.id, cantidad: d('1'), unidadId: v1.id },
        ],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000000'), cotizacion: d('1') }],
      }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'UNIDAD_REPETIDA' }))
  })

  it('una unidad ya vendida se rechaza, y no deja nada a medias', async () => {
    const a = await crearArticuloConSerie('iPhone SE', ['W1'], '500000')
    const [w1] = await unidadesLibres(tenantId, a.id)
    const pagos = [{ medio: 'EFECTIVO' as const, moneda: 'ARS' as const, base: d('500000'), cotizacion: d('1') }]
    const primera = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: w1.id }],
      pagos,
    })
    await expect(
      crearVenta({ tenantId, usuarioId, items: [{ articuloId: a.id, cantidad: d('1'), unidadId: w1.id }], pagos }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'UNIDAD_NO_DISPONIBLE' }))

    // El intento rechazado no tocó nada: la unidad sigue de la PRIMERA venta,
    // no de la segunda, y el stock no volvió a bajar.
    expect((await leerUnidad(w1.id)).ventaId).toBe(primera.id)
    expect((await leerArticulo(a.id)).stock.toString()).toBe('0')
  })

  it('DOS CAJAS vendiendo la misma unidad al mismo tiempo: una sola cobra', async () => {
    // Este par NO ejercita el UPDATE condicional de la unidad: las dos
    // `crearVenta` son del MISMO tenant, y `proximoNumero` —adentro de
    // `crearVenta`, antes de tocar cualquier unidad— toma el lock exclusivo de
    // la fila del tenant hasta el commit. La segunda transacción se queda
    // esperando ahí, y cuando reanuda ve, bajo READ COMMITTED, el estado ya
    // comiteado de la primera: aunque el `updateMany` de la unidad fuera un
    // `findFirst` + `update` sin condición, este test seguiría en verde. Lo
    // que sí verifica, y vale la pena verificar, es el RESULTADO: una sola
    // venta gana, el stock baja una sola vez. El test que ejercita el
    // mecanismo de verdad es el de abajo, contra `darDeBajaUnidad`, que no
    // comparte ningún lock con `crearVenta`.
    const a = await crearArticuloConSerie('iPhone 13 Pro', ['X1'], '500000')
    const [x1] = await unidadesLibres(tenantId, a.id)
    const items = [{ articuloId: a.id, cantidad: d('1'), unidadId: x1.id }]
    const pagos = [{ medio: 'EFECTIVO' as const, moneda: 'ARS' as const, base: d('500000'), cotizacion: d('1') }]

    const resultados = await Promise.allSettled([
      crearVenta({ tenantId, usuarioId, items, pagos }),
      crearVenta({ tenantId, usuarioId, items, pagos }),
    ])

    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(resultados.filter((r) => r.status === 'rejected')).toHaveLength(1)
    // Y el stock bajó UNA sola vez.
    expect((await leerArticulo(a.id)).stock.toString()).toBe('0')
  })

  it('crearVenta contra darDeBajaUnidad sobre la misma unidad: gana una sola (smoke, no discrimina el mecanismo)', async () => {
    // NO discrimina entre el UPDATE condicional y un `findFirst` + `update`
    // sin condición: en la práctica `darDeBajaUnidad` —dos idas y vueltas
    // hasta su propio `updateMany`— termina y comitea mucho antes de que
    // `crearVenta` —seis o siete idas y vueltas antes de llegar a la unidad:
    // validaciones, `findMany` de artículos, el UPDATE de `proximoNumero`,
    // `venta.create`, ítems, pagos— toque la fila. Las dos escrituras no
    // llegan a solaparse nunca, así que un `findFirst` acá vería el estado ya
    // comiteado de la baja e igual se rechazaría, sin necesitar el WHERE
    // condicional en la escritura. Sirve como smoke test de que los dos
    // caminos de baja de una unidad coexisten sin romperse mutuamente, pero
    // el test que fuerza el solape real —y que si se reemplaza el UPDATE
    // condicional por `findFirst` + `update` falla de verdad— es el de abajo.
    const a = await crearArticuloConSerie('iPhone 13 mini', ['Y1'], '500000')
    const [y1] = await unidadesLibres(tenantId, a.id)
    const items = [{ articuloId: a.id, cantidad: d('1'), unidadId: y1.id }]
    const pagos = [{ medio: 'EFECTIVO' as const, moneda: 'ARS' as const, base: d('500000'), cotizacion: d('1') }]

    const [venta, baja] = await Promise.allSettled([
      crearVenta({ tenantId, usuarioId, items, pagos }),
      darDeBajaUnidad({ tenantId, unidadId: y1.id, usuarioId, nota: 'pantalla rota' }),
    ])

    // Gana uno solo, cualquiera de los dos.
    const ganadores = [venta, baja].filter((r) => r.status === 'fulfilled')
    expect(ganadores).toHaveLength(1)

    const unidad = await leerUnidad(y1.id)
    // El stock baja en los dos caminos (VENTA o AJUSTE por baja), así que
    // termina en 0 gane quien gane — es lo que hace que el assert de abajo no
    // tenga que ramificar sobre cuál ganó para juzgar el número.
    expect((await leerArticulo(a.id)).stock.toString()).toBe('0')
    if (venta.status === 'fulfilled') {
      expect(baja.status).toBe('rejected')
      expect(unidad.ventaId).toBe(venta.value.id)
      expect(unidad.bajaEn).toBeNull()
    } else {
      expect(baja.status).toBe('fulfilled')
      expect(unidad.ventaId).toBeNull()
      expect(unidad.bajaEn).not.toBeNull()
    }
  })

  it(
    'crearVenta bloqueada por una baja ya comiteada de la misma unidad: se rechaza sin escribir nada',
    async () => {
      // ÉSTE es el que fuerza el solape que el test de arriba no logra. Un
      // tercer actor —el OWNER, dueño de la tabla y por lo tanto sin
      // FORCE ROW LEVEL SECURITY de por medio— deja EXACTAMENTE lo que
      // `darDeBajaUnidad` deja, pero sin comitear: eso toma el lock de la
      // fila de la unidad y lo retiene. Mientras el lock está tomado,
      // arrancamos `crearVenta` sin esperarla: corre sus validaciones, toma
      // el lock del tenant vía `proximoNumero`, crea la venta, y recién ahí
      // se topa con la fila de la unidad — BLOQUEADA detrás del lock del
      // owner. Sólo cuando el owner comitea, `crearVenta` puede continuar, y
      // lo hace viendo el `baja_en` ya escrito.
      //
      // Es la única forma determinística de garantizar el solape: sin este
      // tercer actor, `darDeBajaUnidad` (dos idas y vueltas) siempre termina
      // antes de que `crearVenta` (seis o siete) llegue a la unidad, y un
      // `findFirst` + `update` roto pasaría iguales — es lo que probó el
      // test de arriba, y por lo que su comentario dice que no discrimina.
      // Acá si el UPDATE fuera un `findFirst` + `update` sin condición: el
      // `findFirst` correría ANTES del commit del owner, vería la unidad
      // libre, y al reanudar (ya con la baja comiteada) escribiría la venta
      // IGUAL — la unidad quedaría vendida Y dada de baja a la vez, y el
      // stock bajaría dos veces por la misma unidad física. Lo comprobé
      // haciendo ese cambio a mano, ver el reporte.
      const a = await crearArticuloConSerie('iPhone 13 Pro Max', ['Z1'], '500000')
      const [z1] = await unidadesLibres(tenantId, a.id)
      const items = [{ articuloId: a.id, cantidad: d('1'), unidadId: z1.id }]
      const pagos = [
        { medio: 'EFECTIVO' as const, moneda: 'ARS' as const, base: d('500000'), cotizacion: d('1') },
      ]

      const owner2 = new Client({ connectionString: urlOwner() })
      await owner2.connect()
      let venta: Promise<{ id: string; numero: number }>
      try {
        await owner2.query('BEGIN')
        // Lo mismo que escribe `darDeBajaUnidad`, sin pasar por la función:
        // lo que importa acá es el LOCK de fila que deja la transacción
        // abierta, no el camino de código.
        await owner2.query(
          `UPDATE unidades_articulo SET baja_en = now(), baja_por_id = $1 WHERE id = $2`,
          [usuarioId, z1.id],
        )

        venta = crearVenta({ tenantId, usuarioId, items, pagos })

        // Se espera a que `crearVenta` haya corrido TODO lo que corre antes de
        // tocar la unidad (validaciones, findMany de artículos, proximoNumero,
        // venta.create, ítems, pagos) y haya quedado bloqueada de verdad en el
        // UPDATE de la unidad, detrás del lock de owner2 — no un tiempo fijo
        // que se supone alcanza.
        await esperarBloqueoEn(owner2, 'unidades_articulo')

        await owner2.query('COMMIT')

        await expect(venta).rejects.toThrow(
          expect.objectContaining({ codigo: 'UNIDAD_NO_DISPONIBLE' }),
        )
      } finally {
        // SIEMPRE, pase lo que pase arriba: si algo entre el BEGIN y el
        // COMMIT tira, `venta` queda esperando esta transacción para
        // siempre, y sin este `finally` cuelga la corrida entera en vez de
        // fallar el test. `COMMIT` fuera de una transacción no es un error
        // en Postgres —a lo sumo una advertencia—, así que llamarlo de nuevo
        // acá cuando ya se llamó arriba no rompe nada.
        await owner2.query('COMMIT').catch(() => {})
        await owner2.end()
      }

      // Nada quedó a medias: la unidad sigue dada de baja y NO vendida.
      const unidad = await leerUnidad(z1.id)
      expect(unidad.bajaEn).not.toBeNull()
      expect(unidad.ventaId).toBeNull()
      // El stock queda en el `1` inicial: este test sólo imita el LOCK de
      // fila que deja una baja real —el `UPDATE` de arriba, a mano—, no las
      // otras dos escrituras que hace `darDeBajaUnidad` (el movimiento y el
      // decremento de stock), que ya cubre sin contención el smoke test de
      // arriba. Lo que importa acá es que la venta rechazada no tocó nada: ni
      // la unidad, ni el stock.
      expect((await leerArticulo(a.id)).stock.toString()).toBe('1')
    },
    10_000,
  )

  it('anular devuelve la unidad a la vitrina', async () => {
    const a = await crearArticuloConSerie('iPhone 13 mini', ['Y1'], '500000')
    const [y1] = await unidadesLibres(tenantId, a.id)
    const venta = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: y1.id }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
    })

    await anularVenta({ tenantId, ventaId: venta.id, usuarioId })

    expect((await leerArticulo(a.id)).stock.toString()).toBe('1')
    expect((await unidadesLibres(tenantId, a.id)).map((u) => u.imei)).toEqual(['Y1'])
    expect((await leerUnidad(y1.id)).ventaId).toBeNull()
  })

  it('el movimiento de anulación anota la unidad', async () => {
    const a = await crearArticuloConSerie('iPhone 14 Plus', ['Z1'], '500000')
    const [z1] = await unidadesLibres(tenantId, a.id)
    const venta = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: z1.id }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
    })
    await anularVenta({ tenantId, ventaId: venta.id, usuarioId })

    const movimientos = await movimientosDe(a.id)
    const anulacion = movimientos.find((m) => m.motivo === 'ANULACION_VENTA')
    expect(anulacion?.unidadId).toBe(z1.id)
  })

  it('anular dos veces no devuelve la unidad dos veces', async () => {
    const a = await crearArticuloConSerie('iPhone 15 Pro', ['AA1'], '500000')
    const [aa1] = await unidadesLibres(tenantId, a.id)
    const venta = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: aa1.id }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
    })
    await anularVenta({ tenantId, ventaId: venta.id, usuarioId })
    await anularVenta({ tenantId, ventaId: venta.id, usuarioId })
    expect((await leerArticulo(a.id)).stock.toString()).toBe('1')
    expect(await unidadesLibres(tenantId, a.id)).toHaveLength(1)
  })

  // El caso de borde real que motiva la traducción de P2002 en `anularVenta`:
  // mientras la venta estuvo viva, el local recompró el MISMO equipo y lo
  // cargó de nuevo (el índice parcial lo permite: el IMEI vendido ya no cuenta
  // como "libre"). Liberar la unidad vendida al anular dejaría DOS unidades
  // libres con el mismo IMEI, que es justo lo que ese índice impide. Sin la
  // traducción, esto sale como un P2002 crudo de Prisma —un 500 sin `codigo`—
  // en vez de un `ErrorDeVenta` que le dice al mostrador qué pasó.
  it('anular se rechaza si el mismo IMEI se recargó mientras la venta estaba viva', async () => {
    const a = await crearArticuloConSerie('iPhone 16', ['BB1'], '500000')
    const [bb1] = await unidadesLibres(tenantId, a.id)
    const venta = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: bb1.id }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
    })

    // El mismo IMEI, recargado como un ingreso de mercadería más: el índice
    // parcial sólo mira unidades LIBRES, y `bb1` ya está vendida, así que esta
    // alta no choca contra nada.
    await ingresarStock({ tenantId, articuloId: a.id, imeis: ['BB1'], usuarioId })

    await expect(
      anularVenta({ tenantId, ventaId: venta.id, usuarioId }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'UNIDAD_NO_DISPONIBLE' }))
  })

  // Task 4: el principio del ciclo es que el IMEI se captura cuando el equipo
  // está en la mano, y ese momento es la venta — no antes. `prenderSerie` crea
  // unidades SIN identificar; acá se venden, con y sin capturar el IMEI en el
  // momento de cobrar.
  /** Crea el artículo y le prende la serie con `prenderSerie` —el camino real
   *  por el que hoy nacen unidades sin identificar—, dejando `cuantas` libres
   *  y sin IMEI. */
  async function crearArticuloConStockSinIdentificar(
    nombre: string,
    cuantas: number,
    precio: string,
  ) {
    const a = await crearArticulo(nombre, cuantas.toString(), precio)
    await prenderSerie({ tenantId, articuloId: a.id, usuarioId })
    return a
  }

  it('vender una unidad SIN identificar funciona y no registra IMEI', async () => {
    const a = await crearArticuloConStockSinIdentificar('iPhone 13', 2, '500000')
    const [u] = await unidadesLibres(tenantId, a.id)
    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: u.id }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
    })
    expect((await leerUnidad(u.id)).ventaId).toBe(venta.id)
    expect((await leerUnidad(u.id)).imei).toBeNull()
    expect((await leerArticulo(a.id)).stock.toString()).toBe('1')
  })

  it('con imeiCapturado, la unidad queda identificada por la misma venta', async () => {
    const a = await crearArticuloConStockSinIdentificar('iPhone 14', 1, '500000')
    const [u] = await unidadesLibres(tenantId, a.id)
    await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: u.id, imeiCapturado: '355000000000009' }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
    })
    expect((await leerUnidad(u.id)).imei).toBe('355000000000009')
  })

  // Un `imeiCapturado` vacío o de puros espacios NO es un error: es la
  // ausencia de escaneo, y tiene que valer lo mismo que no mandar el campo.
  it('un imeiCapturado vacío o de sólo espacios se trata como AUSENTE, no como error', async () => {
    const a = await crearArticuloConStockSinIdentificar('iPhone 14 Plus', 1, '500000')
    const [u] = await unidadesLibres(tenantId, a.id)
    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: u.id, imeiCapturado: '   ' }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
    })
    expect((await leerUnidad(u.id)).ventaId).toBe(venta.id)
    expect((await leerUnidad(u.id)).imei).toBeNull()
  })

  // Dos unidades DISTINTAS del mismo carrito, capturando el MISMO IMEI: es un
  // error de carga (escanear la misma caja dos veces) que se detecta ANTES de
  // la transacción, sin consultar la base — mismo momento y mismo código que
  // el chequeo gemelo sobre `unidadId` repetido.
  it('el mismo IMEI capturado dos veces en el carrito se rechaza sin tocar la base', async () => {
    const a = await crearArticuloConStockSinIdentificar('iPhone 14 Pro', 2, '500000')
    const [u1, u2] = await unidadesLibres(tenantId, a.id)
    await expect(
      crearVenta({
        tenantId, usuarioId,
        items: [
          { articuloId: a.id, cantidad: d('1'), unidadId: u1.id, imeiCapturado: '355111111111111' },
          { articuloId: a.id, cantidad: d('1'), unidadId: u2.id, imeiCapturado: '355111111111111' },
        ],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000000'), cotizacion: d('1') }],
      }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'UNIDAD_REPETIDA' }))
    // Ninguna de las dos se tocó: el chequeo corrió antes de abrir la
    // transacción.
    expect((await leerUnidad(u1.id)).ventaId).toBeNull()
    expect((await leerUnidad(u2.id)).ventaId).toBeNull()
  })

  it('un imeiCapturado que ya tiene otra unidad libre rechaza la venta entera', async () => {
    // Y no deja media venta: el stock no se movió.
    const a = await crearArticuloConSerie('iPhone 15', ['355777777777777'], '500000')
    await ingresarStock({ tenantId, articuloId: a.id, cantidad: d('1'), usuarioId })
    const sinId = (await unidadesLibres(tenantId, a.id)).find((u) => u.imei === null)!
    const stockAntes = (await leerArticulo(a.id)).stock.toString()
    await expect(
      crearVenta({
        tenantId, usuarioId,
        items: [{ articuloId: a.id, cantidad: d('1'), unidadId: sinId.id, imeiCapturado: '355777777777777' }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
      }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'UNIDAD_NO_DISPONIBLE' }))
    expect((await leerArticulo(a.id)).stock.toString()).toBe(stockAntes)
    // Y la unidad que se intentó vender sigue LIBRE y SIN identificar: el
    // rechazo no la tocó, ni de la mitad del `updateMany` combinado (que
    // habría dejado `imei` puesto sin `ventaId`, o viceversa) ni de ningún
    // otro lado.
    const sinIdDespues = await leerUnidad(sinId.id)
    expect(sinIdDespues.ventaId).toBeNull()
    expect(sinIdDespues.imei).toBeNull()
  })

  // Important 2 de la review: un `imeiCapturado` que no coincide con el IMEI
  // que la unidad YA tenía no es una identificación, es una corrección — y
  // las correcciones son trabajo de `identificarUnidad`, sobre una unidad
  // LIBRE, a propósito. Se rechaza en vez de resolverse en silencio a favor
  // de lo último que llegó.
  it('un imeiCapturado que no coincide con el que la unidad ya tenía rechaza la venta (no es una corrección)', async () => {
    const a = await crearArticuloConSerie('iPhone 16 Pro', ['355444444444444'], '500000')
    const [u] = await unidadesLibres(tenantId, a.id)
    await expect(
      crearVenta({
        tenantId, usuarioId,
        items: [{ articuloId: a.id, cantidad: d('1'), unidadId: u.id, imeiCapturado: '355555555555555' }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
      }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'UNIDAD_NO_CORRESPONDE' }))
    // No se tocó nada: ni se vendió, ni se le pisó el IMEI que ya tenía.
    const despues = await leerUnidad(u.id)
    expect(despues.ventaId).toBeNull()
    expect(despues.imei).toBe('355444444444444')
  })

  // Escribir el MISMO IMEI que la unidad ya tenía es un no-op, no un
  // conflicto: una unidad ya identificada se tiene que poder vender volviendo
  // a escanear el mismo código sin que eso frene la venta.
  it('capturar el MISMO IMEI que la unidad ya tenía no es un conflicto: la venta funciona', async () => {
    const a = await crearArticuloConSerie('iPhone 16', ['355666666666666'], '500000')
    const [u] = await unidadesLibres(tenantId, a.id)
    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: u.id, imeiCapturado: '355666666666666' }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
    })
    const despues = await leerUnidad(u.id)
    expect(despues.ventaId).toBe(venta.id)
    expect(despues.imei).toBe('355666666666666')
  })

  // Minor 1 de la review: pinnea que el IMEI se escribe EN EL MISMO
  // `updateMany` que toma la unidad, y no en una sentencia aparte. Vender con
  // `imeiCapturado` una unidad YA VENDIDA hace que el `updateMany` combinado
  // no matchee ninguna fila (el WHERE exige `ventaId: null`): si alguien
  // moviera la escritura del IMEI a una sentencia separada sin esa
  // condición, esta unidad terminaría con el IMEI escrito a pesar de no
  // estar disponible, y este test lo vería (dejaría de estar en `null`).
  it('un imeiCapturado sobre una unidad YA VENDIDA no le escribe el IMEI (pin del UPDATE combinado)', async () => {
    const a = await crearArticuloConStockSinIdentificar('iPhone 13 Pro Max 2', 1, '500000')
    const [u] = await unidadesLibres(tenantId, a.id)
    const pagos = [
      { medio: 'EFECTIVO' as const, moneda: 'ARS' as const, base: d('500000'), cotizacion: d('1') },
    ]
    await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: u.id }],
      pagos,
    })
    await expect(
      crearVenta({
        tenantId, usuarioId,
        items: [{ articuloId: a.id, cantidad: d('1'), unidadId: u.id, imeiCapturado: '355222222222222' }],
        pagos,
      }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'UNIDAD_NO_DISPONIBLE' }))
    expect((await leerUnidad(u.id)).imei).toBeNull()
  })

  // Minor 2 de la review: un `imeiCapturado` SIN `unidadId` no tiene a qué
  // unidad atarse. Antes del fix, el bucle que toma unidades lo salteaba en
  // silencio (`if (l.unidadId === undefined) continue`) y el escaneo
  // desaparecía sin aviso. Se rechaza ANTES de la transacción, así que ni
  // siquiera toca el stock.
  it('un imeiCapturado sin unidadId se rechaza en vez de descartarse en silencio', async () => {
    const a = await crearArticulo('Funda con imei suelto', '5', '10000')
    const stockAntes = (await leerArticulo(a.id)).stock.toString()
    await expect(
      crearVenta({
        tenantId, usuarioId,
        items: [{ articuloId: a.id, cantidad: d('1'), imeiCapturado: '355000000000001' }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('10000'), cotizacion: d('1') }],
      }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'UNIDAD_REQUERIDA' }))
    expect((await leerArticulo(a.id)).stock.toString()).toBe(stockAntes)
  })
})

// Task 10: el detalle de venta (app/(app)/ventas/[id]/page.tsx) muestra los
// IMEI que se llevó la venta. Es el único ida y vuelta real contra la base de
// este ciclo para esa pantalla —el resto de page.test.tsx son funciones
// puras—, porque lo que hay que probar es la CONSULTA (el `select` trae
// `unidades`) más el reparto de esos IMEI entre los ítems, no sólo cómo se ve
// un `<span>` con un string ya armado a mano.
describe('el detalle de venta muestra los IMEI (Task 10)', () => {
  // Firma propia, igual que `crearArticulo` de los describes de arriba
  // (dólares, IMEI): no hace falta pasar por `lib/inventario/articulos.ts`
  // para armar un artículo de una línea.
  async function crearArticuloConSerie(
    nombre: string,
    // `(string | null)[]` desde el ciclo "unidades sin identificar": una
    // unidad puede nacer sin número, y este describe necesita armar
    // exactamente ese caso para probar qué muestra el detalle.
    imeis: (string | null)[],
    precio: string,
  ) {
    const articulo = await enTransaccionDeTenant(tenantId, (tx) =>
      tx.articulo.create({
        data: {
          tenantId,
          sku: `SKU-${crypto.randomUUID()}`,
          nombre,
          tipo: 'PRODUCTO',
          precio: d(precio),
          stock: d(imeis.length.toString()),
        },
      }),
    )
    // Sin costo no se vende (ciclo de cargar costo).
    await conCosto(articulo.id)
    // `prenderSerie` ya no acepta IMEIs (ciclo "unidades sin identificar"):
    // arma el mismo estado con la pieza que usa por dentro.
    await enTransaccionDeTenant(tenantId, async (tx) => {
      await crearUnidadesEnTx(tx, { tenantId, articuloId: articulo.id, imeis, usuarioId })
      await tx.articulo.update({ where: { id: articulo.id }, data: { llevaSerie: true } })
    })
    return articulo
  }

  /** Arma una venta con un ítem de un artículo con serie y devuelve su id —
   *  el `construirVentaId` que espera `renderDetalle`. */
  async function ventaConUnidades(): Promise<string> {
    const a = await crearArticuloConSerie('iPhone Detalle', ['355000000000001'], '500000')
    const [u1] = await unidadesLibres(tenantId, a.id)
    const venta = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: u1.id }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
    })
    return venta.id
  }

  /** Una venta común, sin ninguna unidad identificada — el caso de todos los
   *  locales que no usan esta feature, y el que tiene que verse EXACTAMENTE
   *  igual que antes de este ciclo. `remera` es el artículo sin serie del
   *  `beforeAll` de este archivo. */
  async function ventaComun(): Promise<string> {
    const venta = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })
    return venta.id
  }

  /** Arma la venta (contra la base efímera, con o sin unidades) y renderiza
   *  el cuerpo real de la pantalla —`datosDelDetalle` es la MISMA consulta
   *  que corre `DetalleDeVenta`, y `Detalle` el mismo componente— con
   *  `renderToStaticMarkup`, igual que hace page.test.tsx para sus propios
   *  fixtures a mano. */
  async function renderDetalle(construirVentaId: () => Promise<string>): Promise<string> {
    const ventaId = await construirVentaId()
    const datos = await datosDelDetalle(tenantId, ventaId)
    if (!datos) throw new Error('la venta recién creada no se encontró')
    return renderToStaticMarkup(
      createElement(Detalle, {
        resumen: datos.resumen,
        anulada: datos.anulada,
        notaDeAnulacionTexto: datos.notaDeAnulacionTexto,
        items: datos.items,
        totalFormateado: datos.totalFormateado,
        lineasDeTotal: datos.lineasDeTotal,
        pagos: datos.pagos,
        ofreceAnular: false,
        // El botón de corregir se prueba aparte (page.test.tsx cuenta sus dos
        // direcciones); acá lo que importa es el cuerpo de la venta real.
        ofreceCorregir: false,
        correccion: datos.correccion,
        ventaId,
        detalle: datos.detalle,
        ediciones: datos.ediciones,
      }),
    )
  }

  it('el detalle muestra los IMEI que se llevó la venta', async () => {
    const html = await renderDetalle(ventaConUnidades)
    expect(html).toContain('355000000000001')
  })

  it('una venta sin unidades identificadas se ve exactamente como antes', async () => {
    // El principio del ciclo: un local que no usa esto no ve ninguna diferencia.
    const html = await renderDetalle(ventaComun)
    expect(html).not.toContain('IMEI')
  })

  /** Una venta que se llevó una unidad que entró SIN número y que nadie
   *  escaneó al cobrar — el caso que estrena el ciclo "unidades sin
   *  identificar" y que antes de él ni siquiera podía existir. */
  async function ventaConUnidadSinIdentificar(): Promise<string> {
    const a = await crearArticuloConSerie('iPhone sin identificar', [null], '500000')
    const [u1] = await unidadesLibres(tenantId, a.id)
    const venta = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1'), unidadId: u1.id }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500000'), cotizacion: d('1') }],
    })
    return venta.id
  }

  // Ni un rótulo vacío ni la frase "sin identificar": sin dato no hay nada que
  // decir. Que la línea no diga nada es exactamente lo mismo que ve un local
  // que no usa la feature, y es lo correcto — el detalle de una venta cuenta
  // lo que pasó, y "no sabemos cuál equipo era" no es información que le sirva
  // a nadie para reconstruir una operación.
  it('una venta que se llevó una unidad sin identificar no muestra nada para esa línea', async () => {
    const html = await renderDetalle(ventaConUnidadSinIdentificar)
    expect(html).not.toContain('IMEI')
  })

  // La MEZCLA, que es el caso que el reparto puede arruinar de verdad: dos
  // líneas del mismo artículo, una unidad con número y otra sin. El IMEI que
  // existe tiene que aparecer —una unidad sin identificar no puede consumir el
  // turno de la que sí lo tiene— y tiene que aparecer UNA sola vez.
  it('con una identificada y otra sin identificar, el IMEI que hay se muestra una vez', async () => {
    const html = await renderDetalle(async () => {
      const a = await crearArticuloConSerie('iPhone mixto', [null, '355000000000777'], '500000')
      const libres = await unidadesLibres(tenantId, a.id)
      const venta = await crearVenta({
        tenantId,
        usuarioId,
        items: [
          { articuloId: a.id, cantidad: d('1'), unidadId: libres[0].id },
          { articuloId: a.id, cantidad: d('1'), unidadId: libres[1].id },
        ],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000000'), cotizacion: d('1') }],
      })
      return venta.id
    })
    expect(html.split('355000000000777').length - 1).toBe(1)
    expect(html.split('IMEI ').length - 1).toBe(1)
  })

  it('trae el detalle de la venta', async () => {
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
      detalle: 'Retira Ana',
    })

    const datos = await datosDelDetalle(tenantId, id)
    expect(datos?.detalle).toBe('Retira Ana')
  })
})

/**
 * La otra mitad de la tolerancia del motor a un plan dado de baja.
 *
 * El motor deja corregir una venta que ya usaba ese plan, pero si el diálogo
 * no lo tiene en su lista, el `Select` de esa fila queda EN BLANCO — se lee
 * como "sin plan", que es peor que el error que la tolerancia sacó: guardar
 * desde ahí reescribiría el pago a precio de lista. Por eso `datosDelDetalle`
 * le suma a los vigentes exactamente los planes que ESTA venta usó, y ninguno
 * más.
 */
describe('el diálogo de corrección ofrece los planes que la venta usó, aunque estén dados de baja', () => {
  async function ventaConPlan(nombre: string) {
    const plan = await crearPlan({
      tenantId,
      nombre: `${nombre} ${Date.now()}`,
      medio: 'TARJETA_CREDITO',
      cuotas: 12,
      recargoPorcentaje: d('40'),
    })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('1000'),
          cotizacion: d('1'),
          planId: plan.id,
        },
      ],
    })
    return { plan, ventaId: id }
  }

  it('el plan dado de baja que la venta usó viaja igual, y marcado como dado de baja', async () => {
    const { plan, ventaId } = await ventaConPlan('Crédito retirado del detalle')
    await desactivarPlan({ tenantId, id: plan.id })

    const datos = await datosDelDetalle(tenantId, ventaId)
    const ofrecido = datos!.correccion.planes.find((p) => p.id === plan.id)
    expect(ofrecido).toBeDefined()
    // Marcado, para que quien corrige entienda por qué ese no está entre los
    // demás — el diálogo lo dibuja con `rotuloDePlanEnElSelector`.
    expect(ofrecido!.desactivadoEn).not.toBeNull()
  })

  it('un plan dado de baja que esta venta NO usó no se ofrece', async () => {
    const { ventaId } = await ventaConPlan('Crédito de la venta')
    const ajeno = await crearPlan({
      tenantId,
      nombre: `Crédito retirado de otra venta ${Date.now()}`,
      medio: 'TARJETA_CREDITO',
      cuotas: 6,
      recargoPorcentaje: d('50'),
    })
    await desactivarPlan({ tenantId, id: ajeno.id })

    const datos = await datosDelDetalle(tenantId, ventaId)
    // El contraste que hace significativo al caso de arriba: sin esto, traer
    // TODOS los planes dados de baja daría el mismo verde, y el mostrador
    // volvería a poder elegir un plan que el local retiró.
    expect(datos!.correccion.planes.some((p) => p.id === ajeno.id)).toBe(false)
  })

  it('los planes vigentes se siguen ofreciendo todos', async () => {
    const { ventaId } = await ventaConPlan('Crédito vigente de la venta')
    const vigente = await crearPlan({
      tenantId,
      nombre: `Contado vigente ${Date.now()}`,
      medio: 'EFECTIVO',
      cuotas: 1,
      recargoPorcentaje: d('-10'),
    })

    const datos = await datosDelDetalle(tenantId, ventaId)
    expect(datos!.correccion.planes.some((p) => p.id === vigente.id)).toBe(true)
  })
})

describe('venta con artículos en dólares', () => {
  // Alta cruda como owner, igual que el `beforeAll` de arriba: `crearArticulo`
  // de lib/inventario/articulos.ts recibe `moneda` recién en la Task 6, y
  // usarla acá invertiría el orden de las tasks. `sku` se sortea para no
  // chocar con los fixtures fijos del `beforeAll` ni entre sí.
  let contador = 0
  async function crearArticulo(e: {
    nombre: string
    precio: Prisma.Decimal
    moneda: 'ARS' | 'USD'
  }): Promise<{ id: string }> {
    contador += 1
    const r = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, moneda, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, $3, 'PRODUCTO', $4, $5, 1000, now(), now())
       RETURNING id`,
      [tenantId, `USD-${Date.now()}-${contador}`, e.nombre, e.precio.toString(), e.moneda],
    )
    // Sin costo no se vende (ciclo de cargar costo). En pesos aunque el ítem
    // sea en dólares: cuenta como cargado y la venta congela NULL igual.
    await conCosto(r.rows[0].id)
    return { id: r.rows[0].id }
  }

  /** La venta con sus ítems y pagos, leída desde la transacción del tenant. */
  async function leerVenta(id: string) {
    return enTransaccionDeTenant(tenantId, async (tx) =>
      tx.venta.findUniqueOrThrow({ where: { id }, include: { items: true, pagos: true } }),
    )
  }

  it('un carrito todo en dólares se cobra en dólares, sin ninguna cotización', async () => {
    const iphone = await crearArticulo({ nombre: 'iPhone', precio: d('300'), moneda: 'USD' })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: iphone.id, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'USD', cubre: 'USD', base: d('300'), cotizacion: d('1') }],
    })
    const v = await leerVenta(id)
    expect(v.total.toString()).toBe('0')
    expect(v.totalUsd.toString()).toBe('300')
    expect(v.items[0].moneda).toBe('USD')
    expect(v.pagos[0].cubre).toBe('USD')
    expect(v.pagos[0].monto.toString()).toBe('300')
  })

  it('un carrito mixto lleva los dos totales y cada pago cubre el suyo', async () => {
    const iphone = await crearArticulo({ nombre: 'iPhone', precio: d('300'), moneda: 'USD' })
    const funda = await crearArticulo({ nombre: 'Funda', precio: d('15000'), moneda: 'ARS' })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [
        { articuloId: iphone.id, cantidad: d('1') },
        { articuloId: funda.id, cantidad: d('1') },
      ],
      pagos: [
        { medio: 'EFECTIVO', moneda: 'USD', cubre: 'USD', base: d('300'), cotizacion: d('1') },
        { medio: 'TARJETA_DEBITO', moneda: 'ARS', cubre: 'ARS', base: d('15000'), cotizacion: d('1') },
      ],
    })
    const v = await leerVenta(id)
    expect(v.total.toString()).toBe('15000')
    expect(v.totalUsd.toString()).toBe('300')
  })

  it('pagar el total en dólares CON PESOS: se tipea la cotización y se cobran los pesos', async () => {
    const iphone = await crearArticulo({ nombre: 'iPhone', precio: d('300'), moneda: 'USD' })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: iphone.id, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'USD', base: d('300'), cotizacion: d('1485') }],
    })
    const v = await leerVenta(id)
    expect(v.totalUsd.toString()).toBe('300')
    expect(v.pagos[0].monto.toString()).toBe('445500')
    expect(v.pagos[0].moneda).toBe('ARS')
    expect(v.pagos[0].cubre).toBe('USD')
  })

  it('un plan de cuotas sobre el total en dólares cobra 623700 y aporta 300 exactos', async () => {
    const iphone = await crearArticulo({ nombre: 'iPhone', precio: d('300'), moneda: 'USD' })
    const plan = await crearPlan({
      tenantId,
      nombre: '12 cuotas',
      medio: 'TARJETA_CREDITO',
      cuotas: 12,
      recargoPorcentaje: d('40'),
    })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: iphone.id, cantidad: d('1') }],
      pagos: [{
        medio: 'TARJETA_CREDITO', moneda: 'ARS', cubre: 'USD',
        base: d('300'), cotizacion: d('1485'), planId: plan.id,
      }],
    })
    const v = await leerVenta(id)
    expect(v.totalUsd.toString()).toBe('300')
    expect(v.recargo.toString()).toBe('178200')
    expect(v.pagos[0].monto.toString()).toBe('623700')
    expect(v.pagos[0].recargo.toString()).toBe('178200')
  })

  it('rechaza la venta si cierra en pesos pero no en dólares', async () => {
    const iphone = await crearArticulo({ nombre: 'iPhone', precio: d('300'), moneda: 'USD' })
    const funda = await crearArticulo({ nombre: 'Funda', precio: d('15000'), moneda: 'ARS' })
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [
          { articuloId: iphone.id, cantidad: d('1') },
          { articuloId: funda.id, cantidad: d('1') },
        ],
        pagos: [
          { medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS', base: d('15000'), cotizacion: d('1') },
        ],
      }),
    ).rejects.toMatchObject({ codigo: 'PAGOS_NO_CIERRAN' })
  })

  it('sigue rechazando un plan sobre un pago ENTREGADO en dólares', async () => {
    const iphone = await crearArticulo({ nombre: 'iPhone', precio: d('300'), moneda: 'USD' })
    // Nombre distinto del plan del test anterior: la unicidad es
    // `(tenantId, medio, nombre)` y los dos comparten medio y tenant.
    const plan = await crearPlan({
      tenantId,
      nombre: '12 cuotas (pago en dólares)',
      medio: 'TARJETA_CREDITO',
      cuotas: 12,
      recargoPorcentaje: d('40'),
    })
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: iphone.id, cantidad: d('1') }],
        pagos: [{
          medio: 'TARJETA_CREDITO', moneda: 'USD', cubre: 'USD',
          base: d('300'), cotizacion: d('1'), planId: plan.id,
        }],
      }),
    ).rejects.toMatchObject({ codigo: 'PLAN_EN_DOLARES' })
  })

  it('una venta SIN nada en dólares produce exactamente lo de siempre', async () => {
    const funda = await crearArticulo({ nombre: 'Funda', precio: d('15000'), moneda: 'ARS' })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: funda.id, cantidad: d('1') }],
      // Sin `cubre`: el default del tipo tiene que valer ARS.
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('15000'), cotizacion: d('1') }],
    })
    const v = await leerVenta(id)
    expect(v.total.toString()).toBe('15000')
    expect(v.totalUsd.toString()).toBe('0')
    expect(v.recargo.toString()).toBe('0')
    expect(v.pagos[0].cubre).toBe('ARS')
    expect(v.items[0].moneda).toBe('ARS')
  })
})

describe('anularVenta', () => {
  it('devuelve el stock y deja la venta legible', async () => {
    await owner.query(`UPDATE articulos SET stock = 50 WHERE id = $1`, [remera])
    const antes = new Prisma.Decimal(await stockDe(remera))

    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('3') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('3000'), cotizacion: d('1') }],
    })
    expect(new Prisma.Decimal(await stockDe(remera)).toString()).toBe(
      antes.minus(3).toString(),
    )

    await anularVenta({ tenantId, ventaId: id, usuarioId })

    expect(new Prisma.Decimal(await stockDe(remera)).toString()).toBe(antes.toString())

    const venta = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.venta.findUniqueOrThrow({ where: { id }, include: { items: true, pagos: true } }),
    )
    // La venta NO se borra: sus ítems y su total quedan intactos, porque el día
    // que exista ARCA ésta va a ser el comprobante que necesita su nota de
    // crédito.
    expect(venta.anuladaEn).not.toBeNull()
    expect(venta.anuladaPorId).toBe(usuarioId)
    expect(venta.total.toString()).toBe('3000')
    expect(venta.items).toHaveLength(1)
    expect(venta.pagos).toHaveLength(1)

    const movs = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findMany({ where: { ventaId: id }, orderBy: { creadoEn: 'asc' } }),
    )
    expect(movs.map((m) => m.motivo)).toEqual(['VENTA', 'ANULACION_VENTA'])
    expect(movs[1].delta.toString()).toBe('3')
  })

  // El reintento de un click es más probable que la mala intención.
  it('anular dos veces no duplica la devolución', async () => {
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })
    await anularVenta({ tenantId, ventaId: id, usuarioId })
    const stockTrasPrimera = await stockDe(remera)

    await anularVenta({ tenantId, ventaId: id, usuarioId })

    expect(await stockDe(remera)).toBe(stockTrasPrimera)
    const movs = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findMany({ where: { ventaId: id, motivo: 'ANULACION_VENTA' } }),
    )
    expect(movs).toHaveLength(1)
  })

  // El de arriba llama en SECUENCIA: la primera transacción siempre comitea
  // antes de que arranque la segunda, así que nunca ejercita la ventana entre
  // leer y decidir — daba verde incluso con el guard que sí se pisaba. Éste
  // solapa las dos anulaciones, que es lo que hace un doble click en la UI.
  // Con un `findUnique` + `if (anuladaEn !== null)` las dos leen `null` antes de
  // que cualquiera escriba, las dos compensan, y el stock queda acreditado dos
  // veces por el delta completo.
  it('dos anulaciones simultáneas compensan una sola vez', async () => {
    const antes = new Prisma.Decimal(await stockDe(remera))

    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('5') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('5000'), cotizacion: d('1') }],
    })

    await Promise.all([
      anularVenta({ tenantId, ventaId: id, usuarioId }),
      anularVenta({ tenantId, ventaId: id, usuarioId }),
    ])

    // El valor exacto de antes de la venta, no "algo parecido": sobre-acreditar
    // es justamente el síntoma.
    expect(new Prisma.Decimal(await stockDe(remera)).toString()).toBe(antes.toString())
    const movs = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findMany({ where: { ventaId: id, motivo: 'ANULACION_VENTA' } }),
    )
    expect(movs).toHaveLength(1)
  })

  it('una venta de servicios se anula sin mover stock', async () => {
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: servicio, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500'), cotizacion: d('1') }],
    })
    await anularVenta({ tenantId, ventaId: id, usuarioId })

    const movs = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findMany({ where: { ventaId: id } }),
    )
    expect(movs).toHaveLength(0)
  })

  it('rechaza una venta que no existe', async () => {
    await expect(
      anularVenta({
        tenantId,
        ventaId: '00000000-0000-7000-8000-000000000000',
        usuarioId,
      }),
    ).rejects.toMatchObject({ codigo: 'VENTA_INEXISTENTE' })
  })

  it('rechaza un usuarioId de otro tenant sin tocar la venta', async () => {
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })

    await expect(
      anularVenta({ tenantId, ventaId: id, usuarioId: usuarioAjeno }),
    ).rejects.toMatchObject({ codigo: 'USUARIO_INEXISTENTE' })

    // El chequeo va ANTES del UPDATE justamente para esto: si fuera después, la
    // venta ya habría quedado anulada con la FK ajena escrita.
    const venta = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.venta.findUniqueOrThrow({ where: { id } }),
    )
    expect(venta.anuladaEn).toBeNull()
    expect(venta.anuladaPorId).toBeNull()
  })

  // La afirmación del comentario de `anularVenta` —que derivar de los
  // MOVIMIENTOS y no de los ítems hace que las dos mitades coincidan "aunque el
  // tipo del artículo haya cambiado"— no tenía cobertura. Acá se cumple la
  // condición: el artículo pasa a SERVICIO entre la venta y la anulación.
  // Recorrer los ítems daría cero movimientos compensatorios (ningún ítem sería
  // de un PRODUCTO) y el stock quedaría descontado para siempre; este test lo
  // vería como `8` en vez de `10`.
  it('compensa los movimientos y no los ítems: aunque el artículo pase a SERVICIO, devuelve el stock', async () => {
    const antes = new Prisma.Decimal(await stockDe(mutante))

    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: mutante, cantidad: d('2') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('200'), cotizacion: d('1') }],
    })
    expect(new Prisma.Decimal(await stockDe(mutante)).toString()).toBe(antes.minus(2).toString())

    await owner.query(`UPDATE articulos SET tipo = 'SERVICIO' WHERE id = $1`, [mutante])

    await anularVenta({ tenantId, ventaId: id, usuarioId })

    expect(new Prisma.Decimal(await stockDe(mutante)).toString()).toBe(antes.toString())
    const movs = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findMany({ where: { ventaId: id, motivo: 'ANULACION_VENTA' } }),
    )
    expect(movs).toHaveLength(1)
    expect(movs[0].delta.toString()).toBe('2')
  })
})

describe('totalDelPeriodo (app/(app)/ventas/page.tsx)', () => {
  // I3 de la review final del rediseño de /ventas: sacar `anuladaEn: null`
  // del `aggregate` de esa pantalla dejaba 785/785 en verde — nada sostenía
  // la regla de que una venta anulada no cuenta como plata que entró. Este
  // test corre la función de verdad, contra la base, con un servicio (sin
  // stock que descontar) para no pisar los fixtures de stock de los demás
  // tests de este archivo.
  //
  // Contra el `antes`/`después` y no contra un número fijo: el tenant es
  // compartido por todo el archivo, así que otros tests ya sumaron ventas
  // propias antes de que éste corra — lo único estable es el DELTA que
  // produce este escenario puntual.
  it('no cuenta el total de una venta anulada del mismo período', async () => {
    const prisma = prismaParaTenant(tenantId)
    const donde = { creadoEn: { gte: new Date('2000-01-01T00:00:00Z'), lt: new Date('2999-01-01T00:00:00Z') } }

    const antes = await totalDelPeriodo(prisma, donde)
    const sumaAntes = new Prisma.Decimal(antes._sum.total ?? 0)

    await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: servicio, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500'), cotizacion: d('1') }],
    })
    // 1.4 unidades del servicio de $500 = $700: el total de una venta sale de
    // cantidad × precio del artículo (crearVenta lo congela ahí, no lo toma de
    // los pagos), así que no alcanza con pedir un pago de $700 sobre 1 unidad.
    const { id: idAAnular } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: servicio, cantidad: d('1.4') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('700'), cotizacion: d('1') }],
    })
    await anularVenta({ tenantId, ventaId: idAAnular, usuarioId })

    const despues = await totalDelPeriodo(prisma, donde)
    const sumaDespues = new Prisma.Decimal(despues._sum.total ?? 0)

    // Sólo entró el $500 cobrado: el $700 se anuló y no cuenta, aunque la
    // venta siga existiendo (crearVenta no la borra).
    expect(sumaDespues.minus(sumaAntes).toString()).toBe('500')
  })

  // Task 8: el tile "Total del período" de /ventas pasa a mostrar lo COBRADO
  // (`total + recargo`), no sólo la mercadería — así que `totalDelPeriodo()`
  // tiene que sumar el `recargo` del período, no sólo `total`. Mismo criterio
  // de antes/después que el test de arriba, ahora sobre `_sum.recargo`.
  it('también suma el recargo del período, para que el tile pueda mostrar lo cobrado', async () => {
    const prisma = prismaParaTenant(tenantId)
    const donde = { creadoEn: { gte: new Date('2000-01-01T00:00:00Z'), lt: new Date('2999-01-01T00:00:00Z') } }

    const antes = await totalDelPeriodo(prisma, donde)
    const sumaAntes = new Prisma.Decimal(antes._sum.recargo ?? 0)

    const plan = await crearPlan({
      tenantId,
      nombre: 'Crédito de totalDelPeriodo',
      medio: 'TARJETA_CREDITO',
      cuotas: 3,
      recargoPorcentaje: d('20'),
    })
    await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: servicio, cantidad: d('1') }],
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('500'),
          cotizacion: d('1'),
          planId: plan.id,
        },
      ],
    })

    const despues = await totalDelPeriodo(prisma, donde)
    const sumaDespues = new Prisma.Decimal(despues._sum.recargo ?? 0)

    // 20 % de $500 = $100.
    expect(sumaDespues.minus(sumaAntes).toString()).toBe('100')
  })

  // Task 11 (precio en dólares): el tile "Total del período" agrega una
  // segunda línea con lo que el período movió en dólares, así que
  // `totalDelPeriodo()` tiene que sumar `totalUsd` también — mismo criterio
  // de antes/después que los dos tests de arriba.
  it('también suma el totalUsd del período, para la segunda línea del tile', async () => {
    const prisma = prismaParaTenant(tenantId)
    const donde = { creadoEn: { gte: new Date('2000-01-01T00:00:00Z'), lt: new Date('2999-01-01T00:00:00Z') } }

    const antes = await totalDelPeriodo(prisma, donde)
    const sumaAntes = new Prisma.Decimal(antes._sum.totalUsd ?? 0)

    const iphone = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, moneda, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, 'iPhone de totalDelPeriodo', 'PRODUCTO', 300, 'USD', 10, now(), now())
       RETURNING id`,
      [tenantId, `USD-TDP-${Date.now()}`],
    )
    await conCosto(iphone.rows[0].id)
    await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: iphone.rows[0].id, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'USD', cubre: 'USD', base: d('300'), cotizacion: d('1') }],
    })

    const despues = await totalDelPeriodo(prisma, donde)
    const sumaDespues = new Prisma.Decimal(despues._sum.totalUsd ?? 0)

    expect(sumaDespues.minus(sumaAntes).toString()).toBe('300')
  })
})

// El ciclo del cobrado por moneda: el tile "Total del período" muestra, además
// de la mercadería, la plata que entró en cada moneda. Sale de `Pago`, no de
// `Venta`, así que la regla "una venta anulada no es plata que entró" vuelve a
// necesitar su propio test contra la base — es exactamente el hallazgo I3, que
// mostró que borrar ese filtro dejaba 785 tests en verde.
//
// Mismo patrón de antes/después que los tres casos de arriba: el tenant es
// compartido por todo el archivo, así que lo único estable es el DELTA.
describe('pagosDelPeriodo (lib/ventas/cobrado.ts)', () => {
  const donde = { creadoEn: { gte: new Date('2000-01-01T00:00:00Z'), lt: new Date('2999-01-01T00:00:00Z') } }

  const cobradoArs = (filas: { moneda: string; monto: Prisma.Decimal; _count: number }[]) =>
    filas
      .filter((f) => f.moneda === 'ARS')
      .reduce((acc, f) => acc.add(f.monto.mul(f._count)), new Prisma.Decimal(0))

  it('reparte los pagos a los dos lados de la anulación', async () => {
    const prisma = prismaParaTenant(tenantId)

    const cobradoAntes = cobradoArs(await pagosDelPeriodo(prisma, donde, false))
    const devueltoAntes = cobradoArs(await pagosDelPeriodo(prisma, donde, true))

    await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: servicio, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500'), cotizacion: d('1') }],
    })
    const { id: idAAnular } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: servicio, cantidad: d('1.4') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('700'), cotizacion: d('1') }],
    })
    await anularVenta({ tenantId, ventaId: idAAnular, usuarioId })

    const cobradoDespues = cobradoArs(await pagosDelPeriodo(prisma, donde, false))
    const devueltoDespues = cobradoArs(await pagosDelPeriodo(prisma, donde, true))

    // El $500 quedó del lado de lo cobrado; el $700 del lado de lo devuelto.
    // Si el filtro de anulación se cayera, el primero valdría 1200.
    expect(cobradoDespues.minus(cobradoAntes).toString()).toBe('500')
    expect(devueltoDespues.minus(devueltoAntes).toString()).toBe('700')
  })
})

// Task 7 del ciclo del dashboard: las cuatro métricas de metricasDelPeriodo()
// tienen que excluir la venta anulada — es el mismo hallazgo I3 de siempre,
// aplicado a un módulo nuevo. Un tenant PROPIO y no el compartido del resto de
// este archivo: así las cuatro cifras (cobrado, cobradas, ticket, margen)
// tienen un valor esperado EXACTO, sin tener que restar un antes/después
// contra ventas de monto arbitrario que otros tests de este archivo ya crearon.
//
// SIN mediana, a propósito: se borró de metricasDelPeriodo (Ruling M de la
// review de esta task) — ver el comentario donde vivía en
// lib/dashboard/metricas.ts para el motivo.
describe('metricasDelPeriodo (lib/dashboard/metricas.ts)', () => {
  it('no cuenta la venta anulada en NINGUNA de las cuatro métricas', async () => {
    const propioId = await crearTenant(owner, `dashboard-${Date.now()}`)
    const u = await owner.query(
      `INSERT INTO users (id, tenant_id, nombre, email, rol, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'Vendedor', $2, 'EMPLEADO', now(), now())
       RETURNING id`,
      [propioId, `v-${Date.now()}@dashboard.test`],
    )
    const propioUsuarioId = u.rows[0].id
    const art = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'MET-1', 'Métrica', 'PRODUCTO', 1000.00, 10, now(), now())
       RETURNING id`,
      [propioId],
    )
    const articuloId = art.rows[0].id
    await ingresarStock({
      tenantId: propioId, articuloId, cantidad: d('10'),
      usuarioId: propioUsuarioId, costoUnitario: d('600'),
    })

    const prisma = prismaParaTenant(propioId)
    const periodo = { desde: '2000-01-01', hasta: '2999-12-31' }

    // La que sobrevive: 1 unidad a $1000, costo $600 → margen $400 = 40 %.
    await crearVenta({
      tenantId: propioId,
      usuarioId: propioUsuarioId,
      items: [{ articuloId, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })
    // La que se anula: 3 unidades = $3000, costo $1800 — bien distinta de la
    // que sobrevive, para que una fuga en CUALQUIERA de las cuatro métricas
    // (cobrado, cantidad, ticket, margen) mueva el número de forma notoria y
    // no se pierda en el redondeo.
    const { id: idAAnular } = await crearVenta({
      tenantId: propioId,
      usuarioId: propioUsuarioId,
      items: [{ articuloId, cantidad: d('3') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS', base: d('3000'), cotizacion: d('1') }],
    })
    await anularVenta({ tenantId: propioId, ventaId: idAAnular, usuarioId: propioUsuarioId })

    const m = await metricasDelPeriodo(prisma, periodo)

    expect(m.cobradas).toBe(1)
    expect(m.cobrado.ars.toString()).toBe('1000')
    expect(m.cobrado.usd.toString()).toBe('0')
    expect(m.ticket?.toString()).toBe('1000')
    expect(m.margen?.monto.toString()).toBe('400')
    expect(m.margen?.porcentaje.toFixed(1)).toBe('40.0')
  })
})

// Task 9 del ciclo del dashboard: itemsDelPeriodo() es la materia prima del
// anillo de categorías y del top de artículos, y `anuladaEn: null` es la
// regla que ese módulo entero existe para proteger (ver su docblock en
// lib/dashboard/composicion.ts). Mismo patrón que metricasDelPeriodo arriba:
// un tenant propio, dos ventas del MISMO artículo con cantidades bien
// distintas, una anulada, para que una fuga del filtro sea imposible de no
// notar.
describe('itemsDelPeriodo (lib/dashboard/composicion.ts)', () => {
  it('no cuenta las unidades de la venta anulada', async () => {
    const propioId = await crearTenant(owner, `dashboard-items-${Date.now()}`)
    const u = await owner.query(
      `INSERT INTO users (id, tenant_id, nombre, email, rol, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'Vendedor', $2, 'EMPLEADO', now(), now())
       RETURNING id`,
      [propioId, `v-${Date.now()}@dashboard-items.test`],
    )
    const propioUsuarioId = u.rows[0].id
    const art = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'ITM-1', 'Ítem del período', 'PRODUCTO', 1000.00, 20, now(), now())
       RETURNING id`,
      [propioId],
    )
    const articuloId = art.rows[0].id
    await conCosto(articuloId, '1', propioId, propioUsuarioId)

    const prisma = prismaParaTenant(propioId)
    const periodo = { desde: '2000-01-01', hasta: '2999-12-31' }

    // La que sobrevive: 2 unidades.
    await crearVenta({
      tenantId: propioId,
      usuarioId: propioUsuarioId,
      items: [{ articuloId, cantidad: d('2') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS', base: d('2000'), cotizacion: d('1') }],
    })
    // La que se anula: 7 unidades — bien distinta de las 2 que sobreviven,
    // para que una fuga del filtro sea imposible de no notar en el total.
    const { id: idAAnular } = await crearVenta({
      tenantId: propioId,
      usuarioId: propioUsuarioId,
      items: [{ articuloId, cantidad: d('7') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS', base: d('7000'), cotizacion: d('1') }],
    })
    await anularVenta({ tenantId: propioId, ventaId: idAAnular, usuarioId: propioUsuarioId })

    const filas = await itemsDelPeriodo(prisma, periodo)

    expect(filas).toHaveLength(1)
    expect(filas[0].articuloId).toBe(articuloId)
    expect(filas[0]._sum.cantidad?.toString()).toBe('2')
  })
})

describe('idempotencia del cobro', () => {
  it('la misma clave dos veces crea UNA venta y descuenta el stock UNA vez', async () => {
    const antes = new Prisma.Decimal(await stockDe(remera))
    const clave = `clave-${Date.now()}`
    const entrada = {
      tenantId,
      usuarioId,
      claveIdempotencia: clave,
      items: [{ articuloId: remera, cantidad: d('2') }],
      pagos: [{ medio: 'EFECTIVO' as const, moneda: 'ARS' as const, base: d('2000'), cotizacion: d('1') }],
    }

    const primera = await crearVenta(entrada)
    // La MISMA llamada de verdad, no una simulación: es el doble click.
    const segunda = await crearVenta(entrada)

    expect(segunda.id, 'creó una venta nueva en vez de devolver la que existía').toBe(primera.id)
    expect(segunda.numero).toBe(primera.numero)

    // Lo que de verdad importa: el stock se movió una sola vez.
    expect(await stockDe(remera)).toBe(antes.minus(2).toString())

    const cuantas = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.venta.count({ where: { claveIdempotencia: clave } }),
    )
    expect(cuantas).toBe(1)
  })

  it('sin clave, dos llamadas iguales crean dos ventas: el motor no adivina', async () => {
    const entrada = {
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO' as const, moneda: 'ARS' as const, base: d('1000'), cotizacion: d('1') }],
    }
    const a = await crearVenta(entrada)
    const b = await crearVenta(entrada)
    expect(b.id).not.toBe(a.id)
  })

  it('claves distintas son ventas distintas', async () => {
    const base = {
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO' as const, moneda: 'ARS' as const, base: d('1000'), cotizacion: d('1') }],
    }
    const a = await crearVenta({ ...base, claveIdempotencia: `a-${Date.now()}` })
    const b = await crearVenta({ ...base, claveIdempotencia: `b-${Date.now()}` })
    expect(b.id).not.toBe(a.id)
  })
})

describe('un artículo desactivado no se puede vender', () => {
  it('se rechaza con su propio código, distinto de inexistente', async () => {
    const propio = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, desactivado_en, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'OFF-1', 'Discontinuado', 'PRODUCTO', 500.00, 10, now(), now(), now())
       RETURNING id`,
      [tenantId],
    )
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: propio.rows[0].id, cantidad: d('1') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'ARTICULO_DESACTIVADO' })
  })

  it('y sigue distinguiéndose de uno que no existe', async () => {
    // Los dos códigos mandan a la persona a lugares distintos: uno a buscar de
    // nuevo, el otro a reactivarlo desde inventario. Si esta distinción se
    // pierde, el mensaje de la pantalla miente.
    await expect(
      crearVenta({
        tenantId,
        usuarioId,
        items: [{ articuloId: '00000000-0000-7000-8000-000000000000', cantidad: d('1') }],
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('500'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'ARTICULO_INEXISTENTE' })
  })
})

describe('buscarArticulosVendibles', () => {
  it('encuentra por nombre y por código, sin distinguir mayúsculas', async () => {
    const porNombre = await buscarArticulosVendibles(tenantId, 'reme')
    expect(porNombre.map((a) => a.id)).toContain(remera)
    const porSku = await buscarArticulosVendibles(tenantId, 'rem-1')
    expect(porSku.map((a) => a.id)).toContain(remera)
  })

  it('no ofrece un artículo desactivado', async () => {
    const off = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, desactivado_en, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'BUS-OFF', 'Buscable apagado', 'PRODUCTO', 100.00, 5, now(), now(), now())
       RETURNING id`,
      [tenantId],
    )
    const r = await buscarArticulosVendibles(tenantId, 'Buscable apagado')
    expect(r.map((a) => a.id), 'ofreció un artículo desactivado').not.toContain(off.rows[0].id)
  })

  it('no cruza tenants', async () => {
    await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'AJENO-1', 'Remera ajena', 'PRODUCTO', 100.00, 5, now(), now())`,
      [otroTenantId],
    )
    const r = await buscarArticulosVendibles(tenantId, 'Remera ajena')
    expect(r).toHaveLength(0)
  })

  it('devuelve la plata como string, no como Decimal', async () => {
    const [uno] = await buscarArticulosVendibles(tenantId, 'rem-1')
    expect(typeof uno.precio).toBe('string')
    expect(typeof uno.stock).toBe('string')
  })

  it('un texto vacío no devuelve el catálogo entero', async () => {
    // Sin este guard, el primer foco en el buscador traería todo.
    expect(await buscarArticulosVendibles(tenantId, '   ')).toHaveLength(0)
  })

  it('el resultado dice en qué moneda está el precio', async () => {
    await crearArticulo({
      tenantId, usuarioId, nombre: 'iPhone', tipo: 'PRODUCTO', precio: d('300'), moneda: 'USD',
    })
    const [r] = await buscarArticulosVendibles(tenantId, 'iPhone')
    expect(r.moneda).toBe('USD')
  })
})

describe('facturasVivasDeVentas (la factura de cada fila del listado)', () => {
  async function ventaCobrada(): Promise<string> {
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })
    return id
  }

  async function comprobante(ventaId: string, estado: string, numero: number | null): Promise<void> {
    const autorizado = estado === 'AUTORIZADO'
    await owner.query(
      `INSERT INTO comprobantes_fiscales
         (id, tenant_id, venta_id, tipo, estado, cuit_emisor, punto_de_venta, clase, tipo_comprobante,
          fecha, importe, receptor_condicion, entrada, pedido_por_id, numero, cae, cae_vencimiento,
          creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, 'FACTURA', $3, '20123456786', 1, 'C', 11,
               '2026-12-14', 1000, 'CONSUMIDOR_FINAL', '{}'::jsonb, $4, $5, $6, $7, now(), now())`,
      [
        tenantId, ventaId, estado, usuarioId, numero,
        autorizado ? '75123456789012' : null,
        autorizado ? '2026-12-24' : null,
      ],
    )
  }

  it('trae clase, punto de venta, número y estado de la factura viva, y null si no hay', async () => {
    const autorizada = await ventaCobrada()
    const rechazada = await ventaCobrada()
    const sinFactura = await ventaCobrada()
    await comprobante(autorizada, 'AUTORIZADO', 12)
    await comprobante(rechazada, 'RECHAZADO', null)

    const mapa = await facturasVivasDeVentas(tenantId, [autorizada, rechazada, sinFactura])
    expect(mapa.get(autorizada)).toEqual({ clase: 'C', puntoDeVenta: 1, numero: 12, estado: 'AUTORIZADO' })
    // Una factura rechazada libera la venta: en el listado es como si nunca
    // se hubiera facturado.
    expect(mapa.get(rechazada) ?? null).toBeNull()
    expect(mapa.get(sinFactura) ?? null).toBeNull()
  })

  it('una venta con una rechazada y una autorizada muestra la autorizada', async () => {
    const v = await ventaCobrada()
    await comprobante(v, 'RECHAZADO', null)
    await comprobante(v, 'AUTORIZADO', 13)
    const mapa = await facturasVivasDeVentas(tenantId, [v])
    expect(mapa.get(v)).toMatchObject({ estado: 'AUTORIZADO', numero: 13 })
  })

  it('no cruza tenants y sin ids no consulta', async () => {
    const v = await ventaCobrada()
    await comprobante(v, 'AUTORIZADO', 14)
    expect((await facturasVivasDeVentas(otroTenantId, [v])).size).toBe(0)
    expect((await facturasVivasDeVentas(tenantId, [])).size).toBe(0)
  })
})

// El caso literal del feedback que abrió este ciclo, de punta a punta: un
// iPhone de lista US$ 300 cobrado con US$ 200 en billetes y el resto en pesos
// a 1485. Antes de este ciclo /ventas lo mostraba como "una venta de US$ 300";
// lo que tiene que decir es que se vendió US$ 300 y que entraron US$ 200 más
// $ 148.500.
//
// Va contra la base y no en cobrado.test.ts a propósito: lo que se prueba acá
// no es la aritmética —eso ya está— sino que `crearVenta` GUARDE los pagos de
// forma que las dos magnitudes salgan bien al leerlos.
describe('el caso del feedback: US$ 300 cobrados en dos monedas', () => {
  it('la venta se guarda con la mercadería en dólares y los pagos en su moneda', async () => {
    const { vendidoDeVenta, cobradoDePagos } = await import('@/lib/ventas/cobrado')

    const iphone = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, moneda, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, 'iPhone del feedback', 'PRODUCTO', 300, 'USD', 10, now(), now())
       RETURNING id`,
      [tenantId, `USD-FB-${Date.now()}`],
    )
    await conCosto(iphone.rows[0].id)

    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: iphone.rows[0].id, cantidad: d('1') }],
      pagos: [
        // US$ 200 en billetes: la base va en dólares y cubre el total en dólares.
        { medio: 'EFECTIVO', moneda: 'USD', cubre: 'USD', base: d('200'), cotizacion: d('1485') },
        // Los US$ 100 restantes, pagados en PESOS a 1485: `base` sigue yendo en
        // dólares (es lo que cubre) y el motor calcula los $ 148.500.
        { medio: 'EFECTIVO', moneda: 'ARS', cubre: 'USD', base: d('100'), cotizacion: d('1485') },
      ],
    })

    const venta = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.venta.findUniqueOrThrow({
        where: { id },
        select: {
          total: true, totalUsd: true, recargo: true,
          pagos: { select: { moneda: true, monto: true }, orderBy: { creadoEn: 'asc' } },
        },
      }),
    )

    // La mercadería no cambia: el iPhone es US$ 300 se pague como se pague.
    const vendido = vendidoDeVenta(venta)
    expect(vendido.ars.toString()).toBe('0')
    expect(vendido.usd.toString()).toBe('300')

    // Lo que entró al cajón, apilado por la moneda ENTREGADA.
    const cobrado = cobradoDePagos(venta.pagos)
    expect(cobrado.usd.toString()).toBe('200')
    expect(cobrado.ars.toString()).toBe('148500')

    // Y el defecto que este ciclo arregla, dicho como aserción: las dos
    // magnitudes NO son la misma, así que la pantalla tiene que mostrar las dos.
    expect(cobrado.usd.equals(vendido.usd)).toBe(false)
  })
})

describe('el costo se congela al cobrar', () => {
  it('toma el último INGRESO CON COSTO, no el ingreso más reciente', async () => {
    // Dos ingresos: el primero con costo, el segundo sin. El segundo es el más
    // reciente, y el que hay que ignorar — mismo criterio que el tile
    // "Último costo" de /inventario/[id].
    await ingresarStock({ tenantId, articuloId: remera, cantidad: d('10'),
      usuarioId, costoUnitario: d('600') })
    await ingresarStock({ tenantId, articuloId: remera, cantidad: d('5'),
      usuarioId, costoUnitario: null })

    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: remera, cantidad: d('2') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS',
        base: d('2000'), cotizacion: d('1') }],
    })

    const prisma = prismaParaTenant(tenantId)
    const items = await prisma.ventaItem.findMany({ where: { ventaId: venta.id } })
    expect(items[0].costoUnitario?.toString()).toBe('600')

    const guardada = await prisma.venta.findUniqueOrThrow({ where: { id: venta.id } })
    expect(guardada.costoArs.toString()).toBe('1200')        // 600 × 2
    expect(guardada.vendidoConCosto.toString()).toBe('2000') // 1000 × 2, a precio de lista
  })

  // El servicio no tiene costo de mercadería: su ítem queda siempre en NULL.
  it('un servicio, que no tiene costo, queda en NULL y no suma', async () => {
    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: servicio, cantidad: d('1') }], // $500, sin costo
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS',
        base: d('500'), cotizacion: d('1') }],
    })
    const prisma = prismaParaTenant(tenantId)
    const items = await prisma.ventaItem.findMany({ where: { ventaId: venta.id } })
    expect(items[0].costoUnitario).toBeNull()
    const guardada = await prisma.venta.findUniqueOrThrow({ where: { id: venta.id } })
    expect(guardada.costoArs.toString()).toBe('0')
    expect(guardada.vendidoConCosto.toString()).toBe('0')
  })

  // Un PRODUCTO que nunca tuvo un costo se vende igual (el bloqueo del ciclo de
  // cargar costo se sacó antes del primer deploy, ver docs/contexto/
  // proximos-pasos.md) y su ítem queda en NULL, afuera de las dos columnas
  // del margen.
  it('un producto sin ningún costo cargado se vende, queda en NULL y no suma', async () => {
    const templado = await crearArticulo({
      tenantId, usuarioId, nombre: 'Templado sin costo', tipo: 'PRODUCTO',
      precio: d('2000'), stockInicial: d('5'),
    })
    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: templado.id, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS',
        base: d('2000'), cotizacion: d('1') }],
    })
    const prisma = prismaParaTenant(tenantId)
    const items = await prisma.ventaItem.findMany({ where: { ventaId: venta.id } })
    expect(items[0].costoUnitario).toBeNull()
    const guardada = await prisma.venta.findUniqueOrThrow({ where: { id: venta.id } })
    expect(guardada.costoArs.toString()).toBe('0')
    expect(guardada.vendidoConCosto.toString()).toBe('0')
    expect(await stockDe(templado.id)).toBe('4')
  })

  // `VentaItem.costoUnitario` es pesos y alimenta `costoArs`, y el margen del
  // dashboard es una cuenta en pesos: un ítem en dólares queda afuera aunque su
  // costo también esté cargado (acá, en pesos). El margen en dólares quedó
  // para otro ciclo (decisión 5 del spec del costo en dólares, 2026-10-18).
  it('un ítem en dólares queda en NULL aunque el artículo tenga costo', async () => {
    const enUsd = await crearArticulo({
      tenantId, usuarioId, nombre: 'iPhone', tipo: 'PRODUCTO',
      precio: d('300'), moneda: 'USD', stockInicial: d('3'), costoUnitario: d('200000'),
    })
    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: enUsd.id, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'USD', cubre: 'USD',
        base: d('300'), cotizacion: d('1') }],
    })
    const prisma = prismaParaTenant(tenantId)
    const items = await prisma.ventaItem.findMany({ where: { ventaId: venta.id } })
    expect(items[0].costoUnitario).toBeNull()
    const guardada = await prisma.venta.findUniqueOrThrow({ where: { id: venta.id } })
    expect(guardada.costoArs.toString()).toBe('0')
    expect(guardada.vendidoConCosto.toString()).toBe('0')
  })

  // El caso que el ciclo del costo en dólares (2026-10-18) hizo posible: un
  // ítem en dólares con el costo TAMBIÉN en dólares. Sigue en NULL porque
  // `costoArs` es una cuenta en pesos; si alguien "arreglara" el congelado
  // para la misma moneda sin sumar `costoUsd` a la venta, US$ 700 entrarían
  // a `costoArs` como $ 700.
  it('un ítem en dólares con costo en dólares también queda en NULL', async () => {
    const enUsd = await crearArticulo({
      tenantId, usuarioId, nombre: 'iPhone 16', tipo: 'PRODUCTO',
      precio: d('1000'), moneda: 'USD', stockInicial: d('2'),
      costoUnitario: d('700'), monedaCosto: 'USD',
    })
    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: enUsd.id, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'USD', cubre: 'USD',
        base: d('1000'), cotizacion: d('1') }],
    })
    const prisma = prismaParaTenant(tenantId)
    const items = await prisma.ventaItem.findMany({ where: { ventaId: venta.id } })
    expect(items[0].costoUnitario).toBeNull()
    const guardada = await prisma.venta.findUniqueOrThrow({ where: { id: venta.id } })
    expect(guardada.costoArs.toString()).toBe('0')
    expect(guardada.vendidoConCosto.toString()).toBe('0')
  })

  // Ciclo del costo en dólares (2026-10-18), decisión 5: la venta congela
  // sólo costos en pesos. Un ítem en pesos cuyo último costo se cargó en
  // dólares queda en NULL — sin el filtro, US$ 8 entrarían a `costoArs` como
  // $ 8 y el margen del dashboard daría casi 100 %.
  //
  // Y NO cae al ingreso anterior en pesos: el último costo es el que vale hoy
  // (decisión 4), y congelar uno viejo porque está en la moneda cómoda haría
  // que la venta mida contra un precio de compra que ya no existe. Por eso el
  // caso carga primero uno en pesos: sin él, un filtro `monedaCosto: 'ARS'`
  // en el `where` pasaría este test en verde.
  it('un ítem en pesos cuyo último costo está en dólares queda en NULL y no suma', async () => {
    const cargador = await crearArticulo({
      tenantId, usuarioId, nombre: 'Cargador 20W', tipo: 'PRODUCTO',
      precio: d('15000'), stockInicial: d('5'), costoUnitario: d('9000'),
    })
    await ingresarStock({ tenantId, articuloId: cargador.id, cantidad: d('5'),
      usuarioId, costoUnitario: d('8'), monedaCosto: 'USD' })

    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: cargador.id, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS',
        base: d('15000'), cotizacion: d('1') }],
    })
    const prisma = prismaParaTenant(tenantId)
    const items = await prisma.ventaItem.findMany({ where: { ventaId: venta.id } })
    expect(items[0].costoUnitario).toBeNull()
    const guardada = await prisma.venta.findUniqueOrThrow({ where: { id: venta.id } })
    expect(guardada.costoArs.toString()).toBe('0')
    expect(guardada.vendidoConCosto.toString()).toBe('0')
  })

  // El par de arriba: con el último costo en pesos —cargado explícito, no por
  // default—, el ítem en pesos lo congela como siempre.
  it('un ítem en pesos con último costo en pesos lo congela igual que antes', async () => {
    const funda = await crearArticulo({
      tenantId, usuarioId, nombre: 'Funda silicona', tipo: 'PRODUCTO',
      precio: d('8000'), stockInicial: d('5'), costoUnitario: d('3500'), monedaCosto: 'ARS',
    })
    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: funda.id, cantidad: d('2') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS',
        base: d('16000'), cotizacion: d('1') }],
    })
    const prisma = prismaParaTenant(tenantId)
    const items = await prisma.ventaItem.findMany({ where: { ventaId: venta.id } })
    expect(items[0].costoUnitario?.toString()).toBe('3500')
    const guardada = await prisma.venta.findUniqueOrThrow({ where: { id: venta.id } })
    expect(guardada.costoArs.toString()).toBe('7000')
  })

  // La mitad que importa del par de columnas: las dos suman EXACTAMENTE los
  // mismos ítems, así que el margen nunca divide por mercadería cuyo costo no
  // se conoce. Acá el ítem sin costo es un servicio; el mismo caso con un
  // producto sin costo está en el describe "un producto sin costo se vende".
  it('con un producto con costo y un servicio, las dos columnas cubren sólo el producto', async () => {
    await ingresarStock({ tenantId, articuloId: remera, cantidad: d('10'),
      usuarioId, costoUnitario: d('600') })
    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [
        { articuloId: remera, cantidad: d('1') },   // $1000, costo 600
        { articuloId: servicio, cantidad: d('1') }, // $500, sin costo
      ],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS',
        base: d('1500'), cotizacion: d('1') }],
    })
    const prisma = prismaParaTenant(tenantId)
    const g = await prisma.venta.findUniqueOrThrow({ where: { id: venta.id } })
    expect(g.costoArs.toString()).toBe('600')
    expect(g.vendidoConCosto.toString()).toBe('1000')
    expect(g.total.toString()).toBe('1500')
  })

  // Distingue "el ÚLTIMO ingreso con costo" de "cualquier ingreso con costo":
  // acá hay DOS filas que califican (las dos tienen costo), con valores
  // distintos, así que el resultado depende de verdad del `orderBy`. Los
  // otros tres casos de este describe no lo hacen — en el primero sólo una
  // fila califica, y en el cuarto las dos que califican valen lo mismo—, así
  // que ninguno de ellos se daría cuenta si el desempate por `creadoEn`
  // estuviera invertido o ausente.
  it('con dos ingresos con costo, toma el del ingreso más reciente', async () => {
    await ingresarStock({ tenantId, articuloId: remera, cantidad: d('10'),
      usuarioId, costoUnitario: d('600') })
    await ingresarStock({ tenantId, articuloId: remera, cantidad: d('10'),
      usuarioId, costoUnitario: d('900') })

    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS',
        base: d('1000'), cotizacion: d('1') }],
    })

    const prisma = prismaParaTenant(tenantId)
    const items = await prisma.ventaItem.findMany({ where: { ventaId: venta.id } })
    expect(items[0].costoUnitario?.toString()).toBe('900')
  })
})

// Ciclo de cargar costo (2026-11-30): el bloqueo de la venta sin costo se
// construyó y se sacó antes del primer deploy —con 1307 productos con stock
// sin costo en un solo local, frenaba el mostrador—. Estos casos fijan el
// comportamiento de antes, que es el que vuelve a valer: un PRODUCTO sin
// costo se vende y congela NULL, y un costo cargado después (`cargarCosto`)
// cuenta para la venta siguiente. Cuando el bloqueo vuelva, son los que
// tienen que cambiar.
describe('un producto sin costo se vende', () => {
  const pagoArs = (base: string) =>
    [{ medio: 'EFECTIVO' as const, moneda: 'ARS' as const, cubre: 'ARS' as const,
      base: d(base), cotizacion: d('1') }]

  /** Un producto en pesos ingresado SIN costo: el stock entra, el costo no. */
  async function productoSinCosto(nombre: string, stock = '5'): Promise<string> {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre, tipo: 'PRODUCTO',
      precio: d('10000'), stockInicial: d(stock),
    })
    return a.id
  }

  it('se vende sin costo y congela NULL; después de cargarCosto congela ese costo', async () => {
    const id = await productoSinCosto('Templado con costo tardío')
    const prisma = prismaParaTenant(tenantId)

    const antes = await crearVenta({ tenantId, usuarioId,
      items: [{ articuloId: id, cantidad: d('1') }], pagos: pagoArs('10000') })
    const [itemAntes] = await prisma.ventaItem.findMany({ where: { ventaId: antes.id } })
    expect(itemAntes.costoUnitario).toBeNull()
    expect(await stockDe(id)).toBe('4')

    await cargarCosto({ tenantId, articuloId: id, usuarioId,
      costoUnitario: d('7400'), monedaCosto: 'ARS' })

    const despues = await crearVenta({ tenantId, usuarioId,
      items: [{ articuloId: id, cantidad: d('1') }], pagos: pagoArs('10000') })
    const [itemDespues] = await prisma.ventaItem.findMany({ where: { ventaId: despues.id } })
    expect(itemDespues.costoUnitario?.toString()).toBe('7400')
    expect(await stockDe(id)).toBe('3')

    // Lo congelado no se recalcula: la primera venta sigue en NULL.
    const [releido] = await prisma.ventaItem.findMany({ where: { ventaId: antes.id } })
    expect(releido.costoUnitario).toBeNull()
  })

  it('un carrito con un producto con costo y otro sin se vende, y sólo el primero cuenta para el costo', async () => {
    const auricular = await crearArticulo({
      tenantId, usuarioId, nombre: 'Auricular con costo', tipo: 'PRODUCTO',
      precio: d('10000'), stockInicial: d('3'), costoUnitario: d('5000'),
    })
    const sinCosto = await productoSinCosto('Cargador sin costo')

    const venta = await crearVenta({
      tenantId, usuarioId,
      items: [
        { articuloId: auricular.id, cantidad: d('1') },
        { articuloId: sinCosto, cantidad: d('1') },
      ],
      pagos: pagoArs('20000'),
    })

    const prisma = prismaParaTenant(tenantId)
    const items = await prisma.ventaItem.findMany({ where: { ventaId: venta.id } })
    const costoDe = (articuloId: string) =>
      items.find((i) => i.articuloId === articuloId)?.costoUnitario?.toString() ?? null
    expect(costoDe(auricular.id)).toBe('5000')
    expect(costoDe(sinCosto)).toBeNull()

    const g = await prisma.venta.findUniqueOrThrow({ where: { id: venta.id } })
    expect(g.total.toString()).toBe('20000')
    expect(g.costoArs.toString()).toBe('5000')
    expect(g.vendidoConCosto.toString()).toBe('10000')
    expect(await stockDe(auricular.id)).toBe('2')
    expect(await stockDe(sinCosto)).toBe('4')
  })

  it('un costo 0 es un costo: se congela 0, no NULL', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Llavero de regalo', tipo: 'PRODUCTO',
      precio: d('10000'), stockInicial: d('3'), costoUnitario: d('0'),
    })
    const venta = await crearVenta({ tenantId, usuarioId,
      items: [{ articuloId: a.id, cantidad: d('1') }], pagos: pagoArs('10000') })
    const prisma = prismaParaTenant(tenantId)
    const items = await prisma.ventaItem.findMany({ where: { ventaId: venta.id } })
    expect(items[0].costoUnitario?.toString()).toBe('0')
  })
})

/**
 * Cuántos backends distintos están esperando un lock ahora mismo, sin contar
 * el de `cliente`. Un solo backend bloqueado puede aparecer con VARIAS filas
 * en `pg_locks` (el `transactionid` que espera y el `tuple` intermedio), así
 * que se cuentan PIDs distintos y no filas: contar filas daría "dos esperando"
 * con uno solo. El porqué de `pg_locks` y no `pg_stat_activity` está en
 * `esperarBloqueoEn`, más arriba.
 */
async function bloqueados(cliente: Client): Promise<number> {
  const { rows } = await cliente.query(
    `SELECT count(DISTINCT pid)::int AS n
       FROM pg_locks
      WHERE granted = false
        AND pid <> pg_backend_pid()`,
  )
  return rows[0].n
}

/** Espera a que DOS backends distintos queden esperando un lock. */
async function esperarDosBloqueos(
  cliente: Client,
  { timeoutMs = 5_000, intervaloMs = 20 } = {},
): Promise<void> {
  const limite = Date.now() + timeoutMs
  while (Date.now() < limite) {
    if ((await bloqueados(cliente)) >= 2) return
    await new Promise((resolve) => setTimeout(resolve, intervaloMs))
  }
  throw new Error(
    `no quedaron dos backends esperando el lock dentro de ${timeoutMs}ms: ` +
      'la carrera que este test fuerza no llegó a solapar',
  )
}

describe('reemplazarPagos (corregir cómo se pagó una venta ya cobrada)', () => {
  /** Una venta de una remera, cobrada entera en efectivo. El caso base de
   *  todos los escenarios de acá: 1000 de mercadería en un solo pago. */
  async function ventaDeMil() {
    return crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })
  }

  const pagosDe = (ventaId: string) =>
    prismaParaTenant(tenantId).pago.findMany({
      where: { ventaId },
      orderBy: [{ creadoEn: 'asc' }, { id: 'asc' }],
    })

  const edicionesDe = (ventaId: string) =>
    prismaParaTenant(tenantId).edicionDeVenta.findMany({
      where: { ventaId },
      include: { pagos: true },
      orderBy: [{ creadoEn: 'asc' }, { id: 'asc' }],
    })

  it('cambia el medio de un pago y deja la venta cerrada', async () => {
    const { id } = await ventaDeMil()

    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [{ medio: 'TRANSFERENCIA', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })

    const pagos = await pagosDe(id)
    expect(pagos).toHaveLength(1)
    expect(pagos[0].medio).toBe('TRANSFERENCIA')
    expect(pagos[0].monto.toString()).toBe('1000')
  })

  it('parte un pago en dos y sigue cerrando', async () => {
    const { id } = await ventaDeMil()

    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [
        { medio: 'EFECTIVO', moneda: 'ARS', base: d('600'), cotizacion: d('1') },
        { medio: 'TRANSFERENCIA', moneda: 'ARS', base: d('400'), cotizacion: d('1') },
      ],
    })

    const pagos = await pagosDe(id)
    expect(pagos).toHaveLength(2)
    expect(pagos.map((p) => p.monto.toString()).sort()).toEqual(['400', '600'])
  })

  it('rechaza un juego de pagos que no cierra en pesos', async () => {
    const { id } = await ventaDeMil()

    await expect(
      reemplazarPagos({
        tenantId,
        ventaId: id,
        usuarioId,
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('900'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'PAGOS_NO_CIERRAN' })

    // Y la venta quedó exactamente como estaba: el rechazo se lleva la
    // transacción entera, así que ni el archivado ni el borrado sobreviven.
    const pagos = await pagosDe(id)
    expect(pagos).toHaveLength(1)
    expect(pagos[0].medio).toBe('EFECTIVO')
    expect(pagos[0].monto.toString()).toBe('1000')
    expect(await edicionesDe(id)).toHaveLength(0)
  })

  it('rechaza corregir una venta anulada', async () => {
    const { id } = await ventaDeMil()
    await anularVenta({ tenantId, ventaId: id, usuarioId })

    await expect(
      reemplazarPagos({
        tenantId,
        ventaId: id,
        usuarioId,
        pagos: [{ medio: 'TRANSFERENCIA', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'VENTA_ANULADA' })

    // Sin rastro: una venta anulada no acumula bitácora de correcciones.
    expect(await edicionesDe(id)).toHaveLength(0)
    expect((await pagosDe(id))[0].medio).toBe('EFECTIVO')
  })

  it('rechaza una venta que no existe en este tenant', async () => {
    await expect(
      reemplazarPagos({
        tenantId,
        ventaId: '00000000-0000-7000-8000-000000000000',
        usuarioId,
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'VENTA_INEXISTENTE' })
  })

  // La venta del OTRO negocio no es un caso aparte: RLS la esconde, así que
  // para esta transacción sencillamente no existe — igual que una inventada.
  // Es el mismo criterio con el que `exigirCliente` trata un cliente ajeno, y
  // lo único que el llamador tiene derecho a saber.
  it('una venta de otro tenant es indistinguible de una inexistente', async () => {
    const aj = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'AJE-1', 'Artículo del otro', 'PRODUCTO', 1000.00, 10, now(), now())
       RETURNING id`,
      [otroTenantId],
    )
    await conCosto(aj.rows[0].id, '1', otroTenantId, usuarioAjeno)
    const { id: ventaAjena } = await crearVenta({
      tenantId: otroTenantId,
      usuarioId: usuarioAjeno,
      items: [{ articuloId: aj.rows[0].id, cantidad: d('1') }],
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })

    await expect(
      reemplazarPagos({
        tenantId,
        ventaId: ventaAjena,
        usuarioId,
        pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'VENTA_INEXISTENTE' })

    // Y la del otro negocio quedó intacta.
    const pagosAjenos = await prismaParaTenant(otroTenantId).pago.findMany({
      where: { ventaId: ventaAjena },
    })
    expect(pagosAjenos).toHaveLength(1)
    expect(pagosAjenos[0].medio).toBe('EFECTIVO')
  })

  it('archiva los pagos viejos con sus Decimal intactos y el pagadoEn original', async () => {
    const { id } = await ventaDeMil()
    const antes = await pagosDe(id)

    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [{ medio: 'TRANSFERENCIA', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
      nota: '  era transferencia  ',
    })

    const ediciones = await edicionesDe(id)
    expect(ediciones).toHaveLength(1)
    expect(ediciones[0].nota).toBe('era transferencia')
    expect(ediciones[0].usuarioId).toBe(usuarioId)
    expect(ediciones[0].pagos).toHaveLength(1)
    expect(ediciones[0].pagos[0].medio).toBe('EFECTIVO')
    expect(ediciones[0].pagos[0].moneda).toBe('ARS')
    expect(ediciones[0].pagos[0].cubre).toBe('ARS')
    expect(ediciones[0].pagos[0].monto.toString()).toBe('1000')
    expect(ediciones[0].pagos[0].cotizacion.toString()).toBe('1')
    expect(ediciones[0].pagos[0].recargo.toString()).toBe('0')
    // El `pagadoEn` es el `creadoEn` del pago ORIGINAL y no el de la fila
    // archivada: la foto tiene que decir cuándo se cobró, no cuándo se
    // archivó.
    expect(ediciones[0].pagos[0].pagadoEn.getTime()).toBe(antes[0].creadoEn.getTime())
  })

  // La nota sigue la misma regla que el detalle de venta: vacío, sólo espacios
  // y ausente son lo MISMO — la ausencia del dato.
  it('sin nota, o con una nota en blanco, la edición queda con nota null', async () => {
    const { id } = await ventaDeMil()

    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [{ medio: 'TRANSFERENCIA', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })
    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [{ medio: 'TARJETA_DEBITO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
      nota: '   \n  ',
    })

    const ediciones = await edicionesDe(id)
    expect(ediciones).toHaveLength(2)
    expect(ediciones.every((e) => e.nota === null)).toBe(true)
  })

  it('el porcentaje que la venta ya tenía sobrevive a corregir OTRO pago', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: `Crédito congelado por la corrección ${Date.now()}`,
      medio: 'TARJETA_CREDITO',
      cuotas: 12,
      recargoPorcentaje: d('40'),
    })

    // La venta se cobra con el plan al valor de hoy…
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('600'),
          cotizacion: d('1'),
          planId: plan.id,
        },
        { medio: 'EFECTIVO', moneda: 'ARS', base: d('400'), cotizacion: d('1') },
      ],
    })
    const recargoOriginal = (
      await prismaParaTenant(tenantId).pago.findFirstOrThrow({
        where: { ventaId: id, medio: 'TARJETA_CREDITO' },
      })
    ).recargo.toString()
    expect(recargoOriginal).toBe('240')

    // …el dueño sube el plan…
    await prismaParaTenant(tenantId).planDePago.update({
      where: { id: plan.id },
      data: { recargoPorcentaje: d('99') },
    })

    // …y alguien corrige el medio del OTRO pago, el que no tiene plan.
    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('600'),
          cotizacion: d('1'),
          planId: plan.id,
        },
        { medio: 'TRANSFERENCIA', moneda: 'ARS', base: d('400'), cotizacion: d('1') },
      ],
    })

    const credito = await prismaParaTenant(tenantId).pago.findFirstOrThrow({
      where: { ventaId: id, medio: 'TARJETA_CREDITO' },
    })
    expect(credito.recargo.toString()).toBe(recargoOriginal)
    expect(credito.porcentaje?.toString()).toBe('40')
    // Y el caché de la venta sigue diciendo lo mismo que sus pagos.
    const venta = await prismaParaTenant(tenantId).venta.findUniqueOrThrow({ where: { id } })
    expect(venta.recargo.toString()).toBe('240')
  })

  // La otra mitad de la misma regla: un plan que la venta NO tenía entra con
  // el porcentaje de HOY, porque ahí sí es un cobro nuevo.
  it('un plan que la venta NO tenía entra con el porcentaje de hoy', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: `Crédito nuevo de la corrección ${Date.now()}`,
      medio: 'TARJETA_CREDITO',
      cuotas: 6,
      recargoPorcentaje: d('50'),
    })
    const { id } = await ventaDeMil()

    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('1000'),
          cotizacion: d('1'),
          planId: plan.id,
        },
      ],
    })

    const pagos = await pagosDe(id)
    expect(pagos[0].porcentaje?.toString()).toBe('50')
    expect(pagos[0].recargo.toString()).toBe('500')
    expect(pagos[0].monto.toString()).toBe('1500')
  })

  // La baja de un plan NO puede volver incorregible una venta que ya lo usaba.
  //
  // `resolverPagosConRecargo` trata `desactivadoEn` como inexistente, y para
  // COBRAR eso es correcto: un plan dado de baja no se reactiva, se elige
  // otro. La corrección revalida el juego ENTERO, así que ese mismo plan
  // —que nadie está eligiendo de nuevo, viene de la venta— se vuelve a
  // resolver y hacía fallar la operación completa: corregir el medio del pago
  // en EFECTIVO de una venta de marzo devolvía "Ese plan de pago ya no está
  // disponible. Recargá la pantalla y elegí otro.", y ni recargar ni elegir
  // otro son salidas — elegir otro reescribiría lo que ese pago dice que fue.
  //
  // Es la misma decisión que este ciclo ya tomó para el PORCENTAJE ("un plan
  // que la venta ya tenía no es un cobro nuevo"), aplicada a la otra columna
  // del mismo plan, y la misma que la pantalla ya tomaba al MOSTRARLO.
  it('un plan dado de baja no impide corregir OTRO pago de la venta que lo usaba', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: `Crédito que el local retira ${Date.now()}`,
      medio: 'TARJETA_CREDITO',
      cuotas: 12,
      recargoPorcentaje: d('40'),
    })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('600'),
          cotizacion: d('1'),
          planId: plan.id,
        },
        { medio: 'EFECTIVO', moneda: 'ARS', base: d('400'), cotizacion: d('1') },
      ],
    })

    // El local retira el plan: deja de ofrecerlo de hoy en adelante.
    await desactivarPlan({ tenantId, id: plan.id })

    // Y alguien corrige el medio del pago en EFECTIVO, que no tiene nada que
    // ver con el plan. El pago de crédito viaja igual, con el mismo planId,
    // porque la corrección manda el juego entero.
    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('600'),
          cotizacion: d('1'),
          planId: plan.id,
        },
        { medio: 'TRANSFERENCIA', moneda: 'ARS', base: d('400'), cotizacion: d('1') },
      ],
    })

    const pagos = await pagosDe(id)
    expect(pagos.map((p) => p.medio).sort()).toEqual(['TARJETA_CREDITO', 'TRANSFERENCIA'])
    // Y el pago del plan dado de baja quedó exactamente como estaba: su plan,
    // su porcentaje congelado y su recargo.
    const credito = pagos.find((p) => p.medio === 'TARJETA_CREDITO')!
    expect(credito.planDePagoId).toBe(plan.id)
    expect(credito.porcentaje?.toString()).toBe('40')
    expect(credito.recargo.toString()).toBe('240')
  })

  // La otra mitad, sin la cual la de arriba sería "tolerar cualquier plan dado
  // de baja": uno que la venta NO tenía sí es un cobro nuevo, y ahí la regla
  // de `crearVenta` sigue valiendo entera.
  it('un plan dado de baja que la venta NO tenía se sigue rechazando', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: `Crédito ajeno a esta venta ${Date.now()}`,
      medio: 'TARJETA_CREDITO',
      cuotas: 6,
      recargoPorcentaje: d('50'),
    })
    await desactivarPlan({ tenantId, id: plan.id })
    // La venta se cobró en efectivo: nunca tuvo este plan ni ningún otro.
    const { id } = await ventaDeMil()

    await expect(
      reemplazarPagos({
        tenantId,
        ventaId: id,
        usuarioId,
        pagos: [
          {
            medio: 'TARJETA_CREDITO',
            moneda: 'ARS',
            base: d('1000'),
            cotizacion: d('1'),
            planId: plan.id,
          },
        ],
      }),
    ).rejects.toMatchObject({ codigo: 'PLAN_INEXISTENTE' })

    // Y la venta quedó como estaba.
    const pagos = await pagosDe(id)
    expect(pagos).toHaveLength(1)
    expect(pagos[0].medio).toBe('EFECTIVO')
    expect(await edicionesDe(id)).toHaveLength(0)
  })

  // Y la tolerancia es del plan que la venta TRAÍA, no de las claves de
  // `porcentajesPrevios`: ese mapa excluye los pagos cobrados antes de que
  // existiera `Pago.porcentaje`, así que derivarla de ahí dejaba sin
  // tolerancia justo a las ventas más viejas, que son las que más chance
  // tienen de haber usado un plan que el local ya retiró.
  it('tolera el plan de un pago viejo aunque su porcentaje esté en NULL', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: `Crédito de antes del porcentaje ${Date.now()}`,
      medio: 'TARJETA_CREDITO',
      cuotas: 3,
      recargoPorcentaje: d('25'),
    })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('600'),
          cotizacion: d('1'),
          planId: plan.id,
        },
        { medio: 'EFECTIVO', moneda: 'ARS', base: d('400'), cotizacion: d('1') },
      ],
    })
    // Como lo dejaba el cobro antes de la Task 2: el recargo congelado, el
    // porcentaje en NULL. Se escribe como owner porque `pagos` es append-only
    // para la app y esta fila simula un estado anterior al ciclo.
    await owner.query(
      `UPDATE pagos SET porcentaje = NULL WHERE venta_id = $1 AND medio = 'TARJETA_CREDITO'`,
      [id],
    )
    await desactivarPlan({ tenantId, id: plan.id })

    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('600'),
          cotizacion: d('1'),
          planId: plan.id,
        },
        { medio: 'TRANSFERENCIA', moneda: 'ARS', base: d('400'), cotizacion: d('1') },
      ],
    })

    const credito = (await pagosDe(id)).find((p) => p.medio === 'TARJETA_CREDITO')!
    expect(credito.planDePagoId).toBe(plan.id)
    // Sin porcentaje previo cae al de HOY, que es lo que el diálogo avisa.
    expect(credito.porcentaje?.toString()).toBe('25')
  })

  it('recalcula el caché Venta.recargo con el juego nuevo', async () => {
    const plan = await crearPlan({
      tenantId,
      nombre: `Crédito del caché ${Date.now()}`,
      medio: 'TARJETA_CREDITO',
      cuotas: 3,
      recargoPorcentaje: d('25'),
    })
    const { id } = await crearVenta({
      tenantId,
      usuarioId,
      items: [{ articuloId: remera, cantidad: d('1') }],
      pagos: [
        {
          medio: 'TARJETA_CREDITO',
          moneda: 'ARS',
          base: d('1000'),
          cotizacion: d('1'),
          planId: plan.id,
        },
      ],
    })
    expect(
      (
        await prismaParaTenant(tenantId).venta.findUniqueOrThrow({ where: { id } })
      ).recargo.toString(),
    ).toBe('250')

    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })

    const venta = await prismaParaTenant(tenantId).venta.findUniqueOrThrow({ where: { id } })
    expect(venta.recargo.toString()).toBe('0')
    // La mercadería NO se movió.
    expect(venta.total.toString()).toBe('1000')
    expect(venta.totalUsd.toString()).toBe('0')
  })

  it('dos correcciones seguidas encadenan: el antes de la segunda es lo que dejó la primera', async () => {
    const { id } = await ventaDeMil()

    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [{ medio: 'TRANSFERENCIA', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })
    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [{ medio: 'TARJETA_DEBITO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })

    const ediciones = await edicionesDe(id)
    expect(ediciones).toHaveLength(2)
    expect(ediciones[0].pagos[0].medio).toBe('EFECTIVO')
    expect(ediciones[1].pagos[0].medio).toBe('TRANSFERENCIA')
    expect((await pagosDe(id))[0].medio).toBe('TARJETA_DEBITO')
  })

  // Un artículo en dólares, dado de alta crudo como owner — igual que el
  // describe `venta con artículos en dólares`, y por el mismo motivo: el
  // `crearArticulo` de lib/ no toma `moneda`, y los fixtures fijos del
  // `beforeAll` son todos en pesos. El `sku` se sortea para no chocar.
  let contadorUsd = 0
  async function articuloEnDolares(precio: Prisma.Decimal): Promise<string> {
    contadorUsd += 1
    const r = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, moneda, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, 'iPhone de la corrección', 'PRODUCTO', $3, 'USD', 1000, now(), now())
       RETURNING id`,
      [tenantId, `COR-USD-${Date.now()}-${contadorUsd}`, precio.toString()],
    )
    await conCosto(r.rows[0].id)
    return r.rows[0].id
  }

  /**
   * El caso del feedback que originó el ciclo de USD, ya cobrado: un iPhone de
   * US$ 300 y una remera de $ 1000 en la misma operación. Deja la venta con
   * `total = 1000` y `totalUsd = 300`, que es lo único con lo que la mitad en
   * dólares del invariante se puede ejercitar de verdad.
   */
  async function ventaMixta() {
    const iphone = await articuloEnDolares(d('300'))
    return crearVenta({
      tenantId,
      usuarioId,
      items: [
        { articuloId: iphone, cantidad: d('1') },
        { articuloId: remera, cantidad: d('1') },
      ],
      pagos: [
        { medio: 'EFECTIVO', moneda: 'USD', cubre: 'USD', base: d('300'), cotizacion: d('1') },
        { medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS', base: d('1000'), cotizacion: d('1') },
      ],
    })
  }

  // Los catorce casos de arriba corren todos contra ventas en pesos, así que
  // `usd: venta.totalUsd` —la mitad en dólares de la revalidación— no estaba
  // clavada por ninguno: cambiarla por un cero fijo los dejaba a todos en
  // verde mientras habilitaba reemplazar los pagos de una venta en dólares por
  // un juego que no cubre el total en dólares. Plata ya cobrada, y justo el
  // escenario que originó el ciclo de USD.
  it('corrige una venta mixta repartiendo de nuevo entre las DOS monedas', async () => {
    const { id } = await ventaMixta()

    // El reparto del feedback: US$ 200 en billetes y los otros US$ 100 con
    // pesos a 1485, más la remera aparte. Nada divide: la base del pago que
    // cubre dólares se tipea EN DÓLARES y el servidor multiplica.
    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [
        { medio: 'EFECTIVO', moneda: 'USD', cubre: 'USD', base: d('200'), cotizacion: d('1') },
        {
          medio: 'TRANSFERENCIA',
          moneda: 'ARS',
          cubre: 'USD',
          base: d('100'),
          cotizacion: d('1485'),
        },
        { medio: 'TARJETA_DEBITO', moneda: 'ARS', cubre: 'ARS', base: d('1000'), cotizacion: d('1') },
      ],
    })

    const pagos = await pagosDe(id)
    expect(pagos).toHaveLength(3)
    const porMedio = new Map(pagos.map((p) => [p.medio, p]))
    expect(porMedio.get('EFECTIVO')!.monto.toString()).toBe('200')
    expect(porMedio.get('EFECTIVO')!.cubre).toBe('USD')
    // Los pesos entregados por los US$ 100: 100 × 1485, multiplicado por el
    // servidor y no tipeado por la pantalla.
    expect(porMedio.get('TRANSFERENCIA')!.monto.toString()).toBe('148500')
    expect(porMedio.get('TRANSFERENCIA')!.cubre).toBe('USD')
    expect(porMedio.get('TRANSFERENCIA')!.cotizacion.toString()).toBe('1485')
    expect(porMedio.get('TARJETA_DEBITO')!.monto.toString()).toBe('1000')
    expect(porMedio.get('TARJETA_DEBITO')!.cubre).toBe('ARS')

    // Y la mercadería sigue diciendo lo mismo en las dos monedas.
    const venta = await prismaParaTenant(tenantId).venta.findUniqueOrThrow({ where: { id } })
    expect(venta.total.toString()).toBe('1000')
    expect(venta.totalUsd.toString()).toBe('300')
  })

  it('rechaza un juego que cierra en pesos pero NO en dólares', async () => {
    const { id } = await ventaMixta()

    await expect(
      reemplazarPagos({
        tenantId,
        ventaId: id,
        usuarioId,
        pagos: [
          // 250 y no 300: los pesos cierran, los dólares no. Una venta que
          // cierra en una sola moneda es tan inválida como la que no cierra a
          // secas.
          { medio: 'EFECTIVO', moneda: 'USD', cubre: 'USD', base: d('250'), cotizacion: d('1') },
          { medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS', base: d('1000'), cotizacion: d('1') },
        ],
      }),
    ).rejects.toMatchObject({ codigo: 'PAGOS_NO_CIERRAN' })

    // Y la venta quedó como estaba, con sus dos pagos originales.
    const pagos = await pagosDe(id)
    expect(pagos).toHaveLength(2)
    expect(pagos.map((p) => p.monto.toString()).sort()).toEqual(['1000', '300'])
    expect(await edicionesDe(id)).toHaveLength(0)
  })

  // `reemplazarPagos` es el TERCER escritor de una FK `usuario_id` —después de
  // `crearVenta` y `anularVenta`, que tienen su caso equivalente— y las FK de
  // Postgres no ven RLS: sus triggers corren como dueño de la tabla, exento
  // mientras no haya FORCE ROW LEVEL SECURITY. Sin este caso, borrar la línea
  // de `exigirUsuario` pasaba los catorce de arriba y escribía un `usuario_id`
  // ajeno en `ediciones_venta`, que es `onDelete: Restrict`: el otro negocio
  // queda sin poder dar de baja a su empleado y sin diagnóstico posible desde
  // adentro. El porqué completo está en `lib/ventas/pertenencia.ts`.
  it('rechaza un usuarioId de otro tenant sin tocar la venta ni dejar bitácora', async () => {
    const { id } = await ventaDeMil()

    await expect(
      reemplazarPagos({
        tenantId,
        ventaId: id,
        usuarioId: usuarioAjeno,
        pagos: [{ medio: 'TRANSFERENCIA', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
      }),
    ).rejects.toMatchObject({ codigo: 'USUARIO_INEXISTENTE' })

    // El chequeo va ANTES de crear la edición justamente para esto: si fuera
    // después, la fila ya habría quedado escrita con la FK ajena.
    expect(await edicionesDe(id)).toHaveLength(0)
    const pagos = await pagosDe(id)
    expect(pagos).toHaveLength(1)
    expect(pagos[0].medio).toBe('EFECTIVO')

    // Y la consecuencia se mide donde de verdad duele, leyendo como OWNER —que
    // no pasa por RLS—: ninguna edición, de ninguna venta, quedó apuntando al
    // empleado del otro negocio. Desde adentro del tenant esa fila sería
    // invisible, que es exactamente lo que hace indiagnosticable el daño.
    //
    // Se mide así y no borrando al usuario ajeno, como hace el caso gemelo de
    // `crearVenta` con `clienteAjeno`: ahí el motor rechaza antes de crear
    // nada, y acá el caso de la venta ajena, más arriba, dejó a propósito una
    // venta del otro negocio apuntándole — el `DELETE` fallaría por esa otra
    // FK y el caso mediría cualquier cosa menos lo suyo.
    const apuntando = await owner.query(
      'SELECT count(*)::int AS n FROM ediciones_venta WHERE usuario_id = $1',
      [usuarioAjeno],
    )
    expect(apuntando.rows[0].n).toBe(0)
  })

  it('no toca el stock, ni los movimientos, ni los ítems, ni el número de venta', async () => {
    const { id, numero } = await ventaDeMil()
    const stockAntes = await stockDe(remera)
    const ventaAntes = await prismaParaTenant(tenantId).venta.findUniqueOrThrow({ where: { id } })
    const movimientosAntes = await prismaParaTenant(tenantId).movimientoStock.count({
      where: { ventaId: id },
    })
    const itemsAntes = await prismaParaTenant(tenantId).ventaItem.findMany({
      where: { ventaId: id },
    })

    await reemplazarPagos({
      tenantId,
      ventaId: id,
      usuarioId,
      pagos: [{ medio: 'TRANSFERENCIA', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
    })

    const venta = await prismaParaTenant(tenantId).venta.findUniqueOrThrow({ where: { id } })
    expect(venta.numero).toBe(numero)
    // Los tres cachés que describen la MERCADERÍA no se mueven: sólo
    // `recargo`, que es el único que habla de los pagos.
    expect(venta.costoArs.toString()).toBe(ventaAntes.costoArs.toString())
    expect(venta.vendidoConCosto.toString()).toBe(ventaAntes.vendidoConCosto.toString())
    expect(venta.total.toString()).toBe(ventaAntes.total.toString())
    expect(await stockDe(remera)).toBe(stockAntes)
    expect(
      await prismaParaTenant(tenantId).movimientoStock.count({ where: { ventaId: id } }),
    ).toBe(movimientosAntes)
    const itemsDespues = await prismaParaTenant(tenantId).ventaItem.findMany({
      where: { ventaId: id },
    })
    expect(itemsDespues.map((i) => i.id).sort()).toEqual(itemsAntes.map((i) => i.id).sort())
  })

  // La carrera que el lock de la fila de la venta existe para cerrar, forzada
  // de verdad: se toma el lock desde AFUERA, se largan las dos correcciones
  // —que quedan las dos esperándolo, comprobado contra `pg_locks`— y recién
  // ahí se suelta.
  //
  // Con el lock tomado ANTES de leer nada, las dos se serializan enteras: una
  // archiva EFECTIVO y la otra archiva lo que dejó la primera. Sin él, las dos
  // leerían el mismo estado anterior y las dos archivarían EFECTIVO — la plata
  // quedaría bien (el último juego de pagos es uno solo y cierra) y la
  // bitácora diría que se pasó de A a C dos veces cuando se pasó de A a B y de
  // B a C.
  //
  // Las aserciones NO dependen del orden de las ediciones a propósito:
  // `creado_en` sale de `CURRENT_TIMESTAMP`, que dentro de una transacción es
  // la hora de ARRANQUE, no la del commit — así que dos transacciones que se
  // serializan por el lock pueden quedar grabadas en el orden inverso al que
  // corrieron. Lo que se afirma es la propiedad, no la secuencia: exactamente
  // UNA de las dos vio el estado original.
  it('dos correcciones simultáneas no archivan la misma foto', async () => {
    const { id } = await ventaDeMil()

    const tomador = new Client({ connectionString: urlOwner() })
    await tomador.connect()
    let correcciones: Promise<PromiseSettledResult<void>[]> | null = null
    try {
      await tomador.query('BEGIN')
      await tomador.query('SELECT id FROM ventas WHERE id = $1 FOR UPDATE', [id])

      correcciones = Promise.allSettled([
        reemplazarPagos({
          tenantId,
          ventaId: id,
          usuarioId,
          pagos: [{ medio: 'TRANSFERENCIA', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
        }),
        reemplazarPagos({
          tenantId,
          ventaId: id,
          usuarioId,
          pagos: [{ medio: 'TARJETA_DEBITO', moneda: 'ARS', base: d('1000'), cotizacion: d('1') }],
        }),
      ])

      // Las DOS esperando, no una: soltar el lock con una sola en cola dejaría
      // a la otra llegando recién después del commit de la primera, y el
      // solape que este test fuerza no existiría.
      await esperarDosBloqueos(tomador)
    } finally {
      await tomador.query('ROLLBACK').catch(() => {})
      await tomador.end()
    }

    const resultados = await correcciones!
    expect(resultados.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])

    const ediciones = await edicionesDe(id)
    expect(ediciones).toHaveLength(2)
    const archivados = ediciones.flatMap((e) => e.pagos.map((p) => p.medio))
    expect(archivados).toHaveLength(2)
    // Exactamente UNA archivó el estado original. Sin el lock, las dos.
    expect(archivados.filter((m) => m === 'EFECTIVO')).toHaveLength(1)

    // Y la que corrió segunda archivó lo que había dejado la primera, así que
    // el estado final es el de la otra.
    const pisado = archivados.find((m) => m !== 'EFECTIVO')
    const pagos = await pagosDe(id)
    expect(pagos).toHaveLength(1)
    expect(pagos[0].medio).not.toBe(pisado)
    expect(pagos[0].monto.toString()).toBe('1000')
  })
})
