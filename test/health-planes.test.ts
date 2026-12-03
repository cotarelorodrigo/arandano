import { describe, it, expect, beforeAll, afterAll } from 'vitest'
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
})
