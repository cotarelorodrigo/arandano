import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { crearTenant, crearUsuario } from '@/test/datos'

/**
 * El límite de usuarios del plan (docs/superpowers/specs/
 * 2026-12-03-funciones-por-plan-design.md). Cuentan los activos, dueño
 * incluido; los desactivados no. Por encima del límite no se le saca nada a
 * nadie: sólo se frena sumar gente, sea alta nueva o reactivación.
 *
 * Los usuarios de relleno entran por SQL directo (`crearUsuario`) y no por
 * `crearEmpleado`: lo que se prueba es la guarda, y cada alta real paga un
 * hash de clave.
 */

/**
 * Barrera para las carreras. Dos altas que se pisan en la vida real lo hacen
 * en milisegundos, y en un test casi nunca: cada `signUpEmail` paga su hash y
 * las dos confirmaciones terminan una detrás de la otra sin lock alguno —
 * medido: sin el `FOR NO KEY UPDATE`, el test de la carrera pasaba igual, o
 * sea que no probaba nada.
 *
 * Con la barrera prendida, cada `count` de usuarios adentro de la transacción
 * espera a que llegue el otro (o a que pasen `ESPERA_MS`) antes de devolver.
 * Sin lock, los dos llegan, los dos cuentan lo mismo y la guarda falla en el
 * acto. Con lock, el segundo ni llega al `count` hasta que el primero
 * comitea: el primero espera la barrera en vano, sigue, y el segundo cuenta
 * sobre lo ya escrito. Determinista en las dos direcciones.
 */
const ESPERA_MS = 500
const barrera = { prendida: false, llegaron: 0, esperando: [] as (() => void)[] }
async function pasarBarrera() {
  if (!barrera.prendida) return
  barrera.llegaron++
  if (barrera.llegaron >= 2) {
    for (const soltar of barrera.esperando.splice(0)) soltar()
    return
  }
  await new Promise<void>((soltar) => {
    barrera.esperando.push(soltar)
    setTimeout(soltar, ESPERA_MS)
  })
}
function prenderBarrera() {
  barrera.prendida = true
  barrera.llegaron = 0
  barrera.esperando = []
}

vi.mock('@/lib/tenant/transaccion', async (original) => {
  const real = await original<typeof import('@/lib/tenant/transaccion')>()
  return {
    ...real,
    enTransaccionDeTenant: <T,>(tenantId: string, fn: (tx: import('@/lib/tenant/transaccion').ClienteTx) => Promise<T>) =>
      real.enTransaccionDeTenant(tenantId, (tx) => {
        const user = new Proxy(tx.user, {
          get(objetivo, prop, receptor) {
            if (prop !== 'count') return Reflect.get(objetivo, prop, receptor)
            return async (...args: Parameters<typeof tx.user.count>) => {
              const n = await objetivo.count(...args)
              await pasarBarrera()
              return n
            }
          },
        })
        return fn(new Proxy(tx, { get: (o, prop, r) => (prop === 'user' ? user : Reflect.get(o, prop, r)) }))
      }),
  }
})

let administrar: typeof import('@/lib/usuarios/administrar')
let authParaTenant: typeof import('@/lib/auth/para-tenant').authParaTenant
let owner: Client

const ORIGEN = 'http://limite.arandano.test'
const CLAVE = 'una-clave-larga'
const MENSAJE = 'Tu plan permite 5 usuarios. Para sumar más, cambiá de plan.'

beforeAll(async () => {
  // El pool de lib/db.ts lee DATABASE_URL al importarse.
  process.env.DATABASE_URL = urlApp()
  administrar = await import('@/lib/usuarios/administrar')
  ;({ authParaTenant } = await import('@/lib/auth/para-tenant'))
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
})

afterAll(async () => { await owner.end() })

let secuencia = 0
/** Un local con `activos` usuarios activos (el primero dueño) y `desactivados`
 *  más. Cada test arma el suyo para que los conteos no dependan del orden. */
async function local(activos: number, desactivados = 0) {
  const tenantId = await crearTenant(owner, `limite-${Date.now()}-${secuencia++}`)
  for (let i = 0; i < activos; i++) {
    await crearUsuario(owner, tenantId, `activo${i}@ejemplo.test`, i === 0 ? 'DUENO' : 'EMPLEADO')
  }
  const idsDesactivados: string[] = []
  for (let i = 0; i < desactivados; i++) {
    const id = await crearUsuario(owner, tenantId, `ido${i}@ejemplo.test`, 'EMPLEADO')
    await owner.query('UPDATE users SET desactivado_en = now() WHERE id = $1', [id])
    idsDesactivados.push(id)
  }
  return { tenantId, idsDesactivados }
}

async function activos(tenantId: string): Promise<number> {
  const { rows } = await owner.query(
    'SELECT count(*)::int n FROM users WHERE tenant_id = $1 AND desactivado_en IS NULL',
    [tenantId],
  )
  return rows[0].n
}

const alta = (tenantId: string, email: string, limiteDeUsuarios: number | null) =>
  administrar.crearEmpleado({
    tenantId, origen: ORIGEN, nombre: 'Nuevo', email, clave: CLAVE, rol: 'EMPLEADO', limiteDeUsuarios,
  })

describe('límite de usuarios al crear', () => {
  it('con 5 activos de 5 (dueño incluido), crear el sexto falla con LIMITE_DEL_PLAN y no inserta', async () => {
    const { tenantId } = await local(5)
    await expect(alta(tenantId, 'sexto@ejemplo.test', 5)).rejects.toMatchObject({
      codigo: 'LIMITE_DEL_PLAN',
      message: MENSAJE,
    })
    const { rows } = await owner.query('SELECT id FROM users WHERE tenant_id = $1 AND email = $2', [tenantId, 'sexto@ejemplo.test'])
    expect(rows).toHaveLength(0)
    expect(await activos(tenantId)).toBe(5)
  })

  it('los desactivados no cuentan', async () => {
    const { tenantId } = await local(4, 3)
    await alta(tenantId, 'quinto@ejemplo.test', 5)
    expect(await activos(tenantId)).toBe(5)
  })

  it('null (ilimitado) no limita', async () => {
    const { tenantId } = await local(5)
    await alta(tenantId, 'sin-techo@ejemplo.test', null)
    expect(await activos(tenantId)).toBe(6)
  })

  it('por encima del límite (10 de 5) nadie pierde el acceso: los 10 siguen activos', async () => {
    // Un plan que bajó, o un local que pasó de PROFESIONAL a BASICO: tiene
    // más gente de la que su plan permite hoy. Se frena sumar, nada más.
    const { tenantId } = await local(9)
    // El décimo con credencial real, para probar que sigue pudiendo entrar.
    await alta(tenantId, 'decimo@ejemplo.test', null)
    expect(await activos(tenantId)).toBe(10)

    await expect(alta(tenantId, 'once@ejemplo.test', 5)).rejects.toMatchObject({ codigo: 'LIMITE_DEL_PLAN' })

    expect(await activos(tenantId)).toBe(10)
    const r = await authParaTenant(tenantId, ORIGEN).api.signInEmail({
      body: { email: 'decimo@ejemplo.test', password: CLAVE },
      asResponse: true,
    })
    expect(r.status, 'estar por encima del límite no puede impedir el login').toBe(200)
  })

  // Lo que pide la Review Focus 2: el conteo de una alta no puede ignorar a
  // la otra. Sin el lock del tenant, las dos cuentan lo mismo y el local
  // queda en 6 de 5 (o en 4, si las dos se retiran). La barrera de arriba
  // hace que las dos confirmaciones se crucen siempre.
  it('dos altas simultáneas con 4 de 5: entra una sola', async () => {
    const { tenantId } = await local(4)
    prenderBarrera()
    try {
      const emails = ['carrera-a@ejemplo.test', 'carrera-b@ejemplo.test']
      const resultados = await Promise.allSettled(emails.map((email) => alta(tenantId, email, 5)))
      // Que la carrera se haya dado de verdad: si el conteo dejara de pasar
      // por `tx.user.count` (p. ej. a SQL crudo), la barrera no se tocaría y
      // el test pasaría sin cruzar nada.
      expect(barrera.llegaron, 'ninguna confirmación pasó por la barrera').toBeGreaterThanOrEqual(2)
      const rechazos = resultados.filter((r) => r.status === 'rejected')
      expect(rechazos).toHaveLength(1)
      expect((rechazos[0] as PromiseRejectedResult).reason).toMatchObject({ codigo: 'LIMITE_DEL_PLAN' })
      expect(await activos(tenantId), 'el local no quedó exactamente en el límite').toBe(5)

      // La que perdió se insertó y se borró: no puede quedar ni su fila ni su
      // credencial. Los de relleno entran por SQL sin cuenta, así que la única
      // fila de `accounts` del local es la de la ganadora.
      const perdedora = emails[resultados.findIndex((r) => r.status === 'rejected')]
      const usuarios = await owner.query('SELECT id FROM users WHERE tenant_id = $1 AND email = $2', [tenantId, perdedora])
      expect(usuarios.rows).toHaveLength(0)
      const cuentas = await owner.query(
        `SELECT a.user_id, u.email FROM accounts a LEFT JOIN users u ON u.id = a.user_id WHERE a.tenant_id = $1`,
        [tenantId],
      )
      expect(cuentas.rows).toHaveLength(1)
      expect(cuentas.rows[0].email).not.toBe(perdedora)
      expect(cuentas.rows[0].email).not.toBeNull()
    } finally {
      barrera.prendida = false
    }
  })
})

describe('límite de usuarios al reactivar', () => {
  it('reactivar con el local en el límite falla igual que crear', async () => {
    const { tenantId, idsDesactivados } = await local(5, 1)
    await expect(
      administrar.reactivar({ tenantId, usuarioId: idsDesactivados[0], limiteDeUsuarios: 5 }),
    ).rejects.toMatchObject({ codigo: 'LIMITE_DEL_PLAN', message: MENSAJE })
    const { rows } = await owner.query('SELECT desactivado_en FROM users WHERE id = $1', [idsDesactivados[0]])
    expect(rows[0].desactivado_en).not.toBeNull()
  })

  it('reactivar debajo del límite anda', async () => {
    const { tenantId, idsDesactivados } = await local(4, 1)
    await administrar.reactivar({ tenantId, usuarioId: idsDesactivados[0], limiteDeUsuarios: 5 })
    expect(await activos(tenantId)).toBe(5)
  })

  it('dos reactivaciones simultáneas con 4 de 5: entra una sola', async () => {
    const { tenantId, idsDesactivados } = await local(4, 2)
    prenderBarrera()
    try {
      const resultados = await Promise.allSettled(
        idsDesactivados.map((usuarioId) => administrar.reactivar({ tenantId, usuarioId, limiteDeUsuarios: 5 })),
      )
      expect(barrera.llegaron, 'ninguna reactivación pasó por la barrera').toBeGreaterThanOrEqual(2)
      const rechazos = resultados.filter((r) => r.status === 'rejected')
      expect(rechazos).toHaveLength(1)
      expect((rechazos[0] as PromiseRejectedResult).reason).toMatchObject({ codigo: 'LIMITE_DEL_PLAN' })
      expect(await activos(tenantId)).toBe(5)
    } finally {
      barrera.prendida = false
    }
  })

  it('reactivar a alguien que ya está activo no choca con el límite', async () => {
    // No suma a nadie: rechazarlo sería un error que no describe nada.
    const { tenantId } = await local(5)
    const { rows } = await owner.query('SELECT id FROM users WHERE tenant_id = $1 LIMIT 1', [tenantId])
    await administrar.reactivar({ tenantId, usuarioId: rows[0].id, limiteDeUsuarios: 5 })
    expect(await activos(tenantId)).toBe(5)
  })
})
