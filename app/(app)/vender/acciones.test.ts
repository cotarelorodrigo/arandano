import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { crearTenant } from '@/test/datos'
import { aCentavos, deCentavos, deMilesimas } from '@/lib/ventas/centavos'

const estado = vi.hoisted(() => ({
  tenantId: '',
  subdominio: '',
  cookie: '',
  // La facturación del cobro: el puerto de ARCA (un doble propio, nunca la
  // librería) y lo que `facturacionDisponible` contesta en cada test.
  arca: null as unknown,
  disponible: { disponible: true, condicionEmisor: 'MONOTRIBUTO' } as
    | { disponible: false }
    | { disponible: true; condicionEmisor: string },
}))

vi.mock('@/lib/facturacion/arca', () => ({ puertoArca: () => estado.arca }))
vi.mock('@/lib/facturacion/disponible', () => ({
  facturacionDisponible: async () => estado.disponible,
}))

vi.mock('@/lib/tenant/desde-request', () => ({
  tenantDelRequest: async () => ({
    tipo: 'tenant',
    tenant: { id: estado.tenantId, nombre: 'Vender acciones test', estado: 'TRIAL' },
    subdominio: estado.subdominio,
  }),
}))

vi.mock('next/headers', () => ({
  headers: async () => new Headers(estado.cookie ? { cookie: estado.cookie } : undefined),
}))

const forbidden = vi.fn(() => {
  throw new Error('FORBIDDEN')
})
const redirect: (a: string) => never = vi.fn(() => {
  throw new Error('REDIRECT')
})
vi.mock('next/navigation', () => ({
  forbidden: () => forbidden(),
  redirect: (a: string) => redirect(a),
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

let cobrar: typeof import('./acciones').cobrar
let buscarArticulos: typeof import('./acciones').buscarArticulos
let unidadesDeArticulo: typeof import('./acciones').unidadesDeArticulo
let authParaTenant: typeof import('@/lib/auth/para-tenant').authParaTenant
let origenDelRequest: typeof import('@/lib/auth/origen').origenDelRequest

// Propio del test y no importado de acciones.ts: ese archivo es 'use server' y
// sólo puede exportar funciones async.
const INICIAL = { error: null, venta: null, factura: null, avisoFactura: null }

const CLAVE = 'clave-mas-que-de-sobra'
const MAIL_EMPLEADO = 'empleado-vender@ejemplo.test'
const MAIL_DUENO = 'duenia-vender@ejemplo.test'

let owner: Client
let articuloId: string
let articuloUsdId: string
let precioArticulo: string
let cookieEmpleado: string
// El artículo con serie y quién lo carga, para los tests de unidadId.
let articuloSerieId: string
let precioArticuloSerie: string
let duenioId: string

beforeAll(async () => {
  // lib/auth/para-tenant.ts arrastra lib/db.ts, que arma su Pool leyendo
  // DATABASE_URL al importarse; DOMINIO_BASE lo necesita origenDelRequest.
  process.env.DATABASE_URL = urlApp()
  process.env.DOMINIO_BASE = 'arandano.test'

  ;({ cobrar, buscarArticulos, unidadesDeArticulo } = await import('./acciones'))
  ;({ authParaTenant } = await import('@/lib/auth/para-tenant'))
  ;({ origenDelRequest } = await import('@/lib/auth/origen'))
  const administrar = await import('@/lib/usuarios/administrar')

  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()

  const subdominio = `vender-acciones-${Date.now()}`
  estado.tenantId = await crearTenant(owner, subdominio)
  estado.subdominio = subdominio

  const origen = await origenDelRequest(subdominio)
  await administrar.crearEmpleado({
    limiteDeUsuarios: null,
    tenantId: estado.tenantId, origen, nombre: 'Un empleado',
    email: MAIL_EMPLEADO, clave: CLAVE, rol: 'EMPLEADO',
  })
  const dueno = await administrar.crearEmpleado({
    limiteDeUsuarios: null,
    tenantId: estado.tenantId, origen, nombre: 'La dueña',
    email: MAIL_DUENO, clave: CLAVE, rol: 'DUENO',
  })
  duenioId = dueno.id

  // El artículo del punto de venta. `precioArticulo` es el mismo texto que
  // Postgres guardó en `precio`: así el pago del `formulario` cierra contra el
  // total exacto de una unidad y `crearVenta` no lo rechaza con
  // PAGOS_NO_CIERRAN.
  const a = await owner.query(
    `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'VEN-1', 'Artículo de prueba', 'PRODUCTO', 1000.00, 10, now(), now())
     RETURNING id, precio`,
    [estado.tenantId],
  )
  articuloId = a.rows[0].id
  precioArticulo = a.rows[0].precio

  // Un artículo de lista EN DÓLARES, para el pago que cruza monedas: es el
  // único camino por el que el `cubre` que manda la pantalla llega al motor y
  // se puede afirmar sobre el resultado.
  const u = await owner.query(
    `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, moneda, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'VEN-USD', 'Artículo en dólares', 'PRODUCTO', 300.00, 'USD', 10, now(), now())
     RETURNING id`,
    [estado.tenantId],
  )
  articuloUsdId = u.rows[0].id

  // Un artículo con serie, para los tests de unidadId. Sin stock inicial en la
  // columna: `crearVenta` no valida stock suficiente (decisión ya tomada), y
  // las unidades las inserta cada test por SQL con `crearUnidadLibre`, igual
  // que el resto de los fixtures de este archivo.
  const s = await owner.query(
    `INSERT INTO articulos
       (id, tenant_id, sku, nombre, tipo, precio, stock, lleva_serie, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'VEN-SERIE', 'iPhone de prueba', 'PRODUCTO', 500000.00, 0, true, now(), now())
     RETURNING id, precio`,
    [estado.tenantId],
  )
  articuloSerieId = s.rows[0].id
  precioArticuloSerie = s.rows[0].precio

  // Los tres con costo: desde el ciclo de cargar costo, un PRODUCTO sin ningún
  // costo no se vende.
  for (const id of [articuloId, articuloUsdId, articuloSerieId]) await conCosto(id)

  cookieEmpleado = await cookieDe(MAIL_EMPLEADO)
})

afterAll(async () => {
  await owner.end()
})

/**
 * El movimiento de costo (motivo COSTO, delta 0) de un artículo dado de alta
 * con SQL crudo, por el mismo `owner` y con la misma forma que el resto de los
 * fixtures de este archivo.
 */
async function conCosto(id: string): Promise<void> {
  await owner.query(
    `INSERT INTO movimientos_stock
       (id, tenant_id, articulo_id, delta, motivo, costo_unitario, moneda_costo, usuario_id, creado_en)
     VALUES (gen_random_uuid(), $1, $2, 0, 'COSTO', 600.00, 'ARS', $3, now())`,
    [estado.tenantId, id, duenioId],
  )
}

/** Login real contra Better Auth; devuelve la cookie lista para que el mock
 *  de next/headers la sirva. Mismo extracto que test/auth.test.ts. */
async function cookieDe(email: string): Promise<string> {
  const origen = await origenDelRequest(estado.subdominio)
  const r = await authParaTenant(estado.tenantId, origen).api.signInEmail({
    body: { email, password: CLAVE },
    asResponse: true,
  })
  const cookie = r.headers.get('set-cookie')
  if (!cookie) throw new Error('el login no devolvió cookie; el test no probaría nada')
  return cookie.split(';')[0]
}

/** Un carrito válido de una unidad del artículo de prueba. `precioArticulo` se
 *  lee en el beforeAll para que el pago cierre contra el total exacto. */
function formulario({ clave }: { clave: string }): FormData {
  const datos = new FormData()
  datos.set('items', JSON.stringify([{ articuloId, cantidad: '1' }]))
  datos.set('pagos', JSON.stringify([
    { medio: 'EFECTIVO', moneda: 'ARS', base: precioArticulo, cotizacion: '1' },
  ]))
  datos.set('clave', clave)
  return datos
}

/** Una unidad libre nueva de `articuloSerieId`, con un IMEI único por
 *  llamada — así cada test que necesita "una unidad libre" arranca con la
 *  suya propia, sin pisar la de otro test. */
async function crearUnidadLibre(): Promise<{ id: string; imei: string }> {
  const imei = `imei-${crypto.randomUUID()}`
  const r = await owner.query(
    `INSERT INTO unidades_articulo (id, tenant_id, articulo_id, imei, ingresada_por_id, creado_en)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, now())
     RETURNING id`,
    [estado.tenantId, articuloSerieId, imei, duenioId],
  )
  return { id: r.rows[0].id, imei }
}

/** Una unidad libre SIN IMEI todavía — el caso que estrena el ciclo
 *  "unidades sin identificar": la caja entró, el número aparece después (o
 *  al vender, si quien cobra la tiene en la mano). */
async function crearUnidadLibreSinImei(): Promise<{ id: string }> {
  const r = await owner.query(
    `INSERT INTO unidades_articulo (id, tenant_id, articulo_id, imei, ingresada_por_id, creado_en)
     VALUES (gen_random_uuid(), $1, $2, NULL, $3, now())
     RETURNING id`,
    [estado.tenantId, articuloSerieId, duenioId],
  )
  return { id: r.rows[0].id }
}

/** El `venta_id` de una unidad tal como quedó en la base, para afirmar a
 *  quién se la llevó (o que sigue libre). */
async function leerUnidad(unidadId: string): Promise<{ ventaId: string | null; imei: string | null }> {
  const r = await owner.query(
    `SELECT venta_id AS "ventaId", imei FROM unidades_articulo WHERE id = $1`,
    [unidadId],
  )
  return r.rows[0]
}

/** Un carrito de una unidad de `articuloSerieId`, con la unidad dada. */
function datosConUnidad(unidadId: string, clave: string): FormData {
  const datos = new FormData()
  datos.set('items', JSON.stringify([{ articuloId: articuloSerieId, cantidad: '1', unidadId }]))
  datos.set('pagos', JSON.stringify([
    { medio: 'EFECTIVO', moneda: 'ARS', base: precioArticuloSerie, cotizacion: '1' },
  ]))
  datos.set('clave', clave)
  return datos
}

/** Cobra una unidad con la cookie del empleado, como haría "la primera caja".
 *  Tira si la venta fixture no sale bien: un test que depende de esto no
 *  probaría nada si la propia venta fallara. */
async function venderLaUnidad(unidadId: string): Promise<void> {
  estado.cookie = cookieEmpleado
  const r = await cobrar(INICIAL, datosConUnidad(unidadId, `primera-caja-${crypto.randomUUID()}`))
  if (r.error) throw new Error(`fixture rota, no se pudo vender la unidad: ${r.error}`)
}

describe('cobrar', () => {
  it('un EMPLEADO puede cobrar: es la operación del mostrador', async () => {
    estado.cookie = cookieEmpleado
    const r = await cobrar(INICIAL, formulario({ clave: `e-${Date.now()}` }))
    expect(r.error).toBeNull()
    expect(r.venta?.numero).toBeGreaterThan(0)
  })

  it('sin sesión manda al login, aunque el carrito sea inválido', async () => {
    // El guard no puede depender de que lo que mandaron sea parseable.
    estado.cookie = ''
    const datos = new FormData()
    datos.set('items', 'no es json')
    datos.set('pagos', '[]')
    await expect(cobrar(INICIAL, datos)).rejects.toThrow('REDIRECT')
  })

  // El caso central del ciclo, de punta a punta: dos submits idénticos.
  it('el mismo submit dos veces cobra una sola vez', async () => {
    estado.cookie = cookieEmpleado
    const clave = `doble-${Date.now()}`
    const primera = await cobrar(INICIAL, formulario({ clave }))
    const segunda = await cobrar(INICIAL, formulario({ clave }))

    expect(segunda.venta?.id).toBe(primera.venta?.id)
    const { rows } = await owner.query(
      `SELECT count(*)::int AS n FROM ventas WHERE clave_idempotencia = $1`, [clave],
    )
    expect(rows[0].n).toBe(1)
  })

  it('un carrito que no es JSON vuelve como error, no como 500', async () => {
    estado.cookie = cookieEmpleado
    const datos = new FormData()
    datos.set('items', '{roto')
    datos.set('pagos', '[]')
    datos.set('clave', `roto-${Date.now()}`)
    const r = await cobrar(INICIAL, datos)
    expect(r.error).toMatch(/no se entendió/)
  })

  it('un medio de pago inventado vuelve como error, no como 500', async () => {
    estado.cookie = cookieEmpleado
    const datos = formulario({ clave: `medio-${Date.now()}` })
    datos.set('pagos', JSON.stringify([
      { medio: 'CRIPTO', moneda: 'ARS', base: '1000', cotizacion: '1' },
    ]))
    const r = await cobrar(INICIAL, datos)
    expect(r.error).toMatch(/medio de pago desconocido/)
  })

  // No llega desde la pantalla —los ids salen del buscador—, pero sí desde un
  // POST armado a mano, y sin el guard Prisma tiraba un error sin `codigo` que
  // `traducir` relanza: un 500 donde correspondía un error de dominio.
  it('un articuloId que no es uuid vuelve como error, no como 500', async () => {
    estado.cookie = cookieEmpleado
    const datos = formulario({ clave: `uuid-${Date.now()}` })
    datos.set('items', JSON.stringify([{ articuloId: 'no-es-un-uuid', cantidad: '1' }]))
    const r = await cobrar(INICIAL, datos)
    expect(r.error).toMatch(/no existe el artículo/)
  })

  // La cantidad que el punto de venta escribe solo al sumar unidades. Antes de
  // esta tanda `deMilesimas` emitía "2.000" y ESTE caso volvía como
  // NUMERO_AMBIGUO: la venta entera se caía por pasar dos veces el lector.
  it('dos unidades de la forma en que la pantalla las escribe se cobran', async () => {
    estado.cookie = cookieEmpleado
    const datos = formulario({ clave: `dos-${Date.now()}` })
    datos.set('items', JSON.stringify([{ articuloId, cantidad: deMilesimas(2000) }]))
    datos.set('pagos', JSON.stringify([
      { medio: 'EFECTIVO', moneda: 'ARS', base: deCentavos(aCentavos(precioArticulo) * 2), cotizacion: '1' },
    ]))
    const r = await cobrar(INICIAL, datos)
    expect(r.error).toBeNull()
    expect(r.venta?.numero).toBeGreaterThan(0)
  })

  // Mismo motivo que el caso del articuloId de arriba, un campo más abajo: sin
  // el guard, un uuid mal formado llega a Prisma y sale como error sin
  // `codigo`, o sea un 500 donde correspondía un cartel corregible.
  it('un planId que no es uuid se rechaza como error de dominio, no como 500', async () => {
    estado.cookie = cookieEmpleado
    const datos = formulario({ clave: `plan-uuid-${Date.now()}` })
    datos.set('pagos', JSON.stringify([
      { medio: 'TARJETA_CREDITO', moneda: 'ARS', base: precioArticulo, cotizacion: '1',
        planId: 'no-es-uuid' },
    ]))
    const r = await cobrar(INICIAL, datos)
    expect(r.error).toMatch(/plan/i)
  })

  // El pago que este ciclo hizo posible: se entregan PESOS contra el total en
  // DÓLARES. La base va en dólares (300, el precio de lista) y la cotización
  // convierte; el motor no divide en ningún lado.
  it('un pago en pesos puede cubrir el total en dólares', async () => {
    estado.cookie = cookieEmpleado
    const datos = formulario({ clave: `cruce-${Date.now()}` })
    datos.set('items', JSON.stringify([{ articuloId: articuloUsdId, cantidad: '1' }]))
    datos.set('pagos', JSON.stringify([
      { medio: 'EFECTIVO', moneda: 'ARS', cubre: 'USD', base: '300', cotizacion: '1485' },
    ]))
    const r = await cobrar(INICIAL, datos)
    expect(r.error).toBeNull()
    // Y en la base quedó lo que entró al cajón: 300 × 1485 pesos, con el
    // `cubre` que declaró la pantalla.
    const { rows } = await owner.query(
      `SELECT p.moneda, p.cubre, p.monto FROM pagos p WHERE p.venta_id = $1`,
      [r.venta?.id],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].cubre).toBe('USD')
    expect(rows[0].moneda).toBe('ARS')
    expect(Number(rows[0].monto)).toBe(445_500)
  })

  // Sin `cubre` en el JSON, el pago cubre el total en pesos: es lo que era
  // toda venta antes de este ciclo, y lo que sigue mandando una pestaña que
  // quedó abierta desde antes del deploy.
  it('un pago sin `cubre` cubre el total en pesos, como siempre', async () => {
    estado.cookie = cookieEmpleado
    const r = await cobrar(INICIAL, formulario({ clave: `sin-cubre-${Date.now()}` }))
    expect(r.error).toBeNull()
    const { rows } = await owner.query(
      `SELECT cubre FROM pagos WHERE venta_id = $1`, [r.venta?.id],
    )
    expect(rows[0].cubre).toBe('ARS')
  })

  // Mismo criterio que el medio y la moneda: contra lista blanca, para que un
  // enum inventado vuelva como error de dominio y no como un 500 de Prisma.
  it('un `cubre` inventado vuelve como error, no como 500', async () => {
    estado.cookie = cookieEmpleado
    const datos = formulario({ clave: `cubre-roto-${Date.now()}` })
    datos.set('pagos', JSON.stringify([
      { medio: 'EFECTIVO', moneda: 'ARS', cubre: 'EUR', base: precioArticulo, cotizacion: '1' },
    ]))
    const r = await cobrar(INICIAL, datos)
    expect(r.error).toMatch(/moneda desconocida: EUR/)
  })

  it('los pagos que no cierran vuelven como error entendible', async () => {
    estado.cookie = cookieEmpleado
    const datos = formulario({ clave: `nocierra-${Date.now()}` })
    datos.set('pagos', JSON.stringify([
      { medio: 'EFECTIVO', moneda: 'ARS', base: '1', cotizacion: '1' },
    ]))
    const r = await cobrar(INICIAL, datos)
    // Task 3 (2026-08-29) partió el mensaje en dos invariantes, uno por
    // moneda: "los pagos EN PESOS suman…" y no "los pagos suman…" a secas.
    expect(r.error).toMatch(/pagos en pesos suman/)
  })

  it('cobrar pasa el unidadId al motor', async () => {
    estado.cookie = cookieEmpleado
    const u = await crearUnidadLibre()
    const r = await cobrar(INICIAL, datosConUnidad(u.id, `unidad-${crypto.randomUUID()}`))
    expect(r.error).toBeNull()
    expect((await leerUnidad(u.id)).ventaId).toBe(r.venta!.id)
  })

  // Mismo guard que el articuloId: desde la pantalla no llega otra cosa —los
  // ids salen del buscador o del selector de unidad—, pero un POST armado a
  // mano sí, y Prisma lo rechazaría con un código que `traducir` relanzaría
  // como 500.
  it('un unidadId que no es uuid da error de dominio y no un 500', async () => {
    estado.cookie = cookieEmpleado
    const datos = formulario({ clave: `unidad-uuid-${Date.now()}` })
    datos.set('items', JSON.stringify([{ articuloId, cantidad: '1', unidadId: 'pepe' }]))
    const r = await cobrar(INICIAL, datos)
    expect(r.error).toContain('equipo')
  })

  // El caso de la segunda caja: `UNIDAD_NO_DISPONIBLE` ya viaja como
  // `ErrorDeVenta`, y `traducir` lo muestra tal cual — este test fija que el
  // cartel del mostrador diga lo que pasó, no sólo que haya un error.
  it('si otra caja se llevó la unidad, el cartel dice qué pasó', async () => {
    const u = await crearUnidadLibre()
    await venderLaUnidad(u.id) // la primera caja cobra
    estado.cookie = cookieEmpleado
    const r = await cobrar(INICIAL, datosConUnidad(u.id, `segunda-caja-${crypto.randomUUID()}`))
    expect(r.error).toContain('se acaba de vender')
  })

  // Ciclo de cargar costo: el bloqueo de la venta sin costo se sacó antes del
  // primer deploy (docs/contexto/proximos-pasos.md). Desde el mostrador, un
  // carrito con un producto sin costo cobra como siempre, y el ítem sin costo
  // queda con `costo_unitario` NULL al lado del que sí lo tiene.
  it('un carrito con un producto sin costo cobra, y su ítem queda sin costo', async () => {
    const sinCosto = await owner.query(
      `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, 'Templado sin costo', 'PRODUCTO', 500.00, 10, now(), now())
       RETURNING id`,
      [estado.tenantId, `SINC-${crypto.randomUUID().slice(0, 8)}`],
    )
    const datos = formulario({ clave: `sin-costo-${crypto.randomUUID()}` })
    datos.set('items', JSON.stringify([
      { articuloId, cantidad: '1' },
      { articuloId: sinCosto.rows[0].id, cantidad: '1' },
    ]))
    datos.set('pagos', JSON.stringify([
      { medio: 'EFECTIVO', moneda: 'ARS', base: '1500', cotizacion: '1' },
    ]))
    estado.cookie = cookieEmpleado

    const r = await cobrar(INICIAL, datos)

    expect(r.error).toBeNull()
    expect(r.venta).not.toBeNull()
    const { rows } = await owner.query(
      `SELECT articulo_id, costo_unitario FROM venta_items WHERE venta_id = $1`, [r.venta!.id],
    )
    const costoDe = (id: string) => rows.find((f) => f.articulo_id === id)?.costo_unitario
    expect(costoDe(articuloId)).toBe('600.00')
    expect(costoDe(sinCosto.rows[0].id)).toBeNull()
  })

  // El caso que cubre el hueco de que `EntradaCrearVenta.detalle` sea opcional:
  // si `cobrar` dejara de pasarlo, `tsc` no diría nada y el dato desaparecería
  // en silencio. Va del FormData a la fila, sin escalas.
  it('el detalle del formulario llega a la fila de la venta', async () => {
    estado.cookie = cookieEmpleado
    const datos = formulario({ clave: `detalle-${crypto.randomUUID()}` })
    datos.set('detalle', '  Lo retira el hermano el jueves  ')

    const r = await cobrar(INICIAL, datos)
    expect(r.error).toBeNull()
    expect(r.venta).not.toBeNull()

    const f = await owner.query(`SELECT detalle FROM ventas WHERE id = $1`, [r.venta!.id])
    expect(f.rows[0].detalle).toBe('Lo retira el hermano el jueves')
  })

  // El camino por defecto del mostrador: nadie escribe nada y el campo ni
  // siquiera viaja. Tiene que dar exactamente lo mismo que antes de este ciclo.
  it('sin el campo, la venta queda sin detalle', async () => {
    estado.cookie = cookieEmpleado
    const r = await cobrar(INICIAL, formulario({ clave: `sin-detalle-${crypto.randomUUID()}` }))
    expect(r.error).toBeNull()

    const f = await owner.query(`SELECT detalle FROM ventas WHERE id = $1`, [r.venta!.id])
    expect(f.rows[0].detalle).toBeNull()
  })
})

// Task 7 del ciclo "unidades sin identificar": el IMEI se puede capturar en el
// momento de vender, y es OPCIONAL — quien cobra sin la caja en la mano no
// tiene que frenar la venta por eso.
describe('cobrar con el IMEI capturado al vender', () => {
  function datosConCaptura(unidadId: string, imeiCapturado: unknown, clave: string): FormData {
    const datos = new FormData()
    datos.set(
      'items',
      JSON.stringify([{ articuloId: articuloSerieId, cantidad: '1', unidadId, imeiCapturado }]),
    )
    datos.set('pagos', JSON.stringify([
      { medio: 'EFECTIVO', moneda: 'ARS', base: precioArticuloSerie, cotizacion: '1' },
    ]))
    datos.set('clave', clave)
    return datos
  }

  it('cobrar pasa el imeiCapturado al motor y la unidad queda identificada', async () => {
    estado.cookie = cookieEmpleado
    const u = await crearUnidadLibreSinImei()
    const imei = `imei-capturado-${crypto.randomUUID()}`
    const r = await cobrar(INICIAL, datosConCaptura(u.id, imei, `captura-${crypto.randomUUID()}`))
    expect(r.error).toBeNull()

    // Las DOS mitades: se la llevó esta venta Y quedó con el número. Sin la
    // segunda, el caso pasaría igual con el campo perdido en el camino.
    const guardada = await leerUnidad(u.id)
    expect(guardada.ventaId).toBe(r.venta!.id)
    expect(guardada.imei).toBe(imei)
  })

  it('sin escanear nada, la venta sale igual y la unidad queda sin IMEI', async () => {
    // El camino POR DEFECTO del ciclo, y el que no puede frenarse: el equipo
    // sale del stock aunque nadie haya tenido la caja a mano.
    estado.cookie = cookieEmpleado
    const u = await crearUnidadLibreSinImei()
    const r = await cobrar(INICIAL, datosConUnidad(u.id, `sin-captura-${crypto.randomUUID()}`))
    expect(r.error).toBeNull()

    const guardada = await leerUnidad(u.id)
    expect(guardada.ventaId).toBe(r.venta!.id)
    expect(guardada.imei).toBeNull()
  })

  it('un imeiCapturado en blanco vale lo mismo que no mandarlo', async () => {
    // Un `<input>` vacío manda la cadena vacía, no ausencia: si eso fuera un
    // error, el camino normal —cobrar sin escanear— sería el que falla.
    estado.cookie = cookieEmpleado
    const u = await crearUnidadLibreSinImei()
    const r = await cobrar(INICIAL, datosConCaptura(u.id, '   ', `blanco-${crypto.randomUUID()}`))
    expect(r.error).toBeNull()
    expect((await leerUnidad(u.id)).imei).toBeNull()
  })

  // Mismo criterio que el guard del unidadId, con otra forma: acá no hay
  // `esUuid` que valga —el IMEI es texto libre a propósito, para que sirva de
  // número de serie de una notebook—, pero `String({})` es "[object Object]",
  // que el motor aceptaría y grabaría como el número de serie de un equipo
  // real. Sale como cartel del mostrador, no como IMEI inventado ni como 500.
  it('un imeiCapturado que no es texto da error de dominio y no un IMEI inventado', async () => {
    estado.cookie = cookieEmpleado
    const u = await crearUnidadLibreSinImei()
    const r = await cobrar(
      INICIAL,
      datosConCaptura(u.id, { a: 1 }, `basura-${crypto.randomUUID()}`),
    )
    expect(r.error).not.toBeNull()

    const guardada = await leerUnidad(u.id)
    expect(guardada.imei).toBeNull()
    expect(guardada.ventaId).toBeNull()
  })
})

describe('buscarArticulos', () => {
  it('no devuelve nada sin sesión', async () => {
    estado.cookie = ''
    await expect(buscarArticulos('rem')).rejects.toThrow('REDIRECT')
  })

  it('con sesión, encuentra lo del propio tenant', async () => {
    estado.cookie = cookieEmpleado
    const r = await buscarArticulos('VEN-1')
    expect(r.map((a) => a.sku)).toContain('VEN-1')
  })
})

describe('unidadesDeArticulo', () => {
  it('no devuelve nada sin sesión', async () => {
    estado.cookie = ''
    await expect(unidadesDeArticulo(articuloSerieId)).rejects.toThrow('REDIRECT')
  })

  it('con sesión, trae las unidades libres de ese artículo', async () => {
    estado.cookie = cookieEmpleado
    const u = await crearUnidadLibre()
    const r = await unidadesDeArticulo(articuloSerieId)
    expect(r.map((x) => x.id)).toContain(u.id)
  })
})

// El ciclo de la solapa Clientes: el campo "Cliente" del cobro, del FormData a
// la fila. Los dos campos vacíos son el caso de casi toda venta y tienen que
// dar exactamente lo de antes.
describe('cobrar con cliente', () => {
  async function clienteDeLaVenta(ventaId: string) {
    const f = await owner.query(
      `SELECT c.id, c.nombre, c.telefono, c.acepta_ofertas FROM ventas v LEFT JOIN clientes c ON c.id = v.cliente_id WHERE v.id = $1`,
      [ventaId],
    )
    return f.rows[0]
  }

  it('con los dos campos vacíos la venta sale a consumidor final, como siempre', async () => {
    estado.cookie = cookieEmpleado
    const datos = formulario({ clave: `sin-cliente-${crypto.randomUUID()}` })
    datos.set('clienteId', '')
    datos.set('clienteNuevo', '')
    const r = await cobrar(INICIAL, datos)
    expect(r.error).toBeNull()
    expect((await clienteDeLaVenta(r.venta!.id)).id).toBeNull()
  })

  it('un cliente nuevo del FormData nace con la venta, con su consentimiento', async () => {
    estado.cookie = cookieEmpleado
    const telefono = `11${String(Date.now()).slice(-8)}`
    const datos = formulario({ clave: `cliente-nuevo-${crypto.randomUUID()}` })
    datos.set('clienteNuevo', JSON.stringify({ nombre: 'Lucía del mostrador', telefono, aceptaOfertas: true }))
    const r = await cobrar(INICIAL, datos)
    expect(r.error).toBeNull()
    expect(await clienteDeLaVenta(r.venta!.id)).toMatchObject({
      nombre: 'Lucía del mostrador', telefono, acepta_ofertas: true,
    })
  })

  it('el consentimiento sólo es sí con un true de verdad', async () => {
    estado.cookie = cookieEmpleado
    const datos = formulario({ clave: `cliente-texto-${crypto.randomUUID()}` })
    datos.set('clienteNuevo', JSON.stringify({ nombre: 'Consentimiento en texto', telefono: '', aceptaOfertas: 'true' }))
    const r = await cobrar(INICIAL, datos)
    expect(r.error).toBeNull()
    expect((await clienteDeLaVenta(r.venta!.id)).acepta_ofertas).toBe(false)
  })

  it('un cliente elegido queda en la venta', async () => {
    estado.cookie = cookieEmpleado
    const c = await owner.query(
      `INSERT INTO clientes (id, tenant_id, nombre, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'Ya cargado', now(), now()) RETURNING id`,
      [estado.tenantId],
    )
    const datos = formulario({ clave: `cliente-elegido-${crypto.randomUUID()}` })
    datos.set('clienteId', c.rows[0].id)
    const r = await cobrar(INICIAL, datos)
    expect(r.error).toBeNull()
    expect((await clienteDeLaVenta(r.venta!.id)).id).toBe(c.rows[0].id)
  })

  it('un teléfono repetido vuelve como cartel y no cobra', async () => {
    estado.cookie = cookieEmpleado
    const telefono = `11${String(Date.now() + 7).slice(-8)}`
    await owner.query(
      `INSERT INTO clientes (id, tenant_id, nombre, telefono, telefono_clave, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, 'Dueño del número', $2, $2, now(), now())`,
      [estado.tenantId, telefono],
    )
    const clave = `cliente-repetido-${crypto.randomUUID()}`
    const datos = formulario({ clave })
    datos.set('clienteNuevo', JSON.stringify({ nombre: 'Otro', telefono, aceptaOfertas: false }))
    const r = await cobrar(INICIAL, datos)
    expect(r.venta).toBeNull()
    expect(r.error).toMatch(/Dueño del número/)
    const v = await owner.query(`SELECT count(*)::int AS n FROM ventas WHERE clave_idempotencia = $1`, [clave])
    expect(v.rows[0].n).toBe(0)
  })

  it('un clienteId que no es uuid, o un cliente nuevo ilegible, vuelven como cartel y no como 500', async () => {
    estado.cookie = cookieEmpleado
    const a = formulario({ clave: `cliente-roto-${crypto.randomUUID()}` })
    a.set('clienteId', 'no-es-un-uuid')
    expect((await cobrar(INICIAL, a)).error).toMatch(/no existe/)
    const b = formulario({ clave: `cliente-roto-${crypto.randomUUID()}` })
    b.set('clienteNuevo', '{ esto no es json')
    expect((await cobrar(INICIAL, b)).error).toMatch(/No se entendió/)
  })
})

describe('cobrar y facturar', () => {
  const AUTORIZADA = {
    tipo: 'AUTORIZADO' as const,
    numero: 12,
    cae: '75123456789012',
    caeVencimiento: '2026-12-24',
    qr: 'https://www.afip.gob.ar/fe/qr/?p=xyz',
  }

  type Emitir = import('@/lib/facturacion/puerto').PuertoArca['emitir']
  let emitir: ReturnType<typeof vi.fn<Emitir>>

  function arcaDoble(alEmitir?: () => Promise<void>) {
    emitir = vi.fn<Emitir>(async () => {
      await alEmitir?.()
      return AUTORIZADA
    })
    estado.arca = {
      ultimoAutorizado: vi.fn(async () => 0),
      previsualizar: vi.fn(({ entrada }: { entrada: { fecha: string; totalCentavos: number } }) => ({
        clase: 'C',
        tipoComprobante: 11,
        fecha: entrada.fecha,
        totalCentavos: entrada.totalCentavos,
      })),
      emitir,
      conciliar: vi.fn(async () => {
        throw new Error('este test no concilia')
      }),
    }
  }

  function facturando(clave: string, extra: Record<string, string> = {}): FormData {
    const d = formulario({ clave })
    d.set('facturar', '1')
    for (const [k, v] of Object.entries(extra)) d.set(k, v)
    return d
  }

  beforeAll(async () => {
    await owner.query(
      `INSERT INTO configuraciones_fiscales
         (id, tenant_id, cuit, condicion, punto_de_venta, estado, verificada_en, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, '20123456786', 'MONOTRIBUTO', 3, 'VERIFICADA', now(), now(), now())`,
      [estado.tenantId],
    )
  })

  afterAll(async () => {
    await owner.query(`DELETE FROM comprobantes_fiscales WHERE tenant_id = $1`, [estado.tenantId])
    await owner.query(`DELETE FROM configuraciones_fiscales WHERE tenant_id = $1`, [estado.tenantId])
  })

  beforeEach(() => {
    estado.cookie = cookieEmpleado
    estado.disponible = { disponible: true, condicionEmisor: 'MONOTRIBUTO' }
    arcaDoble()
  })

  it('cobrar sin facturar no llama a ARCA', async () => {
    const r = await cobrar(INICIAL, formulario({ clave: `sf-${crypto.randomUUID()}` }))
    expect(r.error).toBeNull()
    expect(r.venta).not.toBeNull()
    expect(r.factura).toBeNull()
    expect(r.avisoFactura).toBeNull()
    expect(emitir).not.toHaveBeenCalled()
  })

  it('cobrar con facturar emite después de crear la venta', async () => {
    let ventaVistaAlEmitir = 0
    arcaDoble(async () => {
      const { rows } = await owner.query(
        `SELECT count(*)::int AS n
           FROM comprobantes_fiscales c JOIN ventas v ON v.id = c.venta_id
          WHERE c.tenant_id = $1 AND c.estado = 'PENDIENTE'`,
        [estado.tenantId],
      )
      ventaVistaAlEmitir = rows[0].n
    })
    const clave = `cf-${crypto.randomUUID()}`
    const r = await cobrar(INICIAL, facturando(clave))
    expect(r.error).toBeNull()
    expect(r.avisoFactura).toBeNull()
    expect(r.factura).toMatchObject({ estado: 'AUTORIZADO' })
    expect(emitir).toHaveBeenCalledTimes(1)
    expect(ventaVistaAlEmitir).toBe(1)
  })

  it('si ARCA falla, la venta se cobra igual', async () => {
    emitir.mockRejectedValueOnce(new Error('ARCA no contesta'))
    const r = await cobrar(INICIAL, facturando(`falla-${crypto.randomUUID()}`))
    expect(r.error).toBeNull()
    expect(r.venta).not.toBeNull()
    expect(r.factura).toMatchObject({ estado: 'PENDIENTE' })
  })

  it('facturar sin facturación disponible se ignora', async () => {
    estado.disponible = { disponible: false }
    const r = await cobrar(INICIAL, facturando(`nd-${crypto.randomUUID()}`))
    expect(r.error).toBeNull()
    expect(r.venta).not.toBeNull()
    expect(r.factura).toBeNull()
    expect(r.avisoFactura).toBe('La facturación no está disponible para este local.')
    expect(emitir).not.toHaveBeenCalled()
  })

  it('un error de la facturación que no es fiscal va al aviso, nunca a error', async () => {
    // Sin configuración fiscal real: ErrorFiscal SIN_CONFIGURAR, antes de la fila.
    await owner.query(`UPDATE configuraciones_fiscales SET estado = 'SIN_VERIFICAR' WHERE tenant_id = $1`, [estado.tenantId])
    try {
      const r = await cobrar(INICIAL, facturando(`sv-${crypto.randomUUID()}`))
      expect(r.error).toBeNull()
      expect(r.venta).not.toBeNull()
      expect(r.factura).toBeNull()
      expect(r.avisoFactura).toEqual(expect.any(String))
      expect(r.avisoFactura).not.toBe('')
    } finally {
      await owner.query(`UPDATE configuraciones_fiscales SET estado = 'VERIFICADA' WHERE tenant_id = $1`, [estado.tenantId])
    }
  })

  it('cobrar dos veces con la misma clave factura una sola vez', async () => {
    const clave = `dos-${crypto.randomUUID()}`
    const a = await cobrar(INICIAL, facturando(clave))
    const b = await cobrar(INICIAL, facturando(clave))
    expect(b.venta?.id).toBe(a.venta?.id)
    const { rows } = await owner.query(
      `SELECT count(*)::int AS n FROM comprobantes_fiscales WHERE venta_id = $1`,
      [a.venta!.id],
    )
    expect(rows[0].n).toBe(1)
  })

  it('un documento de 11 dígitos va como CUIT y uno de 8 como DNI', async () => {
    const conCuit = await cobrar(
      INICIAL,
      facturando(`cuit-${crypto.randomUUID()}`, {
        receptor_condicion: 'RESPONSABLE_INSCRIPTO',
        receptor_documento: '30-71234567-1',
      }),
    )
    expect(conCuit.factura).not.toBeNull()
    expect(emitir.mock.calls[0][0].entrada.receptor).toMatchObject({ cuit: '30712345671' })

    arcaDoble()
    const conDni = await cobrar(
      INICIAL,
      facturando(`dni-${crypto.randomUUID()}`, {
        receptor_condicion: 'CONSUMIDOR_FINAL',
        receptor_documento: '12.345.678',
      }),
    )
    expect(conDni.factura).not.toBeNull()
    expect(emitir.mock.calls[0][0].entrada.receptor).toMatchObject({ dni: '12345678' })
  })

  // M5 de la review final: `OTRO` lleva el mensaje técnico de la librería
  // (puede traer datos del receptor). Al aviso va un texto fijo; los demás
  // códigos, pensados para la persona, siguen saliendo tal cual.
  it('un error de input OTRO va al aviso con un texto fijo, no con el de la librería', async () => {
    const arca = estado.arca as { previsualizar: ReturnType<typeof vi.fn> }
    const { ErrorDeInputFiscal } = await import('@/lib/facturacion/puerto')
    arca.previsualizar.mockImplementation(() => {
      throw new ErrorDeInputFiscal('OTRO', 'to.cuit 30712345671 no coincide con el documento')
    })
    const r = await cobrar(INICIAL, facturando(`otro-${crypto.randomUUID()}`))
    expect(r.error).toBeNull()
    expect(r.venta).not.toBeNull()
    expect(r.avisoFactura).toBe('No pudimos armar la factura con estos datos.')

    arcaDoble()
    ;(estado.arca as { previsualizar: ReturnType<typeof vi.fn> }).previsualizar.mockImplementation(() => {
      throw new ErrorDeInputFiscal('FALTA_IDENTIFICAR', 'Cargá su DNI o CUIT.')
    })
    const r2 = await cobrar(INICIAL, facturando(`fi-${crypto.randomUUID()}`))
    expect(r2.avisoFactura).toBe('Cargá su DNI o CUIT.')
  })

  it('un documento que no es ni CUIT ni DNI va al aviso y la venta se cobra', async () => {
    const r = await cobrar(INICIAL, facturando(`doc-${crypto.randomUUID()}`, { receptor_documento: '123' }))
    expect(r.error).toBeNull()
    expect(r.venta).not.toBeNull()
    expect(r.factura).toBeNull()
    expect(r.avisoFactura).toMatch(/CUIT|DNI/)
    expect(emitir).not.toHaveBeenCalled()
  })
})
