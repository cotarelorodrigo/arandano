import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant } from './datos'

/**
 * El check `planes` de lib/health/checks.ts contra Postgres real y con el rol
 * de la app (arandano_app): la consulta de funciones por plan de verdad, con
 * sus GRANT y su RLS, sobre la carga inicial de la migración. Es lo que el
 * gate del deploy corre contra stage y prod, cuyo canario es exento — el test
 * prueba que el check igual ejercita el camino no exento.
 */

const ENTORNO = ['DATABASE_URL', 'TENANT_CANARIO_SUBDOMINIO'] as const
const original = Object.fromEntries(ENTORNO.map((k) => [k, process.env[k]]))

let owner: Client
let subdominio: string
const cargadas: string[] = []

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  subdominio = `health-planes-${Date.now()}`
  const id = await crearTenant(owner, subdominio)
  // Exento, como el canario de stage y prod: el check tiene que consultar igual.
  await owner.query('UPDATE tenants SET acceso_hasta = NULL WHERE id = $1', [id])

  // El pool de lib/db.ts lee DATABASE_URL al importarse.
  process.env.DATABASE_URL = urlApp()
  process.env.TENANT_CANARIO_SUBDOMINIO = subdominio
})

// La fila de abajo rige ya y las tablas son globales: se borra apenas termina
// el caso (los archivos corren de a uno, vitest.config.mts).
afterEach(async () => {
  if (cargadas.length) await owner.query('DELETE FROM funciones_de_plan WHERE id = ANY($1::uuid[])', [cargadas.splice(0)])
})

afterAll(async () => {
  for (const k of ENTORNO) {
    if (original[k] === undefined) delete process.env[k]
    else process.env[k] = original[k]
  }
  await owner.end()
})

describe('check de planes, contra Postgres real', () => {
  it('con la carga inicial, el canario resuelto como trial da ventas y 15 usuarios', async () => {
    const { checks } = await import('@/lib/health/checks')
    const planes = checks.find((c) => c.name === 'planes')
    if (!planes) throw new Error('no hay check `planes` en lib/health/checks.ts')

    await expect(planes.run()).resolves.toBe('trial=ventas_stock_caja,usuarios=15')
  })

  // Lo que el ciclo existe para permitir: el dueño sube el límite de
  // Profesional con planes:funcion, sin deploy, y el healthcheck sigue verde.
  // Una suba rige ya, sin el aviso de 30 días de un recorte.
  it('con el límite de Profesional cambiado sin deploy, sigue pasando', async () => {
    // Con el reloj del proceso, que es contra el que el check mira la vigencia:
    // el now() de Postgres puede ir adelante y dejar la fila en el futuro.
    const { rows } = await owner.query(
      `INSERT INTO funciones_de_plan (id, plan_id, funcion, valor, anunciado_en, vigente_desde, carga_inicial)
       SELECT gen_random_uuid(), id, 'usuarios', 20, $1, $1, false
         FROM planes_comerciales WHERE clave = 'PROFESIONAL'
       RETURNING id`,
      [new Date()],
    )
    cargadas.push(rows[0].id)

    const { checks } = await import('@/lib/health/checks')
    const planes = checks.find((c) => c.name === 'planes')!
    await expect(planes.run()).resolves.toBe('trial=ventas_stock_caja,usuarios=20')
  })
})
