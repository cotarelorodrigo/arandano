import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import type { MockedFunction } from 'vitest'
import { readFileSync } from 'node:fs'
import { Client } from 'pg'
import { Prisma } from '@/generated/prisma/client'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { crearTenant } from '@/test/datos'
import { ErrorDeVenta } from '@/lib/ventas/errores'
import type { Permiso } from '@/lib/permisos/catalogo'
import type { PuertoArca } from '@/lib/facturacion/puerto'
import { arcaDeMentira } from '@/test/arca-de-mentira'

const FUENTE = readFileSync(new URL('./acciones.ts', import.meta.url), 'utf8')

const estado = vi.hoisted(() => ({ tenantId: '', subdominio: '', cookie: '' }))

vi.mock('@/lib/tenant/desde-request', () => ({
  tenantDelRequest: async () => ({
    tipo: 'tenant',
    tenant: { id: estado.tenantId, nombre: 'Ventas acciones test', estado: 'TRIAL', accesoHasta: null, planId: null, acceso: 'normal' },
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

// Para `corregirPagos`, más abajo: `exigirSesion` y `permisosDe` se espían
// (autospy) en vez de reemplazarse del todo. Por default una spy LLAMA A LA
// IMPLEMENTACIÓN REAL, así que `anular`/`guardarDetalle` de arriba —que
// dependen del login real vía cookie— siguen exactamente igual; sólo el
// describe de `corregirPagos`, al final del archivo, les configura un valor
// de retorno propio.
vi.mock('@/lib/auth/sesion', { spy: true })
vi.mock('@/lib/permisos/consultar', { spy: true })

// El motor de la corrección, en cambio, se reemplaza ENTERO: a diferencia de
// `anular`/`guardarDetalle`, el describe de `corregirPagos` prueba sólo el
// CONTRATO de la action —el guard, la traducción de errores—, no el motor,
// que ya tiene su propio test contra la base en la Task 5
// (lib/ventas/editar.test.ts).
const reemplazarPagosMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/ventas/editar', () => ({ reemplazarPagos: reemplazarPagosMock }))

// Facturar desde el detalle (plan 2 de ARCA, Task 7): el ARCA de mentira de
// test/arca-de-mentira.ts, y un plan que incluye ARCA — lo que el plan decide
// ya lo prueba lib/planes. El motor se espía (implementación real) para
// afirmar que un id mal formado no llega a él.
const fiscal = vi.hoisted(() => ({ arca: null as PuertoArca | null }))
vi.mock('@/lib/facturacion/arca', () => ({ puertoArca: () => fiscal.arca }))
vi.mock('@/lib/planes/del-request', () => ({ funcionesDelRequest: async () => ({ tiene: () => true }) }))
vi.mock('@/lib/facturacion/comprobantes', { spy: true })

let anular: typeof import('./acciones').anular
let facturarDesdeDetalle: typeof import('./acciones').facturarDesdeDetalle
let reintentarFactura: typeof import('./acciones').reintentarFactura
let reintentarMock: MockedFunction<typeof import('@/lib/facturacion/comprobantes').reintentarComprobante>
let facturarMock: MockedFunction<typeof import('@/lib/facturacion/comprobantes').facturarVenta>
let guardarDetalle: typeof import('./acciones').guardarDetalle
let corregirPagos: typeof import('./acciones').corregirPagos
let asignarCliente: typeof import('./acciones').asignarCliente
let authParaTenant: typeof import('@/lib/auth/para-tenant').authParaTenant
let origenDelRequest: typeof import('@/lib/auth/origen').origenDelRequest
// Las dos spies de `corregirPagos`. Se resuelven acá y no con un import
// estático de `@/lib/auth/sesion`/`@/lib/permisos/consultar` arriba del
// archivo por la misma razón que `anular`/`guardarDetalle`: esos módulos
// arrastran `lib/db.ts`, que arma su Pool leyendo `DATABASE_URL` al
// importarse, y esa variable recién se fija acá abajo.
let sesionMock: MockedFunction<typeof import('@/lib/auth/sesion').exigirSesion>
let permisosMock: MockedFunction<typeof import('@/lib/permisos/consultar').permisosDe>

// Propio del test y no importado de acciones.ts: ese archivo es 'use server' y
// sólo puede exportar funciones async.
const INICIAL = { error: null, aviso: null }

const CLAVE = 'clave-mas-que-de-sobra'
const MAIL_EMPLEADO = 'empleado-ventas@ejemplo.test'
const MAIL_DUENO = 'duenia-ventas@ejemplo.test'

let owner: Client
let duenioId: string
let articuloId: string
let ventaId: string
let ventaAjena: string
let cookieEmpleado: string
let cookieDuenio: string

beforeAll(async () => {
  // lib/auth/para-tenant.ts arrastra lib/db.ts, que arma su Pool leyendo
  // DATABASE_URL al importarse; DOMINIO_BASE lo necesita origenDelRequest.
  process.env.DATABASE_URL = urlApp()
  process.env.DOMINIO_BASE = 'arandano.test'

  ;({ anular, guardarDetalle, corregirPagos, asignarCliente, facturarDesdeDetalle, reintentarFactura } =
    await import('./acciones'))
  const motor = await import('@/lib/facturacion/comprobantes')
  reintentarMock = vi.mocked(motor.reintentarComprobante)
  facturarMock = vi.mocked(motor.facturarVenta)
  ;({ authParaTenant } = await import('@/lib/auth/para-tenant'))
  ;({ origenDelRequest } = await import('@/lib/auth/origen'))
  sesionMock = vi.mocked((await import('@/lib/auth/sesion')).exigirSesion)
  permisosMock = vi.mocked((await import('@/lib/permisos/consultar')).permisosDe)
  const administrar = await import('@/lib/usuarios/administrar')
  const { crearVenta } = await import('@/lib/ventas/crear')

  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()

  const subdominio = `ventas-acciones-${Date.now()}`
  estado.tenantId = await crearTenant(owner, subdominio)
  estado.subdominio = subdominio

  const origen = await origenDelRequest(subdominio)
  const empleado = await administrar.crearEmpleado({
    limiteDeUsuarios: null,
    tenantId: estado.tenantId, origen, nombre: 'Un empleado',
    email: MAIL_EMPLEADO, clave: CLAVE, rol: 'EMPLEADO',
  })
  const duenio = await administrar.crearEmpleado({
    limiteDeUsuarios: null,
    tenantId: estado.tenantId, origen, nombre: 'La dueña',
    email: MAIL_DUENO, clave: CLAVE, rol: 'DUENO',
  })
  duenioId = duenio.id

  const a = await owner.query(
    `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'VEN-1', 'Artículo de prueba', 'PRODUCTO', 1000.00, 10, now(), now())
     RETURNING id`,
    [estado.tenantId],
  )
  articuloId = a.rows[0].id
  await conCosto(articuloId, empleado.id)

  // Un segundo tenant con una venta suya, para el caso de aislamiento. La venta
  // va por SQL crudo y no por `crearVenta`: no hace falta que tenga
  // movimientos ni que cierre contra nada, sólo existir para que el `update`
  // tenga a qué NO llegar.
  const otro = await crearTenant(owner, `ventas-acciones-ajeno-${Date.now()}`)
  const ua = await owner.query(
    `INSERT INTO users (id, tenant_id, nombre, email, rol, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, 'Dueño del otro', 'duenio@otro.test', 'DUENO', now(), now())
     RETURNING id`,
    [otro],
  )
  const va = await owner.query(
    `INSERT INTO ventas (id, tenant_id, numero, usuario_id, total, creado_en)
     VALUES (gen_random_uuid(), $1, 1, $2, 1000.00, now())
     RETURNING id`,
    [otro, ua.rows[0].id],
  )
  ventaAjena = va.rows[0].id

  // Una venta real vía el motor, no un INSERT a mano: es la única forma de que
  // `MovimientoStock` (motivo VENTA) exista para que `anularVenta` tenga algo
  // que compensar.
  const venta = await crearVenta({
    tenantId: estado.tenantId,
    usuarioId: empleado.id,
    items: [{ articuloId, cantidad: new Prisma.Decimal('2') }],
    // El monto tiene que cerrar EXACTO contra el total (2 * 1000 = 2000), o
    // `crearVenta` rechaza el pago con PAGOS_NO_CIERRAN y el test entero falla
    // por el motivo equivocado.
    pagos: [{
      medio: 'EFECTIVO', moneda: 'ARS',
      base: new Prisma.Decimal('2000'), cotizacion: new Prisma.Decimal('1'),
    }],
  })
  ventaId = venta.id

  cookieEmpleado = await cookieDe(MAIL_EMPLEADO)
  cookieDuenio = await cookieDe(MAIL_DUENO)
})

afterAll(async () => {
  await owner.end()
})

/**
 * El movimiento de costo (motivo COSTO, delta 0) de un artículo dado de alta
 * con SQL crudo: desde el ciclo de cargar costo, un PRODUCTO sin ningún costo
 * no se vende. Crudo como el alta del artículo, por el mismo `owner`.
 */
async function conCosto(articuloId: string, usuarioId: string): Promise<void> {
  await owner.query(
    `INSERT INTO movimientos_stock
       (id, tenant_id, articulo_id, delta, motivo, costo_unitario, moneda_costo, usuario_id, creado_en)
     VALUES (gen_random_uuid(), $1, $2, 0, 'COSTO', 600.00, 'ARS', $3, now())`,
    [estado.tenantId, articuloId, usuarioId],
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

/**
 * Una venta cobrada propia de cada caso, sobre un artículo propio.
 *
 * No se reusa la `ventaId` del `beforeAll`: el describe de `anular` la anula, y
 * un caso que dependa de haber corrido antes o después de ése no prueba lo que
 * dice probar. Artículo nuevo por llamada para no competir por el stock del
 * que usan los otros casos.
 */
async function unaVentaCobrada(): Promise<string> {
  const { crearVenta } = await import('@/lib/ventas/crear')
  const a = await owner.query(
    `INSERT INTO articulos (id, tenant_id, sku, nombre, tipo, precio, stock, creado_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, $2, 'Artículo del detalle', 'PRODUCTO', 1000.00, 5, now(), now())
     RETURNING id`,
    [estado.tenantId, `DET-${crypto.randomUUID().slice(0, 8)}`],
  )
  await conCosto(a.rows[0].id, duenioId)
  const v = await crearVenta({
    tenantId: estado.tenantId,
    usuarioId: duenioId,
    items: [{ articuloId: a.rows[0].id, cantidad: new Prisma.Decimal('1') }],
    pagos: [{
      medio: 'EFECTIVO', moneda: 'ARS',
      base: new Prisma.Decimal('1000'), cotizacion: new Prisma.Decimal('1'),
    }],
  })
  return v.id
}

/** El detalle tal como quedó en la base. */
async function detalleDe(ventaId: string): Promise<string | null> {
  const r = await owner.query(`SELECT detalle FROM ventas WHERE id = $1`, [ventaId])
  return r.rows[0].detalle
}

describe('anular', () => {
  it('un EMPLEADO no puede, aunque invoque la action directo', async () => {
    estado.cookie = cookieEmpleado
    const datos = new FormData()
    datos.set('ventaId', ventaId)
    await expect(anular(INICIAL, datos)).rejects.toThrow('FORBIDDEN')

    // Y no alcanza con que tire: la venta tiene que seguir viva.
    const { rows } = await owner.query(`SELECT anulada_en FROM ventas WHERE id = $1`, [ventaId])
    expect(rows[0].anulada_en).toBeNull()
  })

  it('un DUEÑO sí, y el stock vuelve', async () => {
    const antes = await owner.query(`SELECT stock FROM articulos WHERE id = $1`, [articuloId])
    estado.cookie = cookieDuenio
    const datos = new FormData()
    datos.set('ventaId', ventaId)
    const r = await anular(INICIAL, datos)
    expect(r.error).toBeNull()

    const marcada = await owner.query(`SELECT anulada_en, anulada_por_id FROM ventas WHERE id = $1`, [ventaId])
    expect(marcada.rows[0].anulada_en).not.toBeNull()
    expect(marcada.rows[0].anulada_por_id).toBe(duenioId)

    const despues = await owner.query(`SELECT stock FROM articulos WHERE id = $1`, [articuloId])
    expect(Number(despues.rows[0].stock)).toBeGreaterThan(Number(antes.rows[0].stock))
  })

  it('anular dos veces no devuelve el stock dos veces', async () => {
    // `anularVenta` ya es idempotente; esto fija que la action no lo rompa.
    estado.cookie = cookieDuenio
    const datos = new FormData()
    datos.set('ventaId', ventaId)
    const antes = await owner.query(`SELECT stock FROM articulos WHERE id = $1`, [articuloId])
    await anular(INICIAL, datos)
    const despues = await owner.query(`SELECT stock FROM articulos WHERE id = $1`, [articuloId])
    expect(despues.rows[0].stock).toBe(antes.rows[0].stock)
  })
})

describe('anular una venta', () => {
  // Anular devuelve el stock y borra plata cobrada del período: sigue siendo
  // peligroso, pero ahora es el dueño quien decide si lo delega, en vez de que
  // lo decida el código.
  it('exige VENTAS_ANULAR, no el rol', () => {
    const cuerpo = FUENTE.slice(FUENTE.indexOf('export async function anular'))
    expect(cuerpo).toContain("exigirPermiso('VENTAS_ANULAR')")
    expect(cuerpo).not.toContain('exigirDuenio()')
  })
})

describe('guardarDetalle', () => {
  it('guarda el detalle saneado sobre una venta ya cobrada', async () => {
    estado.cookie = cookieEmpleado
    const ventaId = await unaVentaCobrada()

    const r = await guardarDetalle({ ventaId, detalle: '  Retira Ana, martes de 10 a 12  ' })
    expect(r.error).toBeNull()
    expect(await detalleDe(ventaId)).toBe('Retira Ana, martes de 10 a 12')
  })

  // Un EMPLEADO también: no hay permiso propio, y el que atiende el mostrador
  // es justamente quien se entera de a quién hay que entregarle.
  it('un EMPLEADO puede, sin permiso propio', async () => {
    estado.cookie = cookieEmpleado
    const ventaId = await unaVentaCobrada()

    const r = await guardarDetalle({ ventaId, detalle: 'Pasa el martes' })
    expect(r.error).toBeNull()
    expect(await detalleDe(ventaId)).toBe('Pasa el martes')
  })

  // Vaciar tiene que BORRAR el dato, no dejar una cadena vacía: es la única
  // forma de volver al estado "acá no se anotó nada".
  it('vaciar el campo lo deja en NULL', async () => {
    estado.cookie = cookieEmpleado
    const ventaId = await unaVentaCobrada()
    await guardarDetalle({ ventaId, detalle: 'algo' })

    const r = await guardarDetalle({ ventaId, detalle: '   ' })
    expect(r.error).toBeNull()
    expect(await detalleDe(ventaId)).toBeNull()
  })

  it('corta en el tope en vez de rechazar', async () => {
    const { TOPE_DETALLE } = await import('@/lib/ventas/detalle')
    estado.cookie = cookieEmpleado
    const ventaId = await unaVentaCobrada()

    const r = await guardarDetalle({ ventaId, detalle: 'y'.repeat(TOPE_DETALLE + 100) })
    expect(r.error).toBeNull()
    expect(await detalleDe(ventaId)).toHaveLength(TOPE_DETALLE)
  })

  // Decisión explícita del ciclo: una venta anulada SÍ se puede detallar. Es el
  // caso que más lo necesita — es justamente aquella sobre la que alguien va a
  // querer dejar escrito qué pasó.
  it('funciona sobre una venta anulada', async () => {
    estado.cookie = cookieEmpleado
    const ventaId = await unaVentaCobrada()
    await owner.query(`UPDATE ventas SET anulada_en = now() WHERE id = $1`, [ventaId])

    const r = await guardarDetalle({
      ventaId,
      detalle: 'El cliente devolvió el equipo con la caja abierta',
    })
    expect(r.error).toBeNull()
    expect(await detalleDe(ventaId)).toBe('El cliente devolvió el equipo con la caja abierta')
  })

  // La venta de otro local no existe para esta sesión: RLS ya filtró, así que
  // el update no alcanza ninguna fila y la acción avisa en vez de romper.
  it('no toca la venta de otro tenant', async () => {
    estado.cookie = cookieEmpleado

    const r = await guardarDetalle({ ventaId: ventaAjena, detalle: 'no debería entrar' })
    expect(r.error).not.toBeNull()
    expect(await detalleDe(ventaAjena)).toBeNull()
  })

  // Un id inventado no puede salir como 500: sin este guard, Prisma rechaza el
  // uuid mal formado con un error que nadie traduce. Y tiene que dar el MISMO
  // mensaje que el de arriba — distinguirlos filtraría qué ids existen.
  it('un id que no es uuid avisa igual que uno ajeno, con el mismo mensaje', async () => {
    estado.cookie = cookieEmpleado

    const malFormado = await guardarDetalle({ ventaId: 'no-soy-un-uuid', detalle: 'x' })
    const ajena = await guardarDetalle({ ventaId: ventaAjena, detalle: 'x' })
    expect(malFormado.error).not.toBeNull()
    expect(malFormado.error).toBe(ajena.error)
  })

  // Sin sesión no se escribe nada: una server action es un endpoint que se
  // invoca sin pasar por ninguna pantalla.
  it('sin sesión, redirige y no escribe', async () => {
    estado.cookie = ''
    const ventaId = await unaVentaCobrada()

    await expect(guardarDetalle({ ventaId, detalle: 'x' })).rejects.toThrow('REDIRECT')
    expect(await detalleDe(ventaId)).toBeNull()
  })
})

// El ciclo de la solapa Clientes: el cliente de una venta ya cobrada se
// asigna, se cambia y se quita desde el detalle, con cualquier sesión — como
// el detalle de arriba, y por el mismo motivo: no mueve plata.
describe('asignarCliente', () => {
  async function clienteDe(id: string): Promise<string | null> {
    const r = await owner.query(`SELECT cliente_id FROM ventas WHERE id = $1`, [id])
    return r.rows[0].cliente_id
  }
  async function unCliente(nombre: string): Promise<string> {
    const r = await owner.query(
      `INSERT INTO clientes (id, tenant_id, nombre, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, now(), now()) RETURNING id`,
      [estado.tenantId, nombre],
    )
    return r.rows[0].id
  }

  it('un EMPLEADO asigna, cambia y quita el cliente', async () => {
    estado.cookie = cookieEmpleado
    const ventaId = await unaVentaCobrada()
    const a = await unCliente('Primera')
    expect((await asignarCliente({ ventaId, cliente: { tipo: 'existente', id: a } })).error).toBeNull()
    expect(await clienteDe(ventaId)).toBe(a)

    const r = await asignarCliente({
      ventaId, cliente: { tipo: 'nuevo', nombre: 'Nueva desde el detalle', telefono: '', aceptaOfertas: false },
    })
    expect(r.error).toBeNull()
    const nuevo = await clienteDe(ventaId)
    expect(nuevo).not.toBe(a)
    const fila = await owner.query(`SELECT nombre FROM clientes WHERE id = $1`, [nuevo])
    expect(fila.rows[0].nombre).toBe('Nueva desde el detalle')

    expect((await asignarCliente({ ventaId, cliente: null })).aviso).toMatch(/sin cliente/)
    expect(await clienteDe(ventaId)).toBeNull()
  })

  it('lo mal formado vuelve como aviso, no como 500, y no escribe', async () => {
    estado.cookie = cookieEmpleado
    const ventaId = await unaVentaCobrada()
    expect((await asignarCliente({ ventaId, cliente: { tipo: 'existente', id: 'no-uuid' } })).error).toMatch(/no existe/)
    expect((await asignarCliente({ ventaId, cliente: { tipo: 'inventado' } })).error).toMatch(/no existe/)
    expect((await asignarCliente({ ventaId: 'no-uuid', cliente: null })).error).toBe('Esa venta no existe.')
    expect(
      (await asignarCliente({ ventaId, cliente: { tipo: 'existente', id: crypto.randomUUID() } })).error,
    ).toBe('Ese cliente ya no existe. Buscalo de nuevo.')
    expect(
      (await asignarCliente({ ventaId, cliente: { tipo: 'nuevo', nombre: '  ', telefono: null } })).error,
    ).toMatch(/nombre/)
    expect(await clienteDe(ventaId)).toBeNull()
  })

  it('la venta de otro local es "no existe"', async () => {
    estado.cookie = cookieEmpleado
    expect((await asignarCliente({ ventaId: ventaAjena, cliente: null })).error).toBe('Esa venta no existe.')
  })

  it('sin sesión, redirige y no escribe', async () => {
    estado.cookie = ''
    const ventaId = await unaVentaCobrada()
    await expect(asignarCliente({ ventaId, cliente: null })).rejects.toThrow('REDIRECT')
  })
})

/**
 * `corregirPagos` prueba sólo el CONTRATO de la action: el guard, y que lo
 * que llega mal formado de afuera salga como aviso y no como 500. El motor
 * (`reemplazarPagos`) está mockeado —tiene su propio test contra la base en
 * `lib/ventas/editar.test.ts` (Task 5)— así que estos casos no tocan Postgres
 * y no comparten fixtures con `anular`/`guardarDetalle` de arriba.
 *
 * Va AL FINAL del archivo a propósito: `sesionMock`/`permisosMock` son spies
 * sobre `exigirSesion`/`permisosDe` que este describe configura con un valor
 * fijo, pisando (mientras dure el archivo) el comportamiento real del que
 * dependen los describes de arriba. Corriendo después de ellos, no hay nada
 * que puedan romper.
 */
describe('corregirPagos', () => {
  // Dos uuid cualesquiera: estos tests no tocan la base, así que no hace
  // falta que `TENANT`/`USUARIO`/`VENTA` existan de verdad.
  const TENANT = '01920000-0000-7000-8000-0000000000aa'
  const USUARIO = '01920000-0000-7000-8000-0000000000bb'
  const VENTA = '01920000-0000-7000-8000-000000000001'
  const UN_PAGO = [
    { medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS', base: '1000', cotizacion: '1', planId: null },
  ]
  // El mismo texto que `NO_EXISTE` en acciones.ts (no se puede importar: ese
  // archivo es 'use server' y sólo puede exportar funciones async). Una sola
  // constante acá, para no repetir el literal entre el caso del id mal
  // formado y el del id ajeno/inexistente — son el mismo mensaje a propósito.
  const NO_EXISTE = 'Esa venta no existe.'

  // Sólo el HISTORIAL de llamadas: los `mockResolvedValue` de `sesionMock` y
  // `permisosMock` se dejan vivir de un test al otro a propósito, igual que
  // en el brief — cada test que necesita otro permiso lo vuelve a fijar.
  beforeEach(() => {
    reemplazarPagosMock.mockClear()
  })

  it('sin VENTAS_EDITAR no llega al motor', async () => {
    sesionMock.mockResolvedValue({
      tenant: { id: TENANT, nombre: 'Local de prueba', estado: 'TRIAL', accesoHasta: null, planId: null, acceso: 'normal' },
      subdominio: 'local-de-prueba',
      usuario: { id: USUARIO, nombre: 'Un empleado', email: 'e@ejemplo.test', rol: 'EMPLEADO' },
    })
    permisosMock.mockResolvedValue(new Set<Permiso>())

    // `exigirPermiso` llama a `forbidden()` de next/navigation, que tira.
    await expect(corregirPagos({ ventaId: VENTA, pagos: UN_PAGO, nota: '' })).rejects.toThrow()
    expect(reemplazarPagosMock).not.toHaveBeenCalled()
  })

  it('con VENTAS_EDITAR llega al motor con los importes como Decimal', async () => {
    permisosMock.mockResolvedValue(new Set<Permiso>(['VENTAS_EDITAR']))
    reemplazarPagosMock.mockResolvedValueOnce(undefined)

    const r = await corregirPagos({ ventaId: VENTA, pagos: UN_PAGO, nota: '  era transferencia ' })

    expect(r.error).toBeNull()
    const arg = reemplazarPagosMock.mock.calls[0][0]
    expect(arg.pagos[0].base.toString()).toBe('1000')
    expect(arg.pagos[0].planId).toBeUndefined()
    // La nota viaja CRUDA: `reemplazarPagos` es quien la normaliza (trim,
    // tope, vacío → null). Normalizarla acá también sería la segunda
    // implementación de la misma regla.
    expect(arg.nota).toBe('  era transferencia ')
  })

  it('traduce un ErrorDeVenta a un aviso y no a un 500', async () => {
    permisosMock.mockResolvedValue(new Set<Permiso>(['VENTAS_EDITAR']))
    reemplazarPagosMock.mockRejectedValueOnce(
      new ErrorDeVenta('PAGOS_NO_CIERRAN', 'los pagos en pesos suman 900 y el total en pesos es 1000'),
    )

    const r = await corregirPagos({ ventaId: VENTA, pagos: UN_PAGO, nota: '' })

    expect(r.error).toContain('los pagos en pesos suman 900')
    expect(r.aviso).toBeNull()
  })

  it('un ventaId mal formado no llega a Prisma', async () => {
    permisosMock.mockResolvedValue(new Set<Permiso>(['VENTAS_EDITAR']))

    const r = await corregirPagos({ ventaId: 'no-es-uuid', pagos: UN_PAGO, nota: '' })

    expect(r.error).toBe(NO_EXISTE)
    expect(reemplazarPagosMock).not.toHaveBeenCalled()
  })

  // El camino que el guard de arriba NO frena: un uuid bien formado que
  // `reemplazarPagos` rechaza por `VENTA_INEXISTENTE` (ajeno, o inventado
  // pero con forma de uuid). Su mensaje real lleva el id y "no existe en
  // este tenant" —diagnóstico para el log del servidor—, y eso NO puede
  // salir por la action: le contaría el modelo de aislamiento a quien prueba
  // ids, y además, si no se tradujera, sería distinguible del caso de arriba
  // (id mal formado), que es justo lo que la constraint del brief prohíbe.
  // Los dos caminos tienen que dar el MISMO texto — comparado contra la
  // constante de este archivo, no contra un literal repetido.
  it('un ventaId ajeno/inexistente da el MISMO mensaje que uno mal formado, sin el uuid ni el detalle del tenant', async () => {
    permisosMock.mockResolvedValue(new Set<Permiso>(['VENTAS_EDITAR']))
    reemplazarPagosMock.mockRejectedValueOnce(
      new ErrorDeVenta('VENTA_INEXISTENTE', `la venta ${VENTA} no existe en este tenant`),
    )

    const ajenoOInexistente = await corregirPagos({ ventaId: VENTA, pagos: UN_PAGO, nota: '' })
    const malFormado = await corregirPagos({ ventaId: 'no-es-uuid', pagos: UN_PAGO, nota: '' })

    expect(ajenoOInexistente.error).toBe(NO_EXISTE)
    expect(ajenoOInexistente.error).toBe(malFormado.error)
  })

  it('un importe que no es un número sale como aviso, no como 500', async () => {
    permisosMock.mockResolvedValue(new Set<Permiso>(['VENTAS_EDITAR']))

    const r = await corregirPagos({
      ventaId: VENTA,
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS', base: 'mil', cotizacion: '1', planId: null }],
      nota: '',
    })

    expect(r.error).not.toBeNull()
    expect(reemplazarPagosMock).not.toHaveBeenCalled()
  })

  // Los casts a `MedioPago`/`Moneda` no validan nada por sí solos: sin este
  // guard, un enum inventado lo rechazaría Prisma recién adentro de
  // `reemplazarPagos`, con un `PrismaClientValidationError` sin `codigo` — un
  // 500. Mismo guard, mismo motivo, que ya usa `cobrar`
  // (app/(app)/vender/acciones.ts) para el mismo problema.
  it('un medio de pago inventado sale como aviso, no como 500', async () => {
    permisosMock.mockResolvedValue(new Set<Permiso>(['VENTAS_EDITAR']))

    const r = await corregirPagos({
      ventaId: VENTA,
      pagos: [{ medio: 'CRIPTO', moneda: 'ARS', cubre: 'ARS', base: '1000', cotizacion: '1', planId: null }],
      nota: '',
    })

    expect(r.error).not.toBeNull()
    expect(reemplazarPagosMock).not.toHaveBeenCalled()
  })

  it('una moneda inventada sale como aviso, no como 500', async () => {
    permisosMock.mockResolvedValue(new Set<Permiso>(['VENTAS_EDITAR']))

    const r = await corregirPagos({
      ventaId: VENTA,
      pagos: [{ medio: 'EFECTIVO', moneda: 'YENES', cubre: 'ARS', base: '1000', cotizacion: '1', planId: null }],
      nota: '',
    })

    expect(r.error).not.toBeNull()
    expect(reemplazarPagosMock).not.toHaveBeenCalled()
  })

  it('un "cubre" inventado sale como aviso, no como 500', async () => {
    permisosMock.mockResolvedValue(new Set<Permiso>(['VENTAS_EDITAR']))

    const r = await corregirPagos({
      ventaId: VENTA,
      pagos: [{ medio: 'EFECTIVO', moneda: 'ARS', cubre: 'YENES', base: '1000', cotizacion: '1', planId: null }],
      nota: '',
    })

    expect(r.error).not.toBeNull()
    expect(reemplazarPagosMock).not.toHaveBeenCalled()
  })

  // `planId` viaja como string suelta y no como uuid tipado: un `planId`
  // mal formado llegaría intacto hasta el `findMany({ where: { id: { in:
  // [...] } } })` de `resolverPagosConRecargo` (lib/ventas/pagos.ts) y
  // Prisma lo rechazaría ahí con un error sin `codigo` — el mismo riesgo que
  // ya blindan `ventaId` y el resto de esta action. Mismo guard que usa
  // `cobrar` para el mismo campo.
  it('un planId mal formado sale como aviso, no como 500', async () => {
    permisosMock.mockResolvedValue(new Set<Permiso>(['VENTAS_EDITAR']))

    const r = await corregirPagos({
      ventaId: VENTA,
      pagos: [
        { medio: 'EFECTIVO', moneda: 'ARS', cubre: 'ARS', base: '1000', cotizacion: '1', planId: 'no-es-uuid' },
      ],
      nota: '',
    })

    expect(r.error).not.toBeNull()
    expect(reemplazarPagosMock).not.toHaveBeenCalled()
  })
})

describe('facturar y reintentar desde el detalle', () => {
  // El mismo texto que `NO_EXISTE` de acciones.ts (no se puede importar: ese
  // archivo es 'use server').
  const NO_EXISTE = 'Esa venta no existe.'
  let comprobanteAjeno: string
  let comprobantePropio: string

  function form(campos: Record<string, string>): FormData {
    const f = new FormData()
    for (const [k, v] of Object.entries(campos)) f.set(k, v)
    return f
  }

  beforeAll(async () => {
    // Un comprobante de OTRO local, sobre una venta de ese local.
    const otro = await owner.query(`SELECT tenant_id, usuario_id FROM ventas WHERE id = $1`, [ventaAjena])
    const ca = await owner.query(
      `INSERT INTO comprobantes (id, tenant_id, venta_id, tipo, estado, cuit_emisor, punto_de_venta,
          fecha, importe, receptor_condicion, pedido, pedido_por_id, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, 'FACTURA', 'PENDIENTE', '20123456786', 1,
          current_date, 1000, 'CONSUMIDOR_FINAL', '{}'::jsonb, $3, now())
       RETURNING id`,
      [otro.rows[0].tenant_id, ventaAjena, otro.rows[0].usuario_id],
    )
    comprobanteAjeno = ca.rows[0].id
    const cp = await owner.query(
      `INSERT INTO comprobantes (id, tenant_id, venta_id, tipo, estado, cuit_emisor, punto_de_venta,
          fecha, importe, receptor_condicion, pedido, pedido_por_id, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, 'FACTURA', 'INDETERMINADO', '20123456786', 1,
          current_date, 2000, 'CONSUMIDOR_FINAL', '{}'::jsonb, $3, now())
       RETURNING id`,
      [estado.tenantId, ventaId, duenioId],
    )
    comprobantePropio = cp.rows[0].id
    // La configuración verificada: sin ella el motor frena antes de mirar la
    // venta, y el caso de la venta ajena no probaría nada. Un CUIT que ningún
    // otro test usa: es único entre locales, y los tests comparten la base.
    await owner.query(
      `INSERT INTO configuraciones_fiscales (id, tenant_id, cuit, condicion, punto_de_venta, estado,
          verificada_en, delegacion_aceptada_en, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, '20444444445', 'MONOTRIBUTO', 3, 'VERIFICADA', now(), now(), now(), now())`,
      [estado.tenantId],
    )
  })

  beforeEach(() => {
    // `exigirSesion`, no `exigirPermiso`: factura quien puede cobrar.
    sesionMock.mockResolvedValue({
      tenant: { id: estado.tenantId, nombre: 'Ventas acciones test', estado: 'TRIAL', accesoHasta: null, planId: null, acceso: 'normal' },
      subdominio: estado.subdominio,
      usuario: { id: duenioId, nombre: 'La dueña', email: MAIL_DUENO, rol: 'EMPLEADO' },
    })
    fiscal.arca = arcaDeMentira()
    reintentarMock.mockClear()
    facturarMock.mockClear()
  })

  it('reintentar un comprobante de otro local es "esa venta no existe", sin hablar con ARCA', async () => {
    const arca = arcaDeMentira()
    fiscal.arca = arca
    const r = await reintentarFactura(INICIAL, form({ comprobanteId: comprobanteAjeno }))
    expect(r).toEqual({ error: NO_EXISTE, aviso: null })
    expect(arca.llamadas).toEqual([])
    const fila = await owner.query(`SELECT estado FROM comprobantes WHERE id = $1`, [comprobanteAjeno])
    expect(fila.rows[0].estado).toBe('PENDIENTE')
  })

  it('un id mal formado es lo mismo, y no llega al motor', async () => {
    const r = await reintentarFactura(INICIAL, form({ comprobanteId: 'no-es-uuid' }))
    expect(r).toEqual({ error: NO_EXISTE, aviso: null })
    expect(reintentarMock).not.toHaveBeenCalled()
  })

  it('reintentar uno propio le pregunta a ARCA y cuenta cómo quedó', async () => {
    // ARCA ya lo tenía autorizado: `recuperar` lo devuelve sin emitir.
    const arca = arcaDeMentira({
      recuperar: [{
        tipo: 'AUTORIZADO', tipoDeComprobante: 11, clase: 'C', numero: 7, cae: '70000000000007',
        caeVence: '2026-12-29', fecha: '2026-12-19', qrUrl: null,
      }],
    })
    fiscal.arca = arca
    const r = await reintentarFactura(INICIAL, form({ comprobanteId: comprobantePropio }))
    expect(r.error).toBeNull()
    expect(r.aviso).toBe('Factura C 00001-00000007 autorizada.')
    expect(arca.llamadas.map((l) => l.metodo)).toEqual(['recuperar'])
    const fila = await owner.query(`SELECT estado FROM comprobantes WHERE id = $1`, [comprobantePropio])
    expect(fila.rows[0].estado).toBe('AUTORIZADO')
  })

  it('un error del motor que no es fiscal no es un 500: texto genérico', async () => {
    reintentarMock.mockRejectedValueOnce(new Error('se cayó la base'))
    const r = await reintentarFactura(INICIAL, form({ comprobanteId: comprobantePropio }))
    expect(r).toEqual({ error: 'No pudimos facturar. Probá de nuevo en unos minutos.', aviso: null })
  })

  it('facturar una venta de otro local o con un id mal formado es "esa venta no existe"', async () => {
    const arca = arcaDeMentira()
    fiscal.arca = arca
    expect(await facturarDesdeDetalle(INICIAL, form({ ventaId: ventaAjena }))).toEqual({ error: NO_EXISTE, aviso: null })
    expect(arca.llamadas.filter((l) => l.metodo === 'emitir')).toEqual([])
    facturarMock.mockClear()
    expect(await facturarDesdeDetalle(INICIAL, form({ ventaId: 'no-es-uuid' }))).toEqual({ error: NO_EXISTE, aviso: null })
    expect(facturarMock).not.toHaveBeenCalled()
  })

  it('un ErrorFiscal del motor va a `error` tal cual', async () => {
    fiscal.arca = null
    const r = await facturarDesdeDetalle(INICIAL, form({ ventaId }))
    expect(r).toEqual({ error: 'La facturación electrónica todavía no está disponible en Arándano.', aviso: null })
  })

  it('un comprador ilegible se dice, sin llegar al motor', async () => {
    const r = await facturarDesdeDetalle(INICIAL, form({ ventaId, receptor: '{roto' }))
    expect(r.error).toMatch(/No se entendió el comprador/)
    expect(facturarMock).not.toHaveBeenCalled()
  })
})
