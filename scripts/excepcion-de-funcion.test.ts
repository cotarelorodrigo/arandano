import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { parsearArgumentos, cambiarExcepcion } from './excepcion-de-funcion.mts'
import { cargarCatalogo, type Catalogo } from './funcion-de-plan.mts'
import { urlOwner } from '../test/postgres-efimero'
import { crearTenant } from '../test/datos'

const ejecutar = promisify(execFile)

/** `npm run planes:excepcion`. Los casos en la base van en transacción con
 *  ROLLBACK; el binario crea y borra su propio local. */
let owner: Client
let catalogo: Catalogo

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  catalogo = await cargarCatalogo(owner)
})

afterAll(async () => {
  await owner.end()
})

describe('parsearArgumentos', () => {
  it('acepta subdominio, función y valor', () => {
    expect(parsearArgumentos(['flor', 'arca', 'si'], catalogo)).toEqual({
      ok: true,
      args: { subdominio: 'flor', funcion: 'arca', valor: 1, quitar: false, aplicar: false },
    })
    expect(parsearArgumentos(['flor', 'usuarios', 'ilimitado', '--aplicar'], catalogo)).toMatchObject({
      ok: true,
      args: { valor: null, aplicar: true },
    })
  })

  it('acepta --quitar sin valor', () => {
    expect(parsearArgumentos(['flor', 'arca', '--quitar'], catalogo)).toEqual({
      ok: true,
      args: { subdominio: 'flor', funcion: 'arca', valor: undefined, quitar: true, aplicar: false },
    })
  })

  const falla = (argv: string[], contiene: string) => {
    const r = parsearArgumentos(argv, catalogo)
    expect(r.ok, argv.join(' ')).toBe(false)
    if (!r.ok) expect(r.motivo).toContain(contiene)
  }

  it('rechaza función desconocida, valores de otro tipo y combinaciones sin sentido', () => {
    falla(['flor', 'arka', 'si'], 'arka')
    falla(['flor', 'usuarios', 'si'], 'usuarios')
    falla(['flor', 'arca', '-1'], 'interruptor')
    falla(['flor', 'arca'], 'valor')
    falla(['flor', 'arca', 'si', '--quitar'], '--quitar')
    falla(['flor', 'arca', 'si', '--desde', '2027-01-01'], '--desde')
  })
})

describe('cambiarExcepcion', () => {
  beforeEach(async () => {
    await owner.query('BEGIN')
  })
  afterEach(async () => {
    await owner.query('ROLLBACK')
  })

  const args = (argv: string[]) => {
    const r = parsearArgumentos(argv, catalogo)
    if (!r.ok) throw new Error(r.motivo)
    return r.args
  }
  const vivas = async (id: string) =>
    (
      await owner.query(
        'SELECT funcion, valor FROM excepciones_de_funcion WHERE tenant_id = $1 AND quitada_en IS NULL',
        [id],
      )
    ).rows

  it('un subdominio inexistente es un error y no escribe', async () => {
    await expect(cambiarExcepcion(owner, args(['no-existe-fp', 'arca', 'si']), true)).rejects.toThrow('no-existe-fp')
  })

  it('sin --aplicar no escribe; con --aplicar inserta la excepción', async () => {
    const id = await crearTenant(owner, 'fp-exc-a')
    const seco = await cambiarExcepcion(owner, args(['fp-exc-a', 'arca', 'si']), false)
    expect(seco.aplicado).toBe(false)
    expect(await vivas(id)).toEqual([])
    const r = await cambiarExcepcion(owner, args(['fp-exc-a', 'arca', 'si']), true)
    expect(r.aplicado).toBe(true)
    expect(await vivas(id)).toEqual([{ funcion: 'arca', valor: 1 }])
  })

  it('una excepción a ilimitado guarda NULL', async () => {
    const id = await crearTenant(owner, 'fp-exc-b')
    await cambiarExcepcion(owner, args(['fp-exc-b', 'usuarios', 'ilimitado']), true)
    expect(await vivas(id)).toEqual([{ funcion: 'usuarios', valor: null }])
  })

  it('una segunda excepción viva para lo mismo es un error que manda a --quitar', async () => {
    await crearTenant(owner, 'fp-exc-c')
    await cambiarExcepcion(owner, args(['fp-exc-c', 'arca', 'si']), true)
    await expect(cambiarExcepcion(owner, args(['fp-exc-c', 'arca', 'no']), true)).rejects.toThrow('--quitar')
  })

  it('--quitar marca quitada_en y deja la fila como historial', async () => {
    const id = await crearTenant(owner, 'fp-exc-d')
    await cambiarExcepcion(owner, args(['fp-exc-d', 'arca', 'si']), true)
    const seco = await cambiarExcepcion(owner, args(['fp-exc-d', 'arca', '--quitar']), false)
    expect(seco.aplicado).toBe(false)
    expect(await vivas(id)).toHaveLength(1)
    await cambiarExcepcion(owner, args(['fp-exc-d', 'arca', '--quitar']), true)
    expect(await vivas(id)).toEqual([])
    const { rows } = await owner.query(
      'SELECT quitada_en FROM excepciones_de_funcion WHERE tenant_id = $1 AND funcion = $2',
      [id, 'arca'],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].quitada_en).not.toBeNull()
  })

  it('--quitar sin excepción viva es un error, no un éxito silencioso', async () => {
    await crearTenant(owner, 'fp-exc-e')
    await expect(cambiarExcepcion(owner, args(['fp-exc-e', 'arca', '--quitar']), true)).rejects.toThrow('arca')
  })
})

describe('el binario (npx tsx scripts/excepcion-de-funcion.mts)', () => {
  const SUB = 'fp-exc-binario'
  const correr = (...argv: string[]) =>
    ejecutar('npx', ['tsx', 'scripts/excepcion-de-funcion.mts', ...argv], {
      env: { ...process.env, MIGRATE_DATABASE_URL: urlOwner() },
    })
  const borrar = () => owner.query('DELETE FROM tenants WHERE subdominio = $1', [SUB])
  beforeEach(borrar)
  afterEach(borrar)

  it('da y quita una excepción sobre un local real', async () => {
    await crearTenant(owner, SUB)
    await correr(SUB, 'arca', 'si', '--aplicar')
    const viva = () =>
      owner.query(
        `SELECT e.valor FROM excepciones_de_funcion e JOIN tenants t ON t.id = e.tenant_id
          WHERE t.subdominio = $1 AND e.quitada_en IS NULL`,
        [SUB],
      )
    expect((await viva()).rows).toEqual([{ valor: 1 }])
    await correr(SUB, 'arca', '--quitar', '--aplicar')
    expect((await viva()).rows).toEqual([])
  }, 60_000)

  it('un subdominio inexistente sale con código 1 nombrándolo', async () => {
    let error: { code?: number; stderr?: string } | undefined
    try {
      await correr('no-existe-fp', 'arca', 'si', '--aplicar')
    } catch (e) {
      error = e as typeof error
    }
    expect(error?.code).toBe(1)
    expect(error?.stderr).toContain('no-existe-fp')
  }, 30_000)
})
