import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from 'pg'
import { Prisma } from '@/generated/prisma/client'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant, crearUsuario } from './datos'
import { ErrorDeInventario } from '@/lib/inventario/errores'

// Import DINÁMICO de todo lo que arrastre lib/db.ts: ese módulo construye su
// Pool AL IMPORTARSE, leyendo DATABASE_URL, que no está seteada globalmente.
// Mismo patrón que test/ventas.test.ts.
let enTransaccionDeTenant: typeof import('@/lib/tenant/transaccion').enTransaccionDeTenant
let ajustarStock: typeof import('@/lib/inventario/stock').ajustarStock
let ingresarStock: typeof import('@/lib/inventario/stock').ingresarStock
let cargarCosto: typeof import('@/lib/inventario/stock').cargarCosto
let corregirStock: typeof import('@/lib/inventario/stock').corregirStock
let crearArticulo: typeof import('@/lib/inventario/articulos').crearArticulo
let DESCRIPCION_MAXIMA: typeof import('@/lib/inventario/articulos').DESCRIPCION_MAXIMA
let editarArticulo: typeof import('@/lib/inventario/articulos').editarArticulo
let desactivarArticulo: typeof import('@/lib/inventario/articulos').desactivarArticulo
let reactivarArticulo: typeof import('@/lib/inventario/articulos').reactivarArticulo
let borrarArticulo: typeof import('@/lib/inventario/articulos').borrarArticulo
let resumenDeBorrado: typeof import('@/lib/inventario/articulos').resumenDeBorrado
let ultimosCostos: typeof import('@/lib/inventario/ultimo-costo').ultimosCostos
let unidadesLibres: typeof import('@/lib/inventario/unidades').unidadesLibres
let darDeBajaUnidad: typeof import('@/lib/inventario/stock').darDeBajaUnidad

const d = (v: string) => new Prisma.Decimal(v)

let owner: Client
let tenantId: string
let usuarioId: string
let remera: string
let servicio: string
let otroTenantId: string
let usuarioAjeno: string

async function stockDe(articuloId: string): Promise<string> {
  const { rows } = await owner.query(`SELECT stock FROM articulos WHERE id = $1`, [articuloId])
  return new Prisma.Decimal(rows[0].stock).toString()
}

/** La rama del árbol a la que quedó colgado un artículo, o `null` si no cuelga
 *  de ninguna. Se lee con el OWNER, así que ve el árbol entero: lo que se está
 *  probando es qué escribió el motor, no qué deja ver RLS —eso es
 *  test/rls.test.ts—. */
async function categoriaDe(
  articuloId: string,
): Promise<{ nombre: string; padre: string | null } | null> {
  const { rows } = await owner.query(
    `SELECT c.nombre, p.nombre AS padre
       FROM articulos a
       JOIN categorias c ON c.id = a.categoria_id
       LEFT JOIN categorias p ON p.id = c.padre_id
      WHERE a.id = $1`,
    [articuloId],
  )
  return rows.length === 0 ? null : { nombre: rows[0].nombre, padre: rows[0].padre }
}

/** El id de la rama de la que cuelga un artículo. Desde que la categoría se
 *  ELIGE en vez de tipearse, los tests necesitan ids, y la forma barata de
 *  conseguir uno es crear la rama con el camino de texto —que sigue vivo para
 *  el seed— y leer a dónde quedó apuntando. */
async function categoriaIdDe(articuloId: string): Promise<string> {
  const { rows } = await owner.query(
    `SELECT categoria_id FROM articulos WHERE id = $1`,
    [articuloId],
  )
  return rows[0].categoria_id
}

/** El artículo tal como quedó escrito, leído con el OWNER —mismo motivo que
 *  `categoriaDe`—. `precio` y `stock` vuelven como `Decimal` de Prisma y no
 *  como string crudo de `pg`, para que los tests puedan comparar `.toString()`
 *  igual que en el resto del archivo. */
async function leerArticulo(
  articuloId: string,
): Promise<{ moneda: string; precio: Prisma.Decimal; stock: Prisma.Decimal; descripcion: string }> {
  const { rows } = await owner.query(
    `SELECT moneda, precio, stock, descripcion FROM articulos WHERE id = $1`,
    [articuloId],
  )
  return {
    moneda: rows[0].moneda,
    precio: new Prisma.Decimal(rows[0].precio),
    stock: new Prisma.Decimal(rows[0].stock),
    descripcion: rows[0].descripcion,
  }
}

/** Un artículo que YA lleva serie, con una unidad libre por cada IMEI de la
 *  lista y el stock ya asentado en esa misma cantidad — el estado en el que
 *  queda un artículo real después de `prenderSerie`, armado directo por SQL
 *  para no encadenar un ciclo completo sólo para llegar al punto de partida
 *  de estos tests. */
async function crearArticuloConSerie(nombre: string, imeis: string[]) {
  const a = await owner.query(
    `INSERT INTO articulos
       (id, tenant_id, sku, nombre, tipo, precio, stock, lleva_serie, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, $2, $3, 'PRODUCTO', 1000.00, $4, true, now(), now())
     RETURNING id`,
    [tenantId, `SKU-${crypto.randomUUID()}`, nombre, imeis.length],
  )
  const articuloId = a.rows[0].id
  for (const imei of imeis) {
    await owner.query(
      `INSERT INTO unidades_articulo
         (id, tenant_id, articulo_id, imei, ingresada_por_id, ingresada_en, creado_en)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, now(), now())`,
      [tenantId, articuloId, imei, usuarioId],
    )
  }
  return { id: articuloId as string }
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ enTransaccionDeTenant } = await import('@/lib/tenant/transaccion'))
  ;({ ajustarStock, ingresarStock, cargarCosto, corregirStock, darDeBajaUnidad } = await import(
    '@/lib/inventario/stock'
  ))
  ;({
    crearArticulo, editarArticulo, desactivarArticulo, reactivarArticulo,
    borrarArticulo, resumenDeBorrado, DESCRIPCION_MAXIMA,
  } = await import('@/lib/inventario/articulos'))
  ;({ unidadesLibres } = await import('@/lib/inventario/unidades'))
  ;({ ultimosCostos } = await import('@/lib/inventario/ultimo-costo'))

  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  tenantId = await crearTenant(owner, `inventario-${Date.now()}`)

  const u = await owner.query(
    `INSERT INTO users (id, tenant_id, nombre, email, rol, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'Vendedor', 'v@inv.test', 'EMPLEADO', now(), now())
     RETURNING id`,
    [tenantId],
  )
  usuarioId = u.rows[0].id

  const a = await owner.query(
    `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'REM-1', 'Remera', 'PRODUCTO', 1000.00, 0, now(), now()),
            (gen_random_uuid(), $1, 'SRV-1', 'Arreglo', 'SERVICIO', 500.00, 0, now(), now())
     RETURNING id, sku`,
    [tenantId],
  )
  const porSku = (sku: string) => a.rows.find((r: { sku: string }) => r.sku === sku).id
  remera = porSku('REM-1')
  servicio = porSku('SRV-1')

  // El otro negocio. Sus filas existen y las FKs de Postgres las aceptarían
  // —sus triggers corren como dueño de la tabla, exento de RLS—, así que el
  // chequeo de pertenencia tiene que ser del motor.
  otroTenantId = await crearTenant(owner, `inventario-otro-${Date.now()}`)
  const ua = await owner.query(
    `INSERT INTO users (id, tenant_id, nombre, email, rol, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'Ajeno', 'a@inv.test', 'EMPLEADO', now(), now())
     RETURNING id`,
    [otroTenantId],
  )
  usuarioAjeno = ua.rows[0].id
})

afterAll(async () => {
  await owner.end()
})

describe('ajustarStock', () => {
  it('un ingreso suma y queda registrado con su nota', async () => {
    const antes = new Prisma.Decimal(await stockDe(remera))

    await ajustarStock({
      tenantId,
      articuloId: remera,
      delta: d('25'),
      motivo: 'INGRESO',
      usuarioId,
      nota: 'compra al proveedor',
    })

    expect(await stockDe(remera)).toBe(antes.plus(25).toString())

    const mov = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findFirst({
        where: { articuloId: remera, motivo: 'INGRESO' },
        orderBy: { creadoEn: 'desc' },
      }),
    )
    expect(mov?.nota).toBe('compra al proveedor')
    expect(mov?.ventaId).toBeNull()
  })

  it('un ajuste negativo devuelve a cero un stock negativo', async () => {
    await owner.query(`UPDATE articulos SET stock = -5 WHERE id = $1`, [remera])
    await ajustarStock({
      tenantId, articuloId: remera, delta: d('5'), motivo: 'AJUSTE', usuarioId,
    })
    expect(await stockDe(remera)).toBe('0')
  })

  it('rechaza un artículo que no existe', async () => {
    await expect(
      ajustarStock({
        tenantId,
        articuloId: '00000000-0000-7000-8000-000000000000',
        delta: d('1'),
        motivo: 'AJUSTE',
        usuarioId,
      }),
    ).rejects.toMatchObject({ codigo: 'ARTICULO_INEXISTENTE' })
  })

  it('rechaza un usuarioId de otro tenant', async () => {
    await expect(
      ajustarStock({ tenantId, articuloId: remera, delta: d('1'), motivo: 'AJUSTE', usuarioId: usuarioAjeno }),
    ).rejects.toMatchObject({ codigo: 'USUARIO_INEXISTENTE' })
  })

  // El tipo de `motivo` sólo protege a los llamadores tipados. Un body JSON ya
  // parseado pasa 'VENTA' sin que TypeScript se entere, y eso crearía un
  // movimiento VENTA con `ventaId` null — rompiendo la invariante sobre la que
  // está construido el filtro de `anularVenta`. El `as never` emula al
  // llamador sin tipos, que es el único que puede hacerlo.
  it('rechaza un motivo que no le corresponde, como VENTA', async () => {
    await expect(
      ajustarStock({ tenantId, articuloId: remera, delta: d('1'), motivo: 'VENTA' as never, usuarioId }),
    ).rejects.toMatchObject({ codigo: 'MOTIVO_INVALIDO' })

    const movs = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findMany({ where: { articuloId: remera, motivo: 'VENTA', ventaId: null } }),
    )
    expect(movs, 'quedó un movimiento VENTA sin venta asociada').toHaveLength(0)
  })

  it('rechaza un delta con más decimales de los que la columna guarda', async () => {
    await expect(
      ajustarStock({ tenantId, articuloId: remera, delta: d('1.0005'), motivo: 'INGRESO', usuarioId }),
    ).rejects.toMatchObject({ codigo: 'ESCALA_EXCEDIDA' })
  })

  // El cambio de comportamiento de este ciclo: antes esta función dejaba
  // mover el stock de un servicio, creando un número que después nadie
  // descuenta. Ahora el chequeo vive en el helper compartido.
  it('rechaza mover el stock de un servicio', async () => {
    await expect(
      ajustarStock({ tenantId, articuloId: servicio, delta: d('1'), motivo: 'INGRESO', usuarioId }),
    ).rejects.toMatchObject({ codigo: 'SERVICIO_SIN_STOCK' })
  })
})

describe('ingresarStock', () => {
  it('suma, deja el movimiento con motivo INGRESO y guarda el costo', async () => {
    const antes = new Prisma.Decimal(await stockDe(remera))

    await ingresarStock({
      tenantId,
      articuloId: remera,
      cantidad: d('10'),
      usuarioId,
      costoUnitario: d('620.50'),
      nota: 'factura 0001-00012345',
    })

    expect(await stockDe(remera)).toBe(antes.plus(10).toString())

    const mov = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findFirst({
        where: { articuloId: remera, motivo: 'INGRESO' },
        orderBy: { creadoEn: 'desc' },
      }),
    )
    expect(mov?.delta.toString()).toBe('10')
    expect(mov?.costoUnitario?.toString()).toBe('620.5')
    expect(mov?.nota).toBe('factura 0001-00012345')
    expect(mov?.ventaId).toBeNull()
  })

  // Ciclo del costo en dólares (2026-10-18). Las dos direcciones: la moneda
  // que se manda es la que se guarda, y la ausencia es pesos — que es lo que
  // quería decir todo llamador anterior a la columna (decisión 2 del spec).
  it('guarda la moneda del costo que se le manda', async () => {
    await ingresarStock({
      tenantId, articuloId: remera, cantidad: d('2'), usuarioId,
      costoUnitario: d('450'), monedaCosto: 'USD',
    })

    const mov = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findFirst({
        where: { articuloId: remera, motivo: 'INGRESO' },
        orderBy: { creadoEn: 'desc' },
      }),
    )
    expect(mov?.costoUnitario?.toString()).toBe('450')
    expect(mov?.monedaCosto).toBe('USD')
  })

  it('sin moneda del costo, el costo se guarda en pesos', async () => {
    await ingresarStock({
      tenantId, articuloId: remera, cantidad: d('2'), usuarioId, costoUnitario: d('700'),
    })

    const mov = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findFirst({
        where: { articuloId: remera, motivo: 'INGRESO' },
        orderBy: { creadoEn: 'desc' },
      }),
    )
    expect(mov?.monedaCosto).toBe('ARS')
  })

  it('el costo es opcional: sin él, el movimiento queda con costo null', async () => {
    await ingresarStock({ tenantId, articuloId: remera, cantidad: d('1'), usuarioId })

    const mov = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findFirst({
        where: { articuloId: remera, motivo: 'INGRESO' },
        orderBy: { creadoEn: 'desc' },
      }),
    )
    expect(mov?.costoUnitario).toBeNull()
  })

  it('rechaza una cantidad que no suma nada', async () => {
    for (const mala of ['0', '-3']) {
      await expect(
        ingresarStock({ tenantId, articuloId: remera, cantidad: d(mala), usuarioId }),
        `aceptó ${mala}`,
      ).rejects.toMatchObject({ codigo: 'CANTIDAD_INVALIDA' })
    }
  })

  it('rechaza no decir ni cantidad ni IMEIs: sin ninguno de los dos no hay nada que ingresar', async () => {
    const antes = new Prisma.Decimal(await stockDe(remera))
    // El tipo permite omitir los dos campos —son opcionales de forma
    // independiente, no "uno de los dos obligatorio"—, así que este llamado es
    // exactamente el que TypeScript no frena y que llegaría de un body JSON
    // armado a mano, sin pasar por ninguna pantalla tipada.
    await expect(
      ingresarStock({ tenantId, articuloId: remera, usuarioId }),
    ).rejects.toMatchObject({ codigo: 'CANTIDAD_INVALIDA' })
    // Nada quedó a medias: el stock es el mismo que antes del llamado.
    expect(await stockDe(remera)).toBe(antes.toString())
  })

  it('rechaza un costo negativo y uno con más decimales de los que se guardan', async () => {
    await expect(
      ingresarStock({ tenantId, articuloId: remera, cantidad: d('1'), usuarioId, costoUnitario: d('-1') }),
    ).rejects.toMatchObject({ codigo: 'COSTO_INVALIDO' })
    await expect(
      ingresarStock({ tenantId, articuloId: remera, cantidad: d('1'), usuarioId, costoUnitario: d('1.005') }),
    ).rejects.toMatchObject({ codigo: 'ESCALA_EXCEDIDA' })
  })

  // Un servicio no tiene stock y el motor de ventas ni siquiera le genera
  // movimientos: darle stock crearía un número que después nadie descuenta.
  it('rechaza mover el stock de un servicio', async () => {
    await expect(
      ingresarStock({ tenantId, articuloId: servicio, cantidad: d('1'), usuarioId }),
    ).rejects.toMatchObject({ codigo: 'SERVICIO_SIN_STOCK' })
  })

  it('un artículo con serie ingresa por IMEIs y el stock sube por la longitud de la lista', async () => {
    const a = await crearArticuloConSerie('iPhone 13', ['I1'])
    await ingresarStock({ tenantId, articuloId: a.id, imeis: ['I2', 'I3'], usuarioId })
    expect((await leerArticulo(a.id)).stock.toString()).toBe('3')
    expect((await unidadesLibres(tenantId, a.id)).map((u) => u.imei)).toEqual(['I1', 'I2', 'I3'])
  })

  // El cambio de este ciclo: decir CUÁNTOS entran es obligatorio, decir
  // CUÁLES son, no. Reemplaza al test que antes rechazaba esta misma llamada.
  it('un artículo con serie acepta una cantidad suelta: nacen sin identificar', async () => {
    const a = await crearArticuloConSerie('iPhone 13', ['355000000000001'])
    await ingresarStock({ tenantId, articuloId: a.id, cantidad: d('10'), usuarioId })
    expect((await leerArticulo(a.id)).stock.toString()).toBe('11')
    const libres = await unidadesLibres(tenantId, a.id)
    expect(libres).toHaveLength(11)
    expect(libres.filter((u) => u.imei === null)).toHaveLength(10)
  })

  it('y sigue aceptando la lista, con las unidades identificadas', async () => {
    const a = await crearArticuloConSerie('iPhone 14', [])
    await ingresarStock({ tenantId, articuloId: a.id, imeis: ['A1', 'A2'], usuarioId })
    expect((await unidadesLibres(tenantId, a.id)).map((u) => u.imei).sort()).toEqual(['A1', 'A2'])
  })

  it('pero NO las dos juntas', async () => {
    const a = await crearArticuloConSerie('iPhone 15', [])
    const promesa = ingresarStock({
      tenantId, articuloId: a.id, cantidad: d('2'), imeis: ['B1'], usuarioId,
    })
    await expect(promesa).rejects.toThrow(
      expect.objectContaining({ codigo: 'SERIE_REQUIERE_IMEIS' }),
    )
    // Ni el stock ni ninguna unidad quedaron a medias.
    expect((await leerArticulo(a.id)).stock.toString()).toBe('0')
    expect(await unidadesLibres(tenantId, a.id)).toHaveLength(0)
  })

  // Sin este chequeo, `Array.from({ length: 2.5 })` trunca a 2 unidades
  // mientras el movimiento suma 2.5 al stock: la invariante (stock = unidades
  // libres) queda rota en silencio y para siempre. El `toHaveLength(0)` es el
  // punto del test, no el `rejects` — probar sólo que tira sin mirar el
  // estado dejaría pasar justo la divergencia que hace peligroso el bug.
  it('un artículo con serie rechaza una cantidad no entera: media unidad no existe', async () => {
    const a = await crearArticuloConSerie('iPhone 16', [])
    await expect(
      ingresarStock({ tenantId, articuloId: a.id, cantidad: d('2.5'), usuarioId }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'SERIE_STOCK_NO_ENTERO' }))
    expect((await leerArticulo(a.id)).stock.toString()).toBe('0')
    expect(await unidadesLibres(tenantId, a.id)).toHaveLength(0)
  })

  // Sigue cubierto por el test de abajo ("un artículo SIN serie rechaza que
  // le manden IMEIs"): esta rama no cambia con esta task, y duplicarlo con
  // `crearArticulo` no agrega nada que esa cobertura no tuviera ya.
  it('un artículo SIN serie rechaza que le manden IMEIs', async () => {
    const a = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, 'Funda', 'PRODUCTO', 1000.00, 0, now(), now())
       RETURNING id`,
      [tenantId, `SKU-${crypto.randomUUID()}`],
    )
    const articuloId = a.rows[0].id
    await expect(
      ingresarStock({ tenantId, articuloId, imeis: ['J1'], usuarioId }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'IMEIS_SIN_SERIE' }))
  })

  // El `codigo` NO es decoración en este caso: la versión anterior asertaba un
  // `.rejects.toThrow()` pelado y pasaba PORQUE el error no tenía ninguno —era
  // el `PrismaClientKnownRequestError` crudo del índice parcial, que
  // `traducir()` (app/(app)/inventario/acciones.ts) relanza por no ser un
  // `ErrorDeInventario`, o sea el error boundary de Next en la cara de quien
  // escanea. Hallazgo I1 de la review de rama.
  it('ingresar un IMEI que ya está libre sale como IMEI_REPETIDO y NO sube el stock', async () => {
    const a = await crearArticuloConSerie('iPhone 15', ['K1'])
    const promesa = ingresarStock({ tenantId, articuloId: a.id, imeis: ['K1'], usuarioId })
    await expect(promesa).rejects.toBeInstanceOf(ErrorDeInventario)
    await expect(promesa).rejects.toMatchObject({ codigo: 'IMEI_REPETIDO' })
    // Y el mensaje nombra el equipo: sin eso, quien escanea no sabe cuál de
    // los que cargó es el que ya estaba.
    await expect(promesa).rejects.toThrow(/K1/)
    expect((await leerArticulo(a.id)).stock.toString()).toBe('1')
  })

  it('el IMEI libre de OTRO artículo choca igual: el índice es por tenant, no por artículo', async () => {
    // El índice parcial es `(tenant_id, imei) WHERE libre`, así que cargar en
    // el iPhone un IMEI que está libre colgado del Samsung choca — y es el
    // caso que más confunde si el mensaje no lo nombra.
    await crearArticuloConSerie('Samsung A54', ['K9'])
    const otro = await crearArticuloConSerie('iPhone 15 Pro', ['K8'])
    await expect(
      ingresarStock({ tenantId, articuloId: otro.id, imeis: ['K9'], usuarioId }),
    ).rejects.toMatchObject({ codigo: 'IMEI_REPETIDO' })
    expect((await leerArticulo(otro.id)).stock.toString()).toBe('1')
  })

  // El único fallo que no se puede anticipar con una validación previa. Tiene
  // que salir como ErrorDeInventario y no como ErrorDeVenta: la pantalla filtra
  // por esa clase, y un error de otra le llega como 500.
  it('un desborde de la columna sale como error de inventario', async () => {
    const promesa = ingresarStock({
      tenantId, articuloId: remera, cantidad: d('999999999999'), usuarioId,
    })
    await expect(promesa).rejects.toMatchObject({ codigo: 'FUERA_DE_RANGO' })
    await expect(promesa).rejects.toBeInstanceOf(ErrorDeInventario)
  })

  // Un id que no es uuid no puede nombrar ninguna fila, así que la respuesta
  // honesta es la misma que para uno de otro tenant. Sin esta traducción,
  // Prisma tira P2007 crudo y la pantalla que filtra por ErrorDeInventario lo
  // relanza como 500 — desde algo que alguien escribió a mano. Pasa por acá y
  // no antes: con `usuarioId` válido, `exigirUsuario` no ataja el camino, así
  // que lo que se ejercita es exactamente el `findUnique` de
  // `exigirArticuloConStock`.
  it('un id malformado sale como artículo inexistente, no como error crudo', async () => {
    await expect(
      ingresarStock({ tenantId, articuloId: 'no-es-uuid', cantidad: d('1'), usuarioId }),
    ).rejects.toMatchObject({ codigo: 'ARTICULO_INEXISTENTE' })
  })
})

describe('cargarCosto', () => {
  /** Un producto nuevo, sin movimientos: cada test parte de un stock conocido. */
  async function productoNuevo(nombre: string): Promise<string> {
    const { rows } = await owner.query(
      `INSERT INTO articulos
         (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, $3, 'PRODUCTO', 1000.00, 0, now(), now())
       RETURNING id`,
      [tenantId, `SKU-${crypto.randomUUID()}`, nombre],
    )
    return rows[0].id
  }

  const movimientosDeCosto = (articuloId: string) =>
    enTransaccionDeTenant(tenantId, (tx) =>
      tx.movimientoStock.findMany({ where: { articuloId, motivo: 'COSTO' } }),
    )

  it('deja un movimiento COSTO con delta 0 y no toca el stock', async () => {
    const id = await productoNuevo('Cable con stock')
    await ingresarStock({ tenantId, articuloId: id, cantidad: d('5'), usuarioId })

    await cargarCosto({
      tenantId, articuloId: id, usuarioId, costoUnitario: d('7400'), monedaCosto: 'ARS',
    })

    const movs = await movimientosDeCosto(id)
    expect(movs).toHaveLength(1)
    expect(movs[0].delta.toString()).toBe('0')
    expect(movs[0].costoUnitario?.toString()).toBe('7400')
    expect(movs[0].monedaCosto).toBe('ARS')
    expect(movs[0].usuarioId).toBe(usuarioId)
    expect(await stockDe(id)).toBe('5')
  })

  it('funciona sobre un producto sin ningún movimiento', async () => {
    const id = await productoNuevo('Cable sin historia')
    await cargarCosto({
      tenantId, articuloId: id, usuarioId, costoUnitario: d('12.5'), monedaCosto: 'USD',
    })
    const movs = await movimientosDeCosto(id)
    expect(movs).toHaveLength(1)
    expect(movs[0].monedaCosto).toBe('USD')
    expect(await stockDe(id)).toBe('0')
  })

  it('acepta costo 0, rechaza el negativo y el que excede la escala', async () => {
    const id = await productoNuevo('Cable de prueba de costo')
    await cargarCosto({
      tenantId, articuloId: id, usuarioId, costoUnitario: d('0'), monedaCosto: 'ARS',
    })
    expect(await movimientosDeCosto(id)).toHaveLength(1)

    await expect(
      cargarCosto({ tenantId, articuloId: id, usuarioId, costoUnitario: d('-1'), monedaCosto: 'ARS' }),
    ).rejects.toMatchObject({ codigo: 'COSTO_INVALIDO' })
    await expect(
      cargarCosto({ tenantId, articuloId: id, usuarioId, costoUnitario: d('1.234'), monedaCosto: 'ARS' }),
    ).rejects.toMatchObject({ codigo: 'ESCALA_EXCEDIDA' })
    expect(await movimientosDeCosto(id)).toHaveLength(1)
  })

  it('rechaza un servicio', async () => {
    await expect(
      cargarCosto({
        tenantId, articuloId: servicio, usuarioId, costoUnitario: d('1'), monedaCosto: 'ARS',
      }),
    ).rejects.toMatchObject({ codigo: 'SERVICIO_SIN_STOCK' })
  })

  it('un artículo de otro tenant no existe', async () => {
    await expect(
      cargarCosto({
        tenantId: otroTenantId, articuloId: remera, usuarioId: usuarioAjeno,
        costoUnitario: d('1'), monedaCosto: 'ARS',
      }),
    ).rejects.toMatchObject({ codigo: 'ARTICULO_INEXISTENTE' })
  })

  // Corregir el costo de algo que ya no se vende tiene sentido: el histórico
  // y la valuación siguen leyéndolo.
  it('acepta un artículo dado de baja', async () => {
    const id = await productoNuevo('Cable discontinuado')
    await desactivarArticulo({ tenantId, articuloId: id })
    await cargarCosto({
      tenantId, articuloId: id, usuarioId, costoUnitario: d('100'), monedaCosto: 'ARS',
    })
    expect(await movimientosDeCosto(id)).toHaveLength(1)
  })
})

describe('corregirStock', () => {
  it('lleva el stock a lo que la persona contó, con el delta que falta', async () => {
    await owner.query(`UPDATE articulos SET stock = 12 WHERE id = $1`, [remera])

    await corregirStock({
      tenantId, articuloId: remera, stockContado: d('9'), usuarioId, nota: 'conteo del lunes',
    })

    expect(await stockDe(remera)).toBe('9')

    const mov = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findFirst({
        where: { articuloId: remera, motivo: 'AJUSTE' },
        orderBy: { creadoEn: 'desc' },
      }),
    )
    expect(mov?.delta.toString()).toBe('-3')
    expect(mov?.nota).toBe('conteo del lunes')
    // El costo es del ingreso, no de la corrección: acá no hay factura.
    expect(mov?.costoUnitario).toBeNull()
  })

  it('un conteo que confirma lo que había no escribe ningún movimiento', async () => {
    await owner.query(`UPDATE articulos SET stock = 7 WHERE id = $1`, [remera])
    const { rows: antes } = await owner.query(
      `SELECT count(*)::int AS n FROM movimientos_stock WHERE articulo_id = $1`, [remera],
    )

    await corregirStock({ tenantId, articuloId: remera, stockContado: d('7'), usuarioId })

    const { rows: despues } = await owner.query(
      `SELECT count(*)::int AS n FROM movimientos_stock WHERE articulo_id = $1`, [remera],
    )
    expect(despues[0].n, 'escribió un movimiento de delta cero').toBe(antes[0].n)
    expect(await stockDe(remera)).toBe('7')
  })

  it('un conteo puede subir el stock, no sólo bajarlo', async () => {
    await owner.query(`UPDATE articulos SET stock = 2 WHERE id = $1`, [remera])
    await corregirStock({ tenantId, articuloId: remera, stockContado: d('5'), usuarioId })
    expect(await stockDe(remera)).toBe('5')
  })

  it('rechaza un conteo negativo: no se pueden contar menos de cero unidades', async () => {
    await expect(
      corregirStock({ tenantId, articuloId: remera, stockContado: d('-1'), usuarioId }),
    ).rejects.toMatchObject({ codigo: 'CANTIDAD_INVALIDA' })
  })

  it('rechaza corregir el stock de un servicio', async () => {
    await expect(
      corregirStock({ tenantId, articuloId: servicio, stockContado: d('3'), usuarioId }),
    ).rejects.toMatchObject({ codigo: 'SERVICIO_SIN_STOCK' })
  })

  it('corregirStock se rechaza sobre un artículo con serie', async () => {
    const a = await crearArticuloConSerie('iPhone 12', ['L1', 'L2'])
    await expect(
      corregirStock({ tenantId, articuloId: a.id, stockContado: d('1'), usuarioId }),
    ).rejects.toThrow(expect.objectContaining({ codigo: 'SERIE_SIN_CONTEO' }))
    // Y no dejó nada a medias: el stock sigue siendo el que era.
    expect((await leerArticulo(a.id)).stock.toString()).toBe('2')
  })
})

// La invariante de todo el motor, ejercitada por las TRES vías de movimiento.
// Si sólo probara una, no distinguiría un bug que afecte a las otras.
describe('la invariante del stock', () => {
  it('el stock del artículo es la suma de sus movimientos', async () => {
    const propio = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'INV-1', 'Reconciliable', 'PRODUCTO', 100.00, 0, now(), now())
       RETURNING id`,
      [tenantId],
    )
    const articuloId = propio.rows[0].id

    await ingresarStock({ tenantId, articuloId, cantidad: d('40'), usuarioId, costoUnitario: d('50') })
    await corregirStock({ tenantId, articuloId, stockContado: d('37.5'), usuarioId })
    await ajustarStock({ tenantId, articuloId, delta: d('2.25'), motivo: 'INGRESO', usuarioId })

    const { rows } = await owner.query(
      `SELECT coalesce(sum(delta), 0) AS suma FROM movimientos_stock WHERE articulo_id = $1`,
      [articuloId],
    )
    expect(await stockDe(articuloId)).toBe(new Prisma.Decimal(rows[0].suma).toString())
  })
})

describe('crearArticulo', () => {
  it('autogenera el SKU correlativo cuando no se escribe uno', async () => {
    const uno = await crearArticulo({
      tenantId, usuarioId, nombre: 'Vidrio templado', tipo: 'PRODUCTO', precio: d('3500'),
    })
    const dos = await crearArticulo({
      tenantId, usuarioId, nombre: 'Funda silicona', tipo: 'PRODUCTO', precio: d('2800'),
    })

    expect(uno.sku).toMatch(/^A-\d{4}$/)
    // Correlativo de verdad: el segundo es el siguiente, no otro al azar.
    const n = (sku: string) => Number(sku.slice(2))
    expect(n(dos.sku)).toBe(n(uno.sku) + 1)
  })

  it('respeta el SKU que se escribe a mano', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Cargador 20W', tipo: 'PRODUCTO', precio: d('9000'),
      sku: '7798123456789',
    })
    expect(a.sku).toBe('7798123456789')
  })

  it('rechaza un SKU ya usado en vez de inventar otro', async () => {
    await crearArticulo({
      tenantId, usuarioId, nombre: 'Auricular', tipo: 'PRODUCTO', precio: d('12000'), sku: 'AUR-1',
    })
    await expect(
      crearArticulo({
        tenantId, usuarioId, nombre: 'Otro auricular', tipo: 'PRODUCTO', precio: d('13000'), sku: 'AUR-1',
      }),
    ).rejects.toMatchObject({ codigo: 'SKU_REPETIDO' })
  })

  // El borde real: alguien tipeó a mano un código con la forma del
  // autogenerado. La unicidad de la base lo atrapa y el alta sigue de largo
  // con el siguiente número, en vez de fallarle a quien no hizo nada malo.
  it('salta el correlativo si alguien ya tipeó ese código a mano', async () => {
    const proximo = await owner.query(
      `SELECT proximo_sku_articulo AS n FROM tenants WHERE id = $1`, [tenantId],
    )
    const ocupado = `A-${String(proximo.rows[0].n).padStart(4, '0')}`
    await crearArticulo({
      tenantId, usuarioId, nombre: 'Ocupa el correlativo', tipo: 'PRODUCTO', precio: d('100'),
      sku: ocupado,
    })

    const siguiente = await crearArticulo({
      tenantId, usuarioId, nombre: 'El que sigue', tipo: 'PRODUCTO', precio: d('100'),
    })
    expect(siguiente.sku).not.toBe(ocupado)
    expect(siguiente.sku).toMatch(/^A-\d{4}$/)
  })

  // Hallazgo I2 de la review de rama: el alta escribe unidades en la MISMA
  // transacción que el artículo desde que existe `llevaSerie`, así que el
  // P2002 del índice parcial del IMEI llegaba al catch que sólo sabía de SKU
  // —`esSkuRepetido` devuelve `true` cuando `fields` está ausente, y bajo
  // `arandano_app` está siempre ausente—. Los dos mensajes que salían eran
  // falsos y ninguno nombraba el problema real.
  it('un IMEI ya cargado en el alta sale como IMEI_REPETIDO, no como choque de SKU', async () => {
    await crearArticuloConSerie('iPhone 13 usado', ['SERIE-ALTA-1'])
    const promesa = crearArticulo({
      tenantId, usuarioId, nombre: 'iPhone 13 otro', tipo: 'PRODUCTO', precio: d('500000'),
      llevaSerie: true, imeis: ['SERIE-ALTA-1'],
    })
    await expect(promesa).rejects.toMatchObject({ codigo: 'IMEI_REPETIDO' })
    await expect(promesa).rejects.toThrow(/SERIE-ALTA-1/)
  })

  it('y con SKU tipeado tampoco lo culpa al código', async () => {
    await crearArticuloConSerie('Samsung S23', ['SERIE-ALTA-2'])
    await expect(
      crearArticulo({
        tenantId, usuarioId, nombre: 'Samsung S23 otro', tipo: 'PRODUCTO', precio: d('400000'),
        sku: 'S23-LIBRE', llevaSerie: true, imeis: ['SERIE-ALTA-2'],
      }),
    ).rejects.toMatchObject({ codigo: 'IMEI_REPETIDO' })
    // Y el SKU tipeado quedó libre: el alta falló por el IMEI, no por él.
    const usado = await owner.query(`SELECT 1 FROM articulos WHERE sku = $1`, ['S23-LIBRE'])
    expect(usado.rowCount).toBe(0)
  })

  // La otra mitad del mismo hallazgo, y la más cara: con SKU autogenerado el
  // choque mal atribuido hacía reintentar los cinco intentos, cada uno con su
  // `proximoSku` YA COMITEADO —hueco permanente en el correlativo—, para
  // terminar diciendo "no se pudo generar un código libre". Un solo número
  // consumido es la prueba de que no se reintentó.
  it('y no quema el correlativo del SKU reintentando cinco veces', async () => {
    await crearArticuloConSerie('Motorola G84', ['SERIE-ALTA-3'])
    const antes = await owner.query(
      `SELECT proximo_sku_articulo AS n FROM tenants WHERE id = $1`, [tenantId],
    )
    await expect(
      crearArticulo({
        tenantId, usuarioId, nombre: 'Motorola G84 otro', tipo: 'PRODUCTO', precio: d('300000'),
        llevaSerie: true, imeis: ['SERIE-ALTA-3'],
      }),
    ).rejects.toMatchObject({ codigo: 'IMEI_REPETIDO' })
    const despues = await owner.query(
      `SELECT proximo_sku_articulo AS n FROM tenants WHERE id = $1`, [tenantId],
    )
    expect(Number(despues.rows[0].n) - Number(antes.rows[0].n)).toBe(1)
  })

  it('el alta con serie carga sus unidades y el stock nace de la lista', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'iPhone 14 nuevo', tipo: 'PRODUCTO', precio: d('700000'),
      llevaSerie: true, imeis: ['SERIE-ALTA-4', 'SERIE-ALTA-5'],
    })
    expect(await stockDe(a.id)).toBe('2')
    expect((await unidadesLibres(tenantId, a.id)).map((u) => u.imei)).toEqual([
      'SERIE-ALTA-4', 'SERIE-ALTA-5',
    ])
  })

  it('el stock inicial nace como movimiento, no como número suelto', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Pantalla A52', tipo: 'PRODUCTO', precio: d('85000'),
      stockInicial: d('4'), costoUnitario: d('52000'),
    })

    expect(await stockDe(a.id)).toBe('4')

    const movs = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findMany({ where: { articuloId: a.id } }),
    )
    expect(movs).toHaveLength(1)
    expect(movs[0].motivo).toBe('INGRESO')
    expect(movs[0].delta.toString()).toBe('4')
    expect(movs[0].costoUnitario?.toString()).toBe('52000')
  })

  it('el alta con costo en dólares deja el movimiento inicial en dólares', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'iPhone 15 128GB', tipo: 'PRODUCTO', precio: d('950'),
      moneda: 'USD', stockInicial: d('2'), costoUnitario: d('780'), monedaCosto: 'USD',
    })

    const movs = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findMany({ where: { articuloId: a.id } }),
    )
    expect(movs).toHaveLength(1)
    expect(movs[0].costoUnitario?.toString()).toBe('780')
    expect(movs[0].monedaCosto).toBe('USD')
  })

  // La moneda del costo NO se deriva de la del precio: un artículo en dólares
  // que se compró en pesos (un accesorio importado que se paga al mayorista en
  // pesos) es un caso real, y el formulario sólo PROPONE la moneda del precio.
  it('el alta de un artículo en dólares sin moneda del costo guarda el costo en pesos', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Funda MagSafe', tipo: 'PRODUCTO', precio: d('40'),
      moneda: 'USD', stockInicial: d('3'), costoUnitario: d('18000'),
    })

    const movs = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findMany({ where: { articuloId: a.id } }),
    )
    expect(movs[0].monedaCosto).toBe('ARS')
  })

  it('guarda la categoría cuando se manda', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Vidrio templado 9H', tipo: 'PRODUCTO', precio: d('12000'),
      categoria: 'Accesorios · Protección',
    })
    const { rows } = await owner.query(`SELECT categoria FROM articulos WHERE id = $1`, [a.id])
    expect(rows[0].categoria).toBe('Accesorios · Protección')
  })

  // Nullable a propósito (CLAUDE.md): un artículo sin categoría no puede
  // romper nada, ni en el alta ni después, en el listado o la ficha.
  it('sin categoría, la columna queda en null y no en cadena vacía', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Sin categoría', tipo: 'PRODUCTO', precio: d('1000'),
    })
    const { rows } = await owner.query(`SELECT categoria FROM articulos WHERE id = $1`, [a.id])
    expect(rows[0].categoria).toBeNull()
  })

  // Espacios sueltos tipeados por error no deberían quedar como si fueran un
  // valor real: mismo criterio que exigirNombre.
  it('una categoría de sólo espacios se guarda como null', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Categoría en blanco', tipo: 'PRODUCTO', precio: d('1000'),
      categoria: '   ',
    })
    const { rows } = await owner.query(`SELECT categoria FROM articulos WHERE id = $1`, [a.id])
    expect(rows[0].categoria).toBeNull()
  })

  it('sin stock inicial no escribe ningún movimiento', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Sin stock todavía', tipo: 'PRODUCTO', precio: d('1000'),
    })
    const movs = await enTransaccionDeTenant(tenantId, async (tx) =>
      tx.movimientoStock.findMany({ where: { articuloId: a.id } }),
    )
    expect(movs).toHaveLength(0)
    expect(await stockDe(a.id)).toBe('0')
  })

  it('rechaza stock inicial en un servicio', async () => {
    await expect(
      crearArticulo({
        tenantId, usuarioId, nombre: 'Reparación', tipo: 'SERVICIO', precio: d('15000'),
        stockInicial: d('3'),
      }),
    ).rejects.toMatchObject({ codigo: 'SERVICIO_SIN_STOCK' })
  })

  it('crea un servicio sin stock, que es lo normal', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Cambio de módulo', tipo: 'SERVICIO', precio: d('18000'),
    })
    expect(await stockDe(a.id)).toBe('0')
  })

  it('rechaza un nombre vacío y un precio inválido', async () => {
    await expect(
      crearArticulo({ tenantId, usuarioId, nombre: '   ', tipo: 'PRODUCTO', precio: d('100') }),
    ).rejects.toMatchObject({ codigo: 'NOMBRE_VACIO' })
    await expect(
      crearArticulo({ tenantId, usuarioId, nombre: 'X', tipo: 'PRODUCTO', precio: d('-1') }),
    ).rejects.toMatchObject({ codigo: 'PRECIO_INVALIDO' })
    await expect(
      crearArticulo({ tenantId, usuarioId, nombre: 'X', tipo: 'PRODUCTO', precio: d('1.005') }),
    ).rejects.toMatchObject({ codigo: 'ESCALA_EXCEDIDA' })
  })

  it('no deja crear con el usuario de otro tenant', async () => {
    await expect(
      crearArticulo({
        tenantId, usuarioId: usuarioAjeno, nombre: 'Ajeno', tipo: 'PRODUCTO', precio: d('100'),
      }),
    ).rejects.toMatchObject({ codigo: 'USUARIO_INEXISTENTE' })
  })

  it('el mismo SKU puede existir en dos negocios distintos', async () => {
    await crearArticulo({
      tenantId, usuarioId, nombre: 'Compartido', tipo: 'PRODUCTO', precio: d('100'), sku: 'DUP-1',
    })
    const ajeno = await owner.query(
      `INSERT INTO users (id, tenant_id, nombre, email, rol, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'Dueño otro', 'd@otro.test', 'DUENO', now(), now())
       RETURNING id`,
      [otroTenantId],
    )
    await expect(
      crearArticulo({
        tenantId: otroTenantId, usuarioId: ajeno.rows[0].id, nombre: 'Compartido',
        tipo: 'PRODUCTO', precio: d('100'), sku: 'DUP-1',
      }),
    ).resolves.toMatchObject({ sku: 'DUP-1' })
  })

  // El mismo desborde que ya cubre `ingresarStock` en test/inventario.test.ts,
  // pero disparado por el `increment` del stock inicial en el alta: el precio
  // y el stock inicial validan escala pero no magnitud, así que un valor
  // desmedido pasa la validación y sólo Postgres lo frena con P2020. Tiene que
  // traducirse a `ErrorDeInventario`, no llegar como 500: la pantalla de
  // inventario filtra por esa clase para decidir qué mostrar.
  it('un desborde del stock inicial sale como error de inventario, no como 500', async () => {
    const promesa = crearArticulo({
      tenantId, usuarioId, nombre: 'Desborde', tipo: 'PRODUCTO', precio: d('100'),
      stockInicial: d('999999999999'),
    })
    await expect(promesa).rejects.toMatchObject({ codigo: 'FUERA_DE_RANGO' })
    await expect(promesa).rejects.toBeInstanceOf(ErrorDeInventario)
  })

  it('un artículo se puede crear en dólares', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'iPhone', tipo: 'PRODUCTO', precio: d('300'), moneda: 'USD',
    })
    expect((await leerArticulo(a.id)).moneda).toBe('USD')
  })

  it('sin moneda se crea en pesos', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Funda', tipo: 'PRODUCTO', precio: d('15000'),
    })
    expect((await leerArticulo(a.id)).moneda).toBe('ARS')
  })
})

describe('el alta y el costo sin stock', () => {
  const movimientosDe = (articuloId: string) =>
    enTransaccionDeTenant(tenantId, (tx) => tx.movimientoStock.findMany({ where: { articuloId } }))
  const ultimoCostoDe = (articuloId: string) =>
    enTransaccionDeTenant(tenantId, (tx) => ultimosCostos(tx, [articuloId]))

  it('un producto con costo y sin stock guarda el costo como movimiento COSTO', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Cable USB-C', tipo: 'PRODUCTO', precio: d('9000'),
      costoUnitario: d('5100'),
    })
    const movs = await movimientosDe(a.id)
    expect(movs).toHaveLength(1)
    expect(movs[0].motivo).toBe('COSTO')
    expect(movs[0].delta.toString()).toBe('0')
    expect(movs[0].costoUnitario?.toString()).toBe('5100')
    expect(movs[0].monedaCosto).toBe('ARS')
    expect(await stockDe(a.id)).toBe('0')
    expect((await ultimoCostoDe(a.id)).get(a.id)?.costoUnitario.toString()).toBe('5100')
  })

  it('un costo de cero sin stock también es un costo', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Obsequio', tipo: 'PRODUCTO', precio: d('1000'),
      costoUnitario: d('0'),
    })
    const movs = await movimientosDe(a.id)
    expect(movs).toHaveLength(1)
    expect(movs[0].motivo).toBe('COSTO')
    expect(movs[0].costoUnitario?.toString()).toBe('0')
    expect((await ultimoCostoDe(a.id)).get(a.id)?.costoUnitario.toString()).toBe('0')
  })

  it('respeta la moneda del costo', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Notebook', tipo: 'PRODUCTO', precio: d('900'),
      moneda: 'USD', costoUnitario: d('700'), monedaCosto: 'USD',
    })
    const movs = await movimientosDe(a.id)
    expect(movs[0].monedaCosto).toBe('USD')
  })

  it('con llevaSerie y cero unidades también guarda el costo', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'iPhone 17', tipo: 'PRODUCTO', precio: d('1200'),
      llevaSerie: true, costoUnitario: d('900'),
    })
    const movs = await movimientosDe(a.id)
    expect(movs).toHaveLength(1)
    expect(movs[0].motivo).toBe('COSTO')
    expect(movs[0].delta.toString()).toBe('0')
    expect((await ultimoCostoDe(a.id)).get(a.id)?.costoUnitario.toString()).toBe('900')
  })

  it('con stock inicial y costo hay un solo movimiento, el INGRESO', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Funda', tipo: 'PRODUCTO', precio: d('4000'),
      stockInicial: d('3'), costoUnitario: d('1500'),
    })
    const movs = await movimientosDe(a.id)
    expect(movs).toHaveLength(1)
    expect(movs[0].motivo).toBe('INGRESO')
  })

  it('un servicio con costo no deja ningún movimiento', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Cambio de módulo', tipo: 'SERVICIO', precio: d('20000'),
      costoUnitario: d('5000'),
    })
    expect(await movimientosDe(a.id)).toHaveLength(0)
  })
})

describe('descripción del artículo', () => {
  it('el alta la guarda recortada, y sin ella queda vacía', async () => {
    const con = await crearArticulo({
      tenantId, usuarioId, nombre: 'Chocolate Pro x6', tipo: 'PRODUCTO', precio: d('18000'),
      descripcion: '  Caja de 6 waffles proteicos de chocolate  ',
    })
    const sin = await crearArticulo({
      tenantId, usuarioId, nombre: 'Vainilla Pro x6', tipo: 'PRODUCTO', precio: d('18000'),
    })
    expect((await leerArticulo(con.id)).descripcion).toBe('Caja de 6 waffles proteicos de chocolate')
    expect((await leerArticulo(sin.id)).descripcion).toBe('')
  })

  it('la edición la cambia y la puede vaciar', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Clasico Salado x6', tipo: 'PRODUCTO', precio: d('8400'),
      descripcion: 'Waffles salados',
    })
    await editarArticulo({
      tenantId, articuloId: a.id, nombre: 'Clasico Salado x6', sku: a.sku, precio: d('8400'),
      descripcion: 'Caja de 6 waffles salados, sin azúcar', categoriaId: null, moneda: 'ARS',
    })
    expect((await leerArticulo(a.id)).descripcion).toBe('Caja de 6 waffles salados, sin azúcar')
    await editarArticulo({
      tenantId, articuloId: a.id, nombre: 'Clasico Salado x6', sku: a.sku, precio: d('8400'),
      descripcion: '   ', categoriaId: null, moneda: 'ARS',
    })
    expect((await leerArticulo(a.id)).descripcion).toBe('')
  })

  it('acepta exactamente 500 caracteres y rechaza 501, en el alta y en la edición', async () => {
    const justa = 'a'.repeat(DESCRIPCION_MAXIMA)
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Con tope', tipo: 'PRODUCTO', precio: d('1'), descripcion: justa,
    })
    expect((await leerArticulo(a.id)).descripcion).toHaveLength(500)
    await expect(
      crearArticulo({
        tenantId, usuarioId, nombre: 'Pasado', tipo: 'PRODUCTO', precio: d('1'), descripcion: justa + 'a',
      }),
    ).rejects.toMatchObject({ codigo: 'DESCRIPCION_LARGA' })
    await expect(
      editarArticulo({
        tenantId, articuloId: a.id, nombre: 'Con tope', sku: a.sku, precio: d('1'),
        descripcion: justa + 'a', categoriaId: null, moneda: 'ARS',
      }),
    ).rejects.toMatchObject({ codigo: 'DESCRIPCION_LARGA' })
  })

  it('un salto de línea cuenta como uno, como en el control: el \\r\\n del POST se normaliza', async () => {
    const conSaltos = 'c'.repeat(DESCRIPCION_MAXIMA - 2) + '\r\n' + 'd'
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Con saltos', tipo: 'PRODUCTO', precio: d('1'), descripcion: conSaltos,
    })
    const guardada = (await leerArticulo(a.id)).descripcion
    expect(guardada).toHaveLength(DESCRIPCION_MAXIMA)
    expect(guardada).not.toContain('\r')
  })

  it('el tope cuenta después del recorte: espacios de más no la hacen larga', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Con espacios', tipo: 'PRODUCTO', precio: d('1'),
      descripcion: '   ' + 'b'.repeat(DESCRIPCION_MAXIMA) + '   ',
    })
    expect((await leerArticulo(a.id)).descripcion).toHaveLength(500)
  })
})

describe('editarArticulo, desactivarArticulo y reactivarArticulo', () => {
  it('cambia nombre, SKU y precio', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Nombre viejo', tipo: 'PRODUCTO', precio: d('100'),
    })
    await editarArticulo({
      tenantId, articuloId: a.id, nombre: 'Nombre nuevo', sku: 'NUE-1', precio: d('250.75'),
      descripcion: '',
      categoriaId: null,
      moneda: 'ARS',
    })

    const { rows } = await owner.query(
      `SELECT nombre, sku, precio, tipo FROM articulos WHERE id = $1`, [a.id],
    )
    expect(rows[0].nombre).toBe('Nombre nuevo')
    expect(rows[0].sku).toBe('NUE-1')
    expect(new Prisma.Decimal(rows[0].precio).toString()).toBe('250.75')
    // El tipo NO se edita: cambiarlo dejaría stock huérfano que el motor de
    // ventas ya no descuenta ni explica. No hay parámetro para hacerlo.
    expect(rows[0].tipo).toBe('PRODUCTO')
  })

  it('editar cambia la moneda sin tocar el precio', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'iPhone', tipo: 'PRODUCTO', precio: d('300'),
    })
    await editarArticulo({
      tenantId, articuloId: a.id, nombre: 'iPhone', sku: a.sku, precio: d('300'),
      descripcion: '',
      categoriaId: null, moneda: 'USD',
    })
    const leido = await leerArticulo(a.id)
    expect(leido.moneda).toBe('USD')
    expect(leido.precio.toString()).toBe('300')
  })

  it('edita la categoría eligiendo una rama, incluido vaciarla de vuelta a null', async () => {
    // Las dos ramas se crean por el camino de TEXTO, que sigue siendo el del
    // seed: acá sólo hacen falta para tener ids que elegir.
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Con categoría', tipo: 'PRODUCTO', precio: d('100'),
      categoria: 'Repuestos',
    })
    const destino = await crearArticulo({
      tenantId, usuarioId, nombre: 'Marca el destino', tipo: 'PRODUCTO', precio: d('100'),
      categoria: 'Audio',
    })

    await editarArticulo({
      tenantId, articuloId: a.id, nombre: 'Con categoría', sku: a.sku, precio: d('100'),
      descripcion: '',
      categoriaId: await categoriaIdDe(destino.id),
      moneda: 'ARS',
    })
    const { rows } = await owner.query(`SELECT categoria FROM articulos WHERE id = $1`, [a.id])
    expect(rows[0].categoria).toBe('Audio')

    await editarArticulo({
      tenantId, articuloId: a.id, nombre: 'Con categoría', sku: a.sku, precio: d('100'),
      descripcion: '',
      categoriaId: null,
      moneda: 'ARS',
    })
    const vacia = await owner.query(`SELECT categoria FROM articulos WHERE id = $1`, [a.id])
    expect(vacia.rows[0].categoria).toBeNull()
  })

  it('rechaza mover el SKU a uno ya usado', async () => {
    await crearArticulo({
      tenantId, usuarioId, nombre: 'Ocupa', tipo: 'PRODUCTO', precio: d('100'), sku: 'OCU-1',
    })
    const otro = await crearArticulo({
      tenantId, usuarioId, nombre: 'Quiere ocupar', tipo: 'PRODUCTO', precio: d('100'),
    })
    await expect(
      editarArticulo({
        tenantId, articuloId: otro.id, nombre: 'Quiere ocupar', sku: 'OCU-1', precio: d('100'),
        descripcion: '',
        categoriaId: null,
        moneda: 'ARS',
      }),
    ).rejects.toMatchObject({ codigo: 'SKU_REPETIDO' })
  })

  it('rechaza un SKU vacío: la columna es obligatoria', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Con sku', tipo: 'PRODUCTO', precio: d('100'),
    })
    await expect(
      editarArticulo({
        tenantId, articuloId: a.id, nombre: 'Con sku', sku: '  ', precio: d('100'),
        descripcion: '',
        categoriaId: null,
        moneda: 'ARS',
      }),
    ).rejects.toMatchObject({ codigo: 'SKU_VACIO' })
  })

  it('desactiva y reactiva sin tocar el historial', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Discontinuado', tipo: 'PRODUCTO', precio: d('100'),
      stockInicial: d('2'),
    })

    await desactivarArticulo({ tenantId, articuloId: a.id })
    const baja = await owner.query(`SELECT desactivado_en FROM articulos WHERE id = $1`, [a.id])
    expect(baja.rows[0].desactivado_en).not.toBeNull()

    const movs = await owner.query(
      `SELECT count(*)::int AS n FROM movimientos_stock WHERE articulo_id = $1`, [a.id],
    )
    expect(movs.rows[0].n, 'la baja se llevó puesto el historial').toBe(1)

    await reactivarArticulo({ tenantId, articuloId: a.id })
    const alta = await owner.query(`SELECT desactivado_en FROM articulos WHERE id = $1`, [a.id])
    expect(alta.rows[0].desactivado_en).toBeNull()
  })

  it('rechaza editar un artículo que no existe en este tenant', async () => {
    await expect(
      editarArticulo({
        tenantId,
        articuloId: '00000000-0000-7000-8000-000000000000',
        nombre: 'X', sku: 'X-1', precio: d('1'),
        descripcion: '',
        categoriaId: null,
        moneda: 'ARS',
      }),
    ).rejects.toMatchObject({ codigo: 'ARTICULO_INEXISTENTE' })
  })

  // Mismo caso que en `ingresarStock`, pero por el otro camino: acá la
  // consulta es `updateMany`, no `findUnique`, y Postgres la rechaza con el
  // mismo P2007 antes de que el `count === 0` de más arriba tenga chance de
  // correr. `desactivarArticulo` y `reactivarArticulo` comparten el mismo
  // `marcarBaja`, así que un solo caso alcanza para las tres funciones.
  it('un id malformado sale como artículo inexistente en editarArticulo y en desactivarArticulo', async () => {
    await expect(
      editarArticulo({
        tenantId, articuloId: 'no-es-uuid', nombre: 'X', sku: 'X-1', precio: d('1'),
        descripcion: '',
        categoriaId: null,
        moneda: 'ARS',
      }),
    ).rejects.toMatchObject({ codigo: 'ARTICULO_INEXISTENTE' })
    await expect(
      desactivarArticulo({ tenantId, articuloId: 'no-es-uuid' }),
    ).rejects.toMatchObject({ codigo: 'ARTICULO_INEXISTENTE' })
  })
})


/**
 * El árbol de categorías se arma desde el texto que el formulario ya manda —
 * ninguna pantalla cambió en este ciclo. Es lo que evita que el ciclo de la UI
 * tenga que correr un segundo backfill para juntar lo cargado en el medio.
 */
describe('el árbol de categorías', () => {
  it('el alta arma la rama desde el texto', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Funda Galaxy A52', tipo: 'PRODUCTO', precio: d('9000'),
      categoria: 'Fundas · Samsung',
    })
    expect(await categoriaDe(a.id)).toEqual({ nombre: 'Samsung', padre: 'Fundas' })
  })

  // El texto NO deja de escribirse, y eso es lo que sostiene el rollback: el
  // código de la imagen anterior lee esta columna y encuentra el dato. Si este
  // caso se cae, el contract se adelantó a su deploy.
  it('y sigue escribiendo el texto igual que antes', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Funda Moto G54', tipo: 'PRODUCTO', precio: d('8000'),
      categoria: 'Fundas · Motorola',
    })
    const { rows } = await owner.query(`SELECT categoria FROM articulos WHERE id = $1`, [a.id])
    expect(rows[0].categoria).toBe('Fundas · Motorola')
  })

  // "Cables" y "Cargadores" los nombró el cliente sueltos, sin marca: un
  // artículo colgado de una raíz es un caso normal, no un dato a medio cargar.
  it('una categoría sin marca cuelga de la raíz, y eso es válido', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Cable USB-C 1m', tipo: 'PRODUCTO', precio: d('4000'),
      categoria: 'Cables',
    })
    expect(await categoriaDe(a.id)).toEqual({ nombre: 'Cables', padre: null })
  })

  it('sin categoría no crea ninguna fila y categoria_id queda null', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Sin clasificar', tipo: 'PRODUCTO', precio: d('1000'),
    })
    expect(await categoriaDe(a.id)).toBeNull()
    const { rows } = await owner.query(
      `SELECT categoria_id FROM articulos WHERE id = $1`, [a.id],
    )
    expect(rows[0].categoria_id).toBeNull()
  })

  it('una categoría de sólo espacios tampoco arma nada', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'En blanco del árbol', tipo: 'PRODUCTO', precio: d('1000'),
      categoria: '   ',
    })
    expect(await categoriaDe(a.id)).toBeNull()
  })

  // Dos altas de la misma categoría tienen que REUSAR la fila. Si no, el árbol
  // crece una rama por artículo y la pantalla del ciclo siguiente es ilegible.
  it('dos artículos de la misma categoría comparten la fila', async () => {
    const uno = await crearArticulo({
      tenantId, usuarioId, nombre: 'Vidrio A52', tipo: 'PRODUCTO', precio: d('5000'),
      categoria: 'Vidrios templados · Samsung',
    })
    const dos = await crearArticulo({
      tenantId, usuarioId, nombre: 'Vidrio A54', tipo: 'PRODUCTO', precio: d('5500'),
      categoria: 'Vidrios templados · Samsung',
    })
    const { rows } = await owner.query(
      `SELECT id, categoria_id FROM articulos WHERE id = ANY($1::uuid[])`,
      [[uno.id, dos.id]],
    )
    expect(rows[0].categoria_id).toBe(rows[1].categoria_id)

    const { rows: cuenta } = await owner.query(
      `SELECT count(*)::int AS n FROM categorias
        WHERE tenant_id = $1 AND nombre = 'Vidrios templados' AND padre_id IS NULL`,
      [tenantId],
    )
    expect(cuenta[0].n).toBe(1)
  })

  // La misma marca bajo dos rubros distintos son DOS filas, no una: "Samsung"
  // de Fundas y "Samsung" de Vidrios templados no son la misma categoría, y
  // fundirlas haría que filtrar por una trajera los artículos de la otra.
  it('la misma marca bajo dos rubros son dos hijas distintas', async () => {
    const { rows } = await owner.query(
      `SELECT p.nombre AS padre FROM categorias c
         JOIN categorias p ON p.id = c.padre_id
        WHERE c.tenant_id = $1 AND c.nombre = 'Samsung' ORDER BY p.nombre`,
      [tenantId],
    )
    expect(rows.map((r) => r.padre)).toEqual(['Fundas', 'Vidrios templados'])
  })

  it('el tercer nivel se pliega dentro de la hija, sin perder texto', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Funda con tres niveles', tipo: 'PRODUCTO', precio: d('7000'),
      categoria: 'Accesorios · Fundas · Samsung',
    })
    expect(await categoriaDe(a.id)).toEqual({ nombre: 'Fundas · Samsung', padre: 'Accesorios' })
  })

  it('la edición mueve el artículo a la rama elegida y escribe el texto canónico', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Cargador 33W', tipo: 'PRODUCTO', precio: d('12000'),
      categoria: 'Cables',
    })
    const destino = await crearArticulo({
      tenantId, usuarioId, nombre: 'Marca el destino', tipo: 'PRODUCTO', precio: d('12000'),
      categoria: 'Cargadores · Xiaomi',
    })

    await editarArticulo({
      tenantId, articuloId: a.id, nombre: 'Cargador 33W', sku: a.sku, precio: d('12000'),
      descripcion: '',
      categoriaId: await categoriaIdDe(destino.id),
      moneda: 'ARS',
    })

    expect(await categoriaDe(a.id)).toEqual({ nombre: 'Xiaomi', padre: 'Cargadores' })
    // Y el TEXTO, que sigue vivo hasta el contract, con la forma canónica de la
    // rama y no con lo que alguien haya tipeado.
    const { rows } = await owner.query(`SELECT categoria FROM articulos WHERE id = $1`, [a.id])
    expect(rows[0].categoria).toBe('Cargadores · Xiaomi')
  })

  // Vaciar despeja las dos columnas a la vez. Dejar `categoria_id` apuntando a
  // la rama vieja con el texto ya en null sería el peor de los dos mundos: la
  // pantalla diría "sin categoría" y el árbol lo seguiría contando adentro de
  // "Cables".
  it('y vaciar la categoría al editar despeja las dos columnas', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Se despeja', tipo: 'PRODUCTO', precio: d('1000'),
      categoria: 'Cables',
    })
    await editarArticulo({
      tenantId, articuloId: a.id, nombre: 'Se despeja', sku: a.sku, precio: d('1000'),
      descripcion: '',
      categoriaId: null,
      moneda: 'ARS',
    })
    expect(await categoriaDe(a.id)).toBeNull()
    const { rows } = await owner.query(
      `SELECT categoria, categoria_id FROM articulos WHERE id = $1`, [a.id],
    )
    expect(rows[0].categoria).toBeNull()
    expect(rows[0].categoria_id).toBeNull()
  })

  // Una rama de OTRO tenant no resuelve a ninguna fila —RLS la vuelve
  // invisible, `ramaElegida` no filtra por tenant en el SQL: no hace falta,
  // porque el `tx` ya corre con el GUC del tenant seteado— así que tiene que
  // salir como error de dominio y no como una FK reventando con un código que
  // nadie atrapa. Por eso la rama que se pasa tiene que existir DE VERDAD,
  // sólo que del lado del vecino: un uuid inventado (que no es de nadie) deja
  // el mismo `WHERE id =` sin filas tanto si RLS funciona como si no, así que
  // no distingue nada. Con una fila real del otro tenant, si RLS dejara de
  // esconderla, `ramaElegida` la encontraría y este caso fallaría — que es
  // justo lo que hace que el caso valga algo.
  it('rechaza una rama que no existe en este tenant', async () => {
    const { crearCategoria } = await import('@/lib/inventario/categorias')
    const ajena = await crearCategoria({
      tenantId: otroTenantId, nombre: 'Rama del vecino', padreId: null,
    })
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'No se mueve', tipo: 'PRODUCTO', precio: d('100'),
    })
    await expect(
      editarArticulo({
        tenantId, articuloId: a.id, nombre: 'No se mueve', sku: a.sku, precio: d('100'),
        descripcion: '',
        categoriaId: ajena.id,
        moneda: 'ARS',
      }),
    ).rejects.toMatchObject({ codigo: 'CATEGORIA_INEXISTENTE' })
  })

  /**
   * El texto guardado se NORMALIZA a la misma forma que el árbol.
   *
   * Sin esto, dos artículos de la misma rama se ven distinto en el listado —uno
   * "Fundas·Samsung" y el otro "Fundas · Samsung"— aunque `categoria_id` apunte
   * a la misma fila: el árbol dice que son lo mismo y la pantalla dice que no.
   * Mientras las dos columnas convivan (expand/contract), tienen que decir
   * siempre lo mismo.
   */
  it('normaliza el texto a la forma del árbol', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Funda pegada', tipo: 'PRODUCTO', precio: d('9000'),
      categoria: 'Fundas·Samsung',
    })
    const b = await crearArticulo({
      tenantId, usuarioId, nombre: 'Funda espaciada', tipo: 'PRODUCTO', precio: d('9000'),
      categoria: '  Fundas   ·   Samsung  ',
    })
    const { rows } = await owner.query(
      `SELECT categoria, categoria_id FROM articulos WHERE id = ANY($1::uuid[])`,
      [[a.id, b.id]],
    )
    expect(rows[0].categoria).toBe('Fundas · Samsung')
    expect(rows[1].categoria).toBe('Fundas · Samsung')
    expect(rows[0].categoria_id).toBe(rows[1].categoria_id)
  })

  // Un texto que no produce ninguna rama tampoco puede quedar como texto: si
  // no, el listado muestra "·" bajo el nombre y el árbol no tiene dónde
  // ponerlo. Las dos columnas dicen "sin categoría" o ninguna lo dice.
  it('un texto que no produce ninguna rama deja las dos columnas en null', async () => {
    for (const [i, basura] of ['·', ' · · ', '   '].entries()) {
      const a = await crearArticulo({
        tenantId, usuarioId, nombre: `Basura ${i}`, tipo: 'PRODUCTO', precio: d('1000'),
        categoria: basura,
      })
      const { rows } = await owner.query(
        `SELECT categoria, categoria_id FROM articulos WHERE id = $1`, [a.id],
      )
      expect(rows[0].categoria, `"${basura}" quedó como texto`).toBeNull()
      expect(rows[0].categoria_id).toBeNull()
    }
  })

  // El árbol es POR TENANT: el local de al lado que use la misma categoría
  // tiene su propia fila. Lo garantiza el índice único, que lleva tenant_id
  // adentro; esto lo ejercita por el camino real, el del motor.
  it('el árbol de otro tenant no se comparte', async () => {
    const ajeno = await crearArticulo({
      tenantId: otroTenantId, usuarioId: usuarioAjeno, nombre: 'Funda del vecino',
      tipo: 'PRODUCTO', precio: d('9000'), categoria: 'Fundas · Samsung',
    })
    const { rows } = await owner.query(
      `SELECT count(*)::int AS n FROM categorias
        WHERE nombre = 'Fundas' AND padre_id IS NULL AND tenant_id = ANY($1::uuid[])`,
      [[tenantId, otroTenantId]],
    )
    expect(rows[0].n).toBe(2)
    expect(await categoriaDe(ajeno.id)).toEqual({ nombre: 'Samsung', padre: 'Fundas' })
  })
})

/**
 * Desde que existe el panel de categorías, el alta manda `categoriaId` en vez
 * de texto: se elige de lo que hay. El texto libre NO se borra —lo sigue
 * usando `scripts/sembrar-catalogo-dev.mts`, y un seed no es una pantalla—,
 * pero cuando llegan los dos, gana el id.
 */
describe('el alta con categoriaId', () => {
  let rubro: string
  let marca: string

  beforeAll(async () => {
    const { crearCategoria } = await import('@/lib/inventario/categorias')
    const r = await crearCategoria({ tenantId, nombre: 'Auriculares', padreId: null })
    const m = await crearCategoria({ tenantId, nombre: 'JBL', padreId: r.id })
    rubro = r.id
    marca = m.id
  })

  it('cuelga el artículo de la rama elegida', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Auricular JBL Tune', tipo: 'PRODUCTO', precio: d('30000'),
      categoriaId: marca,
    })
    expect(await categoriaDe(a.id)).toEqual({ nombre: 'JBL', padre: 'Auriculares' })
  })

  // El texto se sigue escribiendo hasta el deploy del contract, ahora derivado
  // del árbol en vez de tipeado: es lo que hace que un rollback a la imagen
  // anterior encuentre el dato.
  it('y escribe el texto derivado de la rama', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Auricular con texto', tipo: 'PRODUCTO', precio: d('30000'),
      categoriaId: marca,
    })
    const { rows } = await owner.query(`SELECT categoria FROM articulos WHERE id = $1`, [a.id])
    expect(rows[0].categoria).toBe('Auriculares · JBL')
  })

  it('un rubro sin marca también es válido', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Auricular sin marca', tipo: 'PRODUCTO', precio: d('30000'),
      categoriaId: rubro,
    })
    expect(await categoriaDe(a.id)).toEqual({ nombre: 'Auriculares', padre: null })
  })

  // RLS vuelve invisible la categoría del vecino, así que el id no resuelve a
  // ninguna fila. Tiene que salir como error de dominio y no como una FK
  // reventando con un código que nadie atrapa.
  it('rechaza una categoría de otro tenant', async () => {
    const { crearCategoria } = await import('@/lib/inventario/categorias')
    const ajena = await crearCategoria({ tenantId: otroTenantId, nombre: 'Ajena', padreId: null })
    await expect(
      crearArticulo({
        tenantId, usuarioId, nombre: 'Con categoría prestada', tipo: 'PRODUCTO', precio: d('1000'),
        categoriaId: ajena.id,
      }),
    ).rejects.toMatchObject({ codigo: 'CATEGORIA_INEXISTENTE' })
  })

  it('el id gana sobre el texto cuando llegan los dos', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Con los dos', tipo: 'PRODUCTO', precio: d('1000'),
      categoriaId: rubro, categoria: 'Otra cosa · Que no es',
    })
    expect(await categoriaDe(a.id)).toEqual({ nombre: 'Auriculares', padre: null })
  })
})

/**
 * La factura del proveedor entra como NOTA del movimiento de stock inicial, no
 * como columna nueva: `MovimientoStock.nota` ya existe y es exactamente para
 * esto. El ingreso de mercadería de la ficha ya la usa así.
 */
describe('la factura del proveedor en el alta', () => {
  const notaDe = async (articuloId: string) => {
    const { rows } = await owner.query(
      `SELECT nota FROM movimientos_stock WHERE articulo_id = $1 ORDER BY creado_en LIMIT 1`,
      [articuloId],
    )
    return rows[0]?.nota ?? null
  }

  it('queda en la nota del movimiento', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Con factura', tipo: 'PRODUCTO', precio: d('1000'),
      stockInicial: d('10'), costoUnitario: d('500'), facturaProveedor: 'A 0001-00023456',
    })
    expect(await notaDe(a.id)).toBe('stock inicial · A 0001-00023456')
  })

  it('sin factura, la nota sigue siendo la de siempre', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Sin factura', tipo: 'PRODUCTO', precio: d('1000'),
      stockInicial: d('10'),
    })
    expect(await notaDe(a.id)).toBe('stock inicial')
  })

  it('una factura de sólo espacios no ensucia la nota', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Factura en blanco', tipo: 'PRODUCTO', precio: d('1000'),
      stockInicial: d('10'), facturaProveedor: '   ',
    })
    expect(await notaDe(a.id)).toBe('stock inicial')
  })
})

describe('borrar un artículo', () => {
  /** Una venta con una línea del artículo, insertada crudo con el owner: lo
   *  que importa acá es que exista la fila de venta_items que frena el
   *  borrado, no ejercitar el motor de ventas —eso es test/ventas.test.ts. */
  let proximoNumero = 9000
  async function venderCrudo(articuloId: string, anulada = false) {
    const v = await owner.query(
      `INSERT INTO ventas (id, tenant_id, numero, usuario_id, total, anulada_en, creado_en)
       VALUES (gen_random_uuid(), $1, $2, $3, 100.00, $4, now()) RETURNING id`,
      [tenantId, proximoNumero++, usuarioId, anulada ? new Date() : null],
    )
    await owner.query(
      `INSERT INTO venta_items
         (id, tenant_id, venta_id, articulo_id, descripcion, cantidad, precio_unitario)
       VALUES (gen_random_uuid(), $1, $2, $3, 'Una línea', 1, 100.00)`,
      [tenantId, v.rows[0].id, articuloId],
    )
  }

  async function existe(articuloId: string) {
    const { rows } = await owner.query(
      `SELECT count(*)::int AS n FROM articulos WHERE id = $1`, [articuloId],
    )
    return rows[0].n === 1
  }

  it('borra el artículo y se lleva sus movimientos de stock', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Cargado dos veces', tipo: 'PRODUCTO',
      precio: d('100'), stockInicial: d('2'),
    })
    await borrarArticulo({ tenantId, articuloId: a.id })

    expect(await existe(a.id)).toBe(false)
    const movs = await owner.query(
      `SELECT count(*)::int AS n FROM movimientos_stock WHERE articulo_id = $1`, [a.id],
    )
    expect(movs.rows[0].n, 'el alta con stock inicial deja un movimiento y tiene que irse').toBe(0)
  })

  it('borra un artículo con serie y se lleva sus unidades', async () => {
    const a = await crearArticuloConSerie('iPhone duplicado', ['111111111111111'])
    await borrarArticulo({ tenantId, articuloId: a.id })

    const unis = await owner.query(
      `SELECT count(*)::int AS n FROM unidades_articulo WHERE articulo_id = $1`, [a.id],
    )
    expect(unis.rows[0].n).toBe(0)
  })

  // El caso que ejercita el NoAction de movimientos_stock.unidad_id por el
  // camino real: dar de baja una unidad escribe un movimiento QUE LA NOMBRA, y
  // las dos filas se van en la misma sentencia.
  it('borra un artículo con una unidad dada de baja, que es el caso del movimiento que la nombra', async () => {
    const a = await crearArticuloConSerie('Con baja', ['222222222222222'])
    const [unidad] = await unidadesLibres(tenantId, a.id)
    await darDeBajaUnidad({ tenantId, unidadId: unidad.id, usuarioId, nota: 'se rompió' })

    await borrarArticulo({ tenantId, articuloId: a.id })
    expect(await existe(a.id)).toBe(false)
  })

  it('un artículo desactivado se borra igual: lo único que decide es la venta', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'De baja y duplicado', tipo: 'PRODUCTO', precio: d('100'),
    })
    await desactivarArticulo({ tenantId, articuloId: a.id })
    await borrarArticulo({ tenantId, articuloId: a.id })
    expect(await existe(a.id)).toBe(false)
  })

  it('rechaza borrar un artículo vendido', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Vendido', tipo: 'PRODUCTO', precio: d('100'),
    })
    await venderCrudo(a.id)
    await expect(borrarArticulo({ tenantId, articuloId: a.id })).rejects.toMatchObject({
      codigo: 'ARTICULO_CON_VENTAS',
    })
    expect(await existe(a.id), 'la venta lo frenó, así que sigue estando').toBe(true)
  })

  // Anular es un UPDATE sobre `ventas`: el venta_item sigue en pie, y es
  // correcto que frene. Una venta anulada es un hecho que pasó.
  it('rechaza borrar un artículo cuya única venta está anulada', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Vendido y anulado', tipo: 'PRODUCTO', precio: d('100'),
    })
    await venderCrudo(a.id, true)
    await expect(borrarArticulo({ tenantId, articuloId: a.id })).rejects.toMatchObject({
      codigo: 'ARTICULO_CON_VENTAS',
    })
  })

  // Dos unidades del mismo artículo vendidas de una son siempre dos LÍNEAS de
  // la misma venta (con serie, `crearVenta` exige cantidad 1 por línea), y el
  // mensaje tiene que contar la venta, no las líneas — mismo motivo, y mismo
  // escenario, que el que fija `resumenDeBorrado` un poco más abajo. Antes del
  // ajuste de la review de la rama, esta función contaba LÍNEAS
  // (`ventaItem.count`) y el mensaje decía "se vendió 2 veces" de una venta
  // que fue una sola.
  it('una venta con dos líneas del mismo artículo cuenta como una sola venta en el mensaje', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Vendido dos veces en una venta', tipo: 'PRODUCTO',
      precio: d('100'),
    })
    const v = await owner.query(
      `INSERT INTO ventas (id, tenant_id, numero, usuario_id, total, creado_en)
       VALUES (gen_random_uuid(), $1, $2, $3, 200.00, now()) RETURNING id`,
      [tenantId, proximoNumero++, usuarioId],
    )
    await owner.query(
      `INSERT INTO venta_items
         (id, tenant_id, venta_id, articulo_id, descripcion, cantidad, precio_unitario)
       VALUES (gen_random_uuid(), $1, $2, $3, 'Línea 1', 1, 100.00),
              (gen_random_uuid(), $1, $2, $3, 'Línea 2', 1, 100.00)`,
      [tenantId, v.rows[0].id, a.id],
    )

    const error = await borrarArticulo({ tenantId, articuloId: a.id }).catch((e) => e)
    expect(error.codigo).toBe('ARTICULO_CON_VENTAS')
    expect(error.message).toContain('se vendió 1 vez')
    expect(error.message).not.toContain('2 veces')
  })

  /**
   * El camino del P2003: el conteo previo dice 0 y el DELETE falla igual.
   *
   * No se simula una carrera de reloj —eso no es determinista—, sino la MISMA
   * situación por el otro lado: una línea de venta que RLS le esconde al
   * conteo pero que la FK sí ve. Es posible porque las FK de Postgres saltean
   * RLS y ninguna es compuesta con `tenant_id`, cosa que CLAUDE.md ya tiene
   * anotada como hallazgo del ciclo de categorías.
   *
   * Prueba exactamente lo que la carrera real produciría: que el error de la
   * base sale traducido y no como un P2003 crudo que nadie atrapa.
   */
  it('si el conteo no la ve pero la FK sí, sale traducido y no como un P2003 crudo', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Carrera', tipo: 'PRODUCTO', precio: d('100'),
    })
    // La venta es del OTRO tenant y apunta a nuestro artículo. El conteo de
    // `borrarArticulo` corre con `arandano.tenant_id` en el nuestro, así que
    // esta fila no existe para él.
    const v = await owner.query(
      `INSERT INTO ventas (id, tenant_id, numero, usuario_id, total, creado_en)
       VALUES (gen_random_uuid(), $1, $2, $3, 100.00, now()) RETURNING id`,
      [otroTenantId, proximoNumero++, usuarioAjeno],
    )
    await owner.query(
      `INSERT INTO venta_items
         (id, tenant_id, venta_id, articulo_id, descripcion, cantidad, precio_unitario)
       VALUES (gen_random_uuid(), $1, $2, $3, 'Ajena', 1, 100.00)`,
      [otroTenantId, v.rows[0].id, a.id],
    )

    const e = await borrarArticulo({ tenantId, articuloId: a.id }).catch((x) => x)
    expect(e, 'un P2003 crudo llegaría a la pantalla como 500').toBeInstanceOf(ErrorDeInventario)
    expect(e.codigo).toBe('ARTICULO_CON_VENTAS')
  })

  it('rechaza un artículo que no existe en este tenant, y un id malformado', async () => {
    await expect(
      borrarArticulo({ tenantId, articuloId: '00000000-0000-7000-8000-000000000000' }),
    ).rejects.toMatchObject({ codigo: 'ARTICULO_INEXISTENTE' })
    await expect(
      borrarArticulo({ tenantId, articuloId: 'no-es-uuid' }),
    ).rejects.toMatchObject({ codigo: 'ARTICULO_INEXISTENTE' })
  })

  it('no borra el artículo de otro tenant', async () => {
    const ajeno = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'AJENO-B', 'Ajeno', 'PRODUCTO', 100.00, 0, now(), now())
       RETURNING id`,
      [otroTenantId],
    )
    await expect(
      borrarArticulo({ tenantId, articuloId: ajeno.rows[0].id }),
    ).rejects.toMatchObject({ codigo: 'ARTICULO_INEXISTENTE' })
    expect(await existe(ajeno.rows[0].id)).toBe(true)
  })
})

describe('resumenDeBorrado', () => {
  it('cuenta los movimientos, las unidades y las ventas del artículo', async () => {
    const a = await crearArticuloConSerie('Para el resumen', ['333333333333333', '444444444444444'])
    // Sólo `imeis`, sin `cantidad`: con serie prendida, `ingresarStock` rechaza
    // las dos juntas a propósito (SERIE_REQUIERE_IMEIS).
    await ingresarStock({ tenantId, articuloId: a.id, usuarioId, imeis: ['555555555555555'] })

    const r = await resumenDeBorrado(tenantId, a.id)
    expect(r.unidades).toBe(3)
    expect(r.movimientos).toBe(1)
    expect(r.ventas).toBe(0)
  })

  it('no cuenta lo de otro artículo', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Vacío', tipo: 'PRODUCTO', precio: d('100'),
    })
    const r = await resumenDeBorrado(tenantId, a.id)
    expect(r).toEqual({ movimientos: 0, unidades: 0, ventas: 0 })
  })

  // Dos unidades del mismo artículo vendidas de una son siempre dos LÍNEAS de
  // la misma venta (con serie, `crearVenta` exige cantidad 1 por línea), y
  // "ventas" tiene que contar la venta, no las líneas: si no, vender dos
  // iPhones iguales de una sola vez diría "se vendió 2 veces".
  let proximoNumero = 9500
  it('una venta con dos líneas del mismo artículo cuenta como una sola venta', async () => {
    const a = await crearArticulo({
      tenantId, usuarioId, nombre: 'Vendido dos veces en una venta', tipo: 'PRODUCTO',
      precio: d('100'),
    })
    const v = await owner.query(
      `INSERT INTO ventas (id, tenant_id, numero, usuario_id, total, creado_en)
       VALUES (gen_random_uuid(), $1, $2, $3, 200.00, now()) RETURNING id`,
      [tenantId, proximoNumero++, usuarioId],
    )
    await owner.query(
      `INSERT INTO venta_items
         (id, tenant_id, venta_id, articulo_id, descripcion, cantidad, precio_unitario)
       VALUES (gen_random_uuid(), $1, $2, $3, 'Línea 1', 1, 100.00),
              (gen_random_uuid(), $1, $2, $3, 'Línea 2', 1, 100.00)`,
      [tenantId, v.rows[0].id, a.id],
    )

    const r = await resumenDeBorrado(tenantId, a.id)
    expect(r.ventas).toBe(1)
  })
})

// La consulta que el dueño corre a mano contra producción ANTES del deploy del
// bloqueo: cuántos productos por local van a quedar sin poder venderse. Se
// prueba contra la base efímera como owner (que ve todos los tenants, igual
// que quien la corre en prod), con dos tenants propios para no depender de los
// del resto del archivo.
describe('scripts/contar-sin-costo.sql', () => {
  const sql = () => readFileSync(join(process.cwd(), 'scripts/contar-sin-costo.sql'), 'utf8')

  async function articulo(
    tenant: string, nombre: string, tipo: 'PRODUCTO' | 'SERVICIO', stock: string, baja = false,
  ): Promise<string> {
    const { rows } = await owner.query(
      `INSERT INTO articulos
         (id, tenant_id, sku, nombre, tipo, precio, stock, desactivado_en, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 1000.00, $5, ${baja ? 'now()' : 'NULL'}, now(), now())
       RETURNING id`,
      [tenant, `SKU-${crypto.randomUUID()}`, nombre, tipo, stock],
    )
    return rows[0].id
  }

  it('cuenta por tenant los productos activos sin costo, y cuántos tienen stock', async () => {
    const sufijo = Date.now()
    const conSinCosto = await crearTenant(owner, `conteo-a-${sufijo}`)
    const sinSinCosto = await crearTenant(owner, `conteo-b-${sufijo}`)
    const usuarioA = await crearUsuario(owner, conSinCosto, `a-${sufijo}@conteo.test`)
    const usuarioB = await crearUsuario(owner, sinSinCosto, `b-${sufijo}@conteo.test`)

    // Tenant A: dos sin costo (uno con stock, uno sin), uno con costo, un
    // servicio y un producto sin costo dado de baja: sólo los dos primeros cuentan.
    await articulo(conSinCosto, 'Sin costo con stock', 'PRODUCTO', '3')
    await articulo(conSinCosto, 'Sin costo sin stock', 'PRODUCTO', '0')
    const conCosto = await articulo(conSinCosto, 'Con costo', 'PRODUCTO', '2')
    await articulo(conSinCosto, 'Un servicio', 'SERVICIO', '0')
    await articulo(conSinCosto, 'De baja', 'PRODUCTO', '4', true)
    await owner.query(
      `INSERT INTO movimientos_stock
         (id, tenant_id, articulo_id, delta, motivo, costo_unitario, moneda_costo, usuario_id)
       VALUES (gen_random_uuid(), $1, $2, 2, 'INGRESO', 0, 'ARS', $3)`,
      [conSinCosto, conCosto, usuarioA],
    )
    // Tenant B: todo con costo, o servicio.
    const b = await articulo(sinSinCosto, 'Con costo en dólares', 'PRODUCTO', '1')
    await owner.query(
      `INSERT INTO movimientos_stock
         (id, tenant_id, articulo_id, delta, motivo, costo_unitario, moneda_costo, usuario_id)
       VALUES (gen_random_uuid(), $1, $2, 0, 'COSTO', 10, 'USD', $3)`,
      [sinSinCosto, b, usuarioB],
    )

    const { rows } = await owner.query(sql())
    const a = rows.find((r) => r.subdominio === `conteo-a-${sufijo}`)
    expect(a).toBeDefined()
    expect(Number(a.sin_costo)).toBe(2)
    expect(Number(a.con_stock)).toBe(1)
    expect(rows.find((r) => r.subdominio === `conteo-b-${sufijo}`)).toBeUndefined()
  })

  it('es de sólo lectura: un SELECT, sin SET ni escrituras', () => {
    const sinComentarios = sql().replace(/--.*$/gm, '')
    expect(sinComentarios).toMatch(/^\s*SELECT\b/i)
    expect(sinComentarios).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|SET)\b/i)
  })
})
