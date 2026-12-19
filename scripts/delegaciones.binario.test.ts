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
  campos: { estado: 'SIN_VERIFICAR' | 'VERIFICADA'; avisada: string | null; aceptada?: string },
) {
  await owner.query(
    `INSERT INTO configuraciones_fiscales
       (id, tenant_id, cuit, condicion, punto_de_venta, estado, delegacion_avisada_en,
        delegacion_aceptada_en, actualizado_en)
     VALUES (gen_random_uuid(), $1, $2, 'MONOTRIBUTO', 1, $3::estado_fiscal, $4::timestamptz,
        $5::timestamptz, now())`,
    [tenantId, cuit, campos.estado, campos.avisada, campos.aceptada ?? null],
  )
}

async function correr(...args: string[]): Promise<string> {
  const { stdout } = await ejecutar('npx', ['tsx', 'scripts/delegaciones.mts', ...args], { env: env() })
  return stdout
}

async function aceptadaEn(tenantId: string): Promise<Date | null> {
  const { rows } = await owner.query(
    `SELECT delegacion_aceptada_en FROM configuraciones_fiscales WHERE tenant_id = $1`,
    [tenantId],
  )
  return rows[0].delegacion_aceptada_en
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

  it('lista sólo al local que avisó y Arándano todavía no confirmó', async () => {
    await configurar(espera, '20333333334', { estado: 'SIN_VERIFICAR', avisada: '2026-11-20T12:00:00Z' })
    // Avisó y Arándano ya confirmó su CUIT: no espera nada.
    await configurar(verificado, '20444444445', {
      estado: 'VERIFICADA',
      avisada: '2026-11-10T12:00:00Z',
      aceptada: '2026-11-11T12:00:00Z',
    })
    // Cargó sus datos pero todavía no delegó: tampoco hay nada que aceptar.
    await configurar(sinAviso, '20555555556', { estado: 'SIN_VERIFICAR', avisada: null })

    const salida = await correr()
    expect(salida).toContain('deleg-espera')
    expect(salida).toContain('20-33333333-4')
    expect(salida).not.toContain('deleg-verificado')
    expect(salida).not.toContain('deleg-sin-aviso')
    expect(salida).toContain('1 local(es) esperando.')
  })

  it('aunque ya esté verificado, sin la confirmación de Arándano sigue en la lista', async () => {
    await owner.query(`UPDATE configuraciones_fiscales SET delegacion_aceptada_en = NULL WHERE tenant_id = $1`, [verificado])
    expect(await correr()).toContain('deleg-verificado')
    await owner.query(`UPDATE configuraciones_fiscales SET delegacion_aceptada_en = now() WHERE tenant_id = $1`, [verificado])
  })

  it('--aceptar con el CUIT del local (con guiones) deja la fecha', async () => {
    expect(await aceptadaEn(espera)).toBeNull()
    await correr('--aceptar', 'deleg-espera', '20-33333333-4')
    expect(await aceptadaEn(espera)).toBeInstanceOf(Date)
    expect(await correr()).toContain('Ningún local espera la delegación.')
  })

  it('--aceptar con un CUIT que no es el del local sale con 1 y no toca la fila', async () => {
    const salida = await correr('--aceptar', 'deleg-sin-aviso', '20-33333333-4').then(
      () => null,
      (e: { code: number; stderr: string }) => e,
    )
    expect(salida?.code).toBe(1)
    expect(salida?.stderr).toContain('Ese local no tiene cargado ese CUIT.')
    expect(await aceptadaEn(sinAviso)).toBeNull()
  })

  it('--aceptar con un CUIT inválido sale con 1', async () => {
    const salida = await correr('--aceptar', 'deleg-sin-aviso', '123').then(
      () => null,
      (e: { code: number; stderr: string }) => e,
    )
    expect(salida?.code).toBe(1)
    expect(salida?.stderr).toContain('Ese CUIT no es válido')
  })

  it('recuerda qué tiene que hacer Arándano en ARCA', async () => {
    const salida = await correr()
    expect(salida).toContain('aceptar la designación')
    expect(salida).toContain('computador fiscal')
    expect(salida).toContain('--aceptar <subdominio> <cuit>')
  })
})
