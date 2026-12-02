import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { Client } from 'pg'
import { urlOwner } from './postgres-efimero'
import { crearTenant } from './datos'

/**
 * El check `cobro` de lib/health/checks.ts, contra Postgres real: la función
 * `hay_locales_con_cobro()` de verdad, no un mock que devuelve el booleano que
 * el test quiere.
 *
 * TODO corre adentro de UNA transacción del owner que termina en ROLLBACK, y
 * el check habla por esa misma conexión (el `pool` mockeado delega en ella).
 * Dos motivos:
 *
 *   - Los archivos de test corren en paralelo contra la misma base, y varios
 *     dejan locales con `acceso_hasta` commiteado (el alta de
 *     scripts/crear-tenant.test.ts, sin --exento, ahora nace en trial). "Todos
 *     exentos" sólo se puede afirmar si este test lo arma: `UPDATE tenants SET
 *     acceso_hasta = NULL` sobre la tabla entera, sin commitear, para que nadie
 *     más lo vea.
 *   - El `LOCK ... SHARE ROW EXCLUSIVE` de arriba de todo: en READ COMMITTED
 *     cada sentencia ve lo commiteado hasta ese momento, así que un alta de
 *     otro archivo que commiteara entre el UPDATE y el SELECT de la función
 *     volvería a poner un local con cobro en la tabla. El lock frena a los
 *     escritores de `tenants` (no a los lectores) durante los milisegundos de
 *     la transacción.
 *
 * La función es STABLE y SECURITY DEFINER: corre con los permisos del dueño
 * pero en la transacción de quien la llama, así que ve el UPDATE sin commitear.
 */

let owner: Client
let idTenant: string

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  idTenant = await crearTenant(owner, `health-cobro-${Date.now()}`)
})

afterAll(async () => {
  await owner.end()
})

const MP = ['MP_ACCESS_TOKEN', 'MP_WEBHOOK_SECRET'] as const
const entornoOriginal = Object.fromEntries(MP.map((k) => [k, process.env[k]]))

afterEach(() => {
  for (const k of MP) {
    if (entornoOriginal[k] === undefined) delete process.env[k]
    else process.env[k] = entornoOriginal[k]
  }
  vi.doUnmock('@/lib/db')
})

function sinCredenciales() {
  for (const k of MP) delete process.env[k]
}

function conCredenciales() {
  process.env.MP_ACCESS_TOKEN = 'APP_USR-de-prueba'
  process.env.MP_WEBHOOK_SECRET = 'secreto-de-prueba'
}

async function correrCheck(): Promise<string | void> {
  vi.resetModules()
  vi.doMock('@/lib/db', () => ({
    pool: { query: (...a: Parameters<Client['query']>) => owner.query(...a) },
  }))
  const { checks } = await import('@/lib/health/checks')
  const cobro = checks.find((c) => c.name === 'cobro')
  if (!cobro) throw new Error('no hay check `cobro` en lib/health/checks.ts')
  return cobro.run()
}

/** Arranca la transacción con todos los locales exentos, corre `fn`, y deshace. */
async function conTodosExentos(fn: () => Promise<void>) {
  await owner.query('BEGIN')
  try {
    await owner.query('LOCK TABLE tenants IN SHARE ROW EXCLUSIVE MODE')
    await owner.query('UPDATE tenants SET acceso_hasta = NULL WHERE acceso_hasta IS NOT NULL')
    await fn()
  } finally {
    await owner.query('ROLLBACK')
  }
}

async function unLocalConCobro() {
  await owner.query(
    `UPDATE tenants SET acceso_hasta = now() + interval '5 days', estado = 'TRIAL' WHERE id = $1`,
    [idTenant],
  )
}

describe('check de cobro, contra Postgres real', () => {
  it('sin credenciales y con todos los locales exentos, pasa', async () => {
    sinCredenciales()
    await conTodosExentos(async () => {
      await expect(correrCheck()).resolves.toBeDefined()
    })
  })

  it('sin credenciales y con un local que paga, tira', async () => {
    sinCredenciales()
    await conTodosExentos(async () => {
      await unLocalConCobro()
      await expect(correrCheck()).rejects.toThrow(
        'hay locales que pagan y Mercado Pago no está configurado: cargar MP_ACCESS_TOKEN y MP_WEBHOOK_SECRET',
      )
    })
  })

  it('con una sola de las dos variables cuenta como sin credenciales', async () => {
    sinCredenciales()
    process.env.MP_ACCESS_TOKEN = 'APP_USR-de-prueba'
    await conTodosExentos(async () => {
      await unLocalConCobro()
      await expect(correrCheck()).rejects.toThrow(/Mercado Pago no está configurado/)
    })
  })

  it('con credenciales y un local que paga, pasa', async () => {
    conCredenciales()
    await conTodosExentos(async () => {
      await unLocalConCobro()
      await expect(correrCheck()).resolves.toBeDefined()
    })
  })
})
