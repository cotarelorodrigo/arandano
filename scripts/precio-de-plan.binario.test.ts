import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { parsearArgumentos } from './precio-de-plan.mts'
import { urlOwner } from '../test/postgres-efimero'

const ejecutar = promisify(execFile)

/**
 * `npm run planes:precio`: se spawnea el BINARIO, igual que
 * scripts/crear-tenant.test.ts y por el mismo motivo (Task 11 del ciclo de
 * autenticación): un comando probado sólo como función bajo vitest no prueba
 * que el comando ande.
 *
 * Toda fila que este archivo inserta se borra en el afterAll: una suba futura
 * que quedara en la base compartida le cambiaría el "próximo precio" a los
 * archivos que corren después.
 */
let owner: Client
const MONTO = 123457 // un monto que ningún otro archivo usa, para encontrar y borrar sólo lo propio

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
})

afterAll(async () => {
  await owner.query('DELETE FROM precios_de_plan WHERE monto = $1 AND NOT carga_inicial', [MONTO])
  await owner.end()
})

const env = () => ({ ...process.env, MIGRATE_DATABASE_URL: urlOwner() })

async function filasPropias() {
  const { rows } = await owner.query(
    `SELECT p.clave, pr.anunciado_en, pr.vigente_desde, pr.carga_inicial
       FROM precios_de_plan pr JOIN planes_comerciales p ON p.id = pr.plan_id
      WHERE pr.monto = $1`,
    [MONTO],
  )
  return rows as { clave: string; anunciado_en: Date; vigente_desde: Date; carga_inicial: boolean }[]
}

describe('parsearArgumentos', () => {
  it('acepta plan y monto', () => {
    expect(parsearArgumentos(['--plan=PROFESIONAL', '--monto=89900'])).toEqual({
      ok: true,
      args: { plan: 'PROFESIONAL', monto: 89900 },
    })
  })

  it('rechaza un plan que no está en la tabla de planes', () => {
    const r = parsearArgumentos(['--plan=PREMIUM', '--monto=89900'])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.motivo).toContain('PREMIUM')
  })

  it('rechaza un monto no positivo o que no es un número', () => {
    for (const monto of ['0', '-100', 'abc', '', '89.900']) {
      expect(parsearArgumentos(['--plan=BASICO', `--monto=${monto}`]).ok).toBe(false)
    }
  })

  it('exige los dos y rechaza un flag desconocido', () => {
    expect(parsearArgumentos(['--plan=BASICO']).ok).toBe(false)
    expect(parsearArgumentos(['--monto=1']).ok).toBe(false)
    expect(parsearArgumentos(['--plan=BASICO', '--monto=1', '--dias=10']).ok).toBe(false)
  })
})

describe('el binario (npx tsx scripts/precio-de-plan.mts)', () => {
  it('anuncia la suba a 30 días: inserta la fila e imprime la fecha', async () => {
    const antes = Date.now()
    const { stdout } = await ejecutar(
      'npx',
      ['tsx', 'scripts/precio-de-plan.mts', '--plan=PROFESIONAL', `--monto=${MONTO}`],
      { env: env() },
    )
    const filas = await filasPropias()
    expect(filas).toHaveLength(1)
    expect(filas[0].clave).toBe('PROFESIONAL')
    expect(filas[0].carga_inicial).toBe(false)
    const treintaDias = 30 * 24 * 60 * 60 * 1000
    expect(Math.abs(filas[0].vigente_desde.getTime() - (antes + treintaDias))).toBeLessThan(60_000)
    expect(stdout).toContain(filas[0].vigente_desde.toISOString())
  }, 30_000)

  it('con --plan=PREMIUM sale con código distinto de 0 y no inserta nada', async () => {
    const antes = (await filasPropias()).length
    let error: { code?: number; stderr?: string } | undefined
    try {
      await ejecutar('npx', ['tsx', 'scripts/precio-de-plan.mts', '--plan=PREMIUM', `--monto=${MONTO}`], {
        env: env(),
      })
    } catch (e) {
      error = e as { code?: number; stderr?: string }
    }
    expect(error, 'tenía que fallar: PREMIUM no existe en planes_comerciales').toBeDefined()
    expect(error!.code).not.toBe(0)
    expect(error!.stderr).toContain('PREMIUM')
    expect(error!.stderr).not.toContain('ERR_MODULE_NOT_FOUND')
    expect((await filasPropias()).length).toBe(antes)
  }, 30_000)
})
