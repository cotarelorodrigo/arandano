import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { urlOwner } from '../test/postgres-efimero'
import { crearTenant } from '../test/datos'

const ejecutar = promisify(execFile)

/**
 * `npm run delegaciones`, ejecutado de verdad (mismo criterio que
 * leads.binario.test.ts): es la lista de locales que ya delegaron en ARCA y
 * esperan que Arándano acepte la designación. Si esta lista miente —si deja
 * afuera a uno que espera— ese local no puede facturar y nadie se entera.
 */
let owner: Client
let espera: string
let verificado: string
let sinAviso: string

const env = () => ({ ...process.env, MIGRATE_DATABASE_URL: urlOwner() })

async function configurar(
  tenantId: string,
  cuit: string,
  campos: { estado: 'SIN_VERIFICAR' | 'VERIFICADA'; avisada: string | null },
) {
  await owner.query(
    `INSERT INTO configuraciones_fiscales
       (id, tenant_id, cuit, condicion, punto_de_venta, estado, delegacion_avisada_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, $2, 'MONOTRIBUTO', 1, $3::estado_fiscal, $4::timestamptz, now())`,
    [tenantId, cuit, campos.estado, campos.avisada],
  )
}

async function correr(): Promise<string> {
  const { stdout } = await ejecutar('npx', ['tsx', 'scripts/delegaciones.mts'], { env: env() })
  return stdout
}

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  espera = await crearTenant(owner, 'deleg-espera')
  verificado = await crearTenant(owner, 'deleg-verificado')
  sinAviso = await crearTenant(owner, 'deleg-sin-aviso')
})

afterAll(async () => {
  const ids = [espera, verificado, sinAviso]
  await owner.query(`DELETE FROM configuraciones_fiscales WHERE tenant_id = ANY($1)`, [ids])
  await owner.query(`DELETE FROM tenants WHERE id = ANY($1)`, [ids])
  await owner.end()
})

describe('npm run delegaciones', () => {
  it('sin nadie esperando, lo dice', async () => {
    expect(await correr()).toContain('Ningún local espera la delegación.')
  })

  it('lista sólo al local que avisó y sigue sin verificar', async () => {
    await configurar(espera, '20333333334', { estado: 'SIN_VERIFICAR', avisada: '2026-11-20T12:00:00Z' })
    // Avisó y Arándano ya hizo su parte: no espera nada.
    await configurar(verificado, '20444444445', { estado: 'VERIFICADA', avisada: '2026-11-10T12:00:00Z' })
    // Cargó sus datos pero todavía no delegó: tampoco hay nada que aceptar.
    await configurar(sinAviso, '20555555556', { estado: 'SIN_VERIFICAR', avisada: null })

    const salida = await correr()
    expect(salida).toContain('deleg-espera')
    expect(salida).toContain('20-33333333-4')
    expect(salida).not.toContain('deleg-verificado')
    expect(salida).not.toContain('deleg-sin-aviso')
    expect(salida).toContain('1 local(es) esperando.')
  })

  it('recuerda qué tiene que hacer Arándano en ARCA', async () => {
    const salida = await correr()
    expect(salida).toContain('aceptar la designación')
    expect(salida).toContain('computador fiscal')
  })
})
