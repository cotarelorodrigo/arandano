import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { leerOpciones, resumirTodos } from './resumen-diario.mts'
import { urlOwner } from '../test/postgres-efimero'
import { crearTenant } from '../test/datos'

const ejecutar = promisify(execFile)

/**
 * El script elige qué locales reciben el resumen y de qué día; el armado y el
 * envío son `enviarResumen` (probado en lib/notificaciones), acá inyectado.
 *
 * `resumirTodos` corre como owner y ve los locales de TODOS los archivos de la
 * suite, así que cada caso corre en una transacción que suspende a los ajenos,
 * arma lo suyo y termina en ROLLBACK.
 */
// 00:00 UTC = 21:00 ART del 24: cerró el día 24.
const NOCHE = new Date('2026-12-25T00:00:00.000Z')
// 15:00 ART: no cerró ningún día.
const TARDE = new Date('2026-12-24T18:00:00.000Z')
const DIA_MS = 24 * 60 * 60 * 1000

let owner: Client
// Locales de otros archivos, ya suspendidos por el beforeEach: `resumirTodos`
// los ve y los cuenta como salteados, así que los totales se comparan contra
// este piso y no contra un número fijo.
let ajenos = 0

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
})

afterAll(async () => {
  await owner.end()
})

beforeEach(async () => {
  await owner.query('BEGIN')
  await owner.query(`UPDATE tenants SET estado = 'SUSPENDIDO'`)
  const { rows } = await owner.query<{ n: string }>(`SELECT count(*) AS n FROM tenants`)
  ajenos = Number(rows[0].n)
})

afterEach(async () => {
  await owner.query('ROLLBACK')
})

async function local(
  sub: string,
  estado: 'TRIAL' | 'ACTIVO' | 'SUSPENDIDO' = 'ACTIVO',
  accesoHasta: Date | null = null,
) {
  const id = await crearTenant(owner, sub)
  await owner.query(`UPDATE tenants SET estado = $2, acceso_hasta = $3 WHERE id = $1`, [id, estado, accesoHasta])
  return id
}

const sinOpciones = { aunqueSeaCero: false }

describe('leerOpciones', () => {
  it('lee los flags', () => {
    expect(leerOpciones(['--dia=2026-12-25', '--subdominio=flor', '--a=x@y.z', '--aunque-sea-cero'])).toEqual({
      dia: '2026-12-25',
      subdominio: 'flor',
      a: 'x@y.z',
      aunqueSeaCero: true,
    })
  })

  it('sin flags, todo por omisión', () => {
    expect(leerOpciones([])).toEqual({ aunqueSeaCero: false })
  })

  it('tira con un --dia que no es una fecha', () => {
    expect(() => leerOpciones(['--dia=25/12'])).toThrow(/--dia/)
  })

  it('tira con una fecha imposible', () => {
    expect(() => leerOpciones(['--dia=2026-13-45'])).toThrow(/--dia/)
    expect(() => leerOpciones(['--dia=2026-02-30'])).toThrow(/--dia/)
  })

  it('tira con --a vacío o sin @: una variable sin definir no puede mandarle a los dueños reales', () => {
    expect(() => leerOpciones(['--a='])).toThrow(/--a/)
    expect(() => leerOpciones(['--a=sinarroba'])).toThrow(/--a/)
  })

  it('tira con --subdominio vacío', () => {
    expect(() => leerOpciones(['--subdominio='])).toThrow(/--subdominio/)
  })

  it('tira con un flag desconocido', () => {
    expect(() => leerOpciones(['--otro'])).toThrow(/--otro/)
  })
})

describe('resumirTodos', () => {
  it('sin --dia y fuera de hora no manda nada', async () => {
    await local('resumen-a')
    const enviar = vi.fn()
    const r = await resumirTodos({ cliente: owner, ahora: TARDE, opciones: sinOpciones, enviar })
    expect(r).toMatchObject({ dia: null, enviados: 0, fallidos: 0 })
    expect(enviar).not.toHaveBeenCalled()
  })

  it('a las 00:00 UTC recorre los locales con el día cerrado', async () => {
    const a = await local('resumen-a')
    const b = await local('resumen-b', 'TRIAL')
    const enviar = vi.fn().mockResolvedValue('enviado')
    const r = await resumirTodos({ cliente: owner, ahora: NOCHE, opciones: sinOpciones, enviar })
    expect(r).toEqual({ dia: '2026-12-24', enviados: 2, salteados: ajenos, fallidos: 0 })
    expect(enviar).toHaveBeenCalledWith({ id: a, subdominio: 'resumen-a' }, '2026-12-24')
    expect(enviar).toHaveBeenCalledWith({ id: b, subdominio: 'resumen-b' }, '2026-12-24')
  })

  it('--dia manda ese día aunque sea de tarde', async () => {
    await local('resumen-a')
    const enviar = vi.fn().mockResolvedValue('enviado')
    const r = await resumirTodos({ cliente: owner, ahora: TARDE, opciones: { dia: '2026-12-20', aunqueSeaCero: false }, enviar })
    expect(r.dia).toBe('2026-12-20')
    expect(enviar).toHaveBeenCalledTimes(1)
    expect(enviar.mock.calls[0][1]).toBe('2026-12-20')
  })

  it('--dia de un día que no cerró tira y no manda nada (quemaría la clave real de esta noche)', async () => {
    await local('resumen-a')
    const enviar = vi.fn()
    // 15:00 ART del 24: el 24 todavía está a medias.
    await expect(
      resumirTodos({ cliente: owner, ahora: TARDE, opciones: { dia: '2026-12-24', aunqueSeaCero: false }, enviar }),
    ).rejects.toThrow(/cerr/)
    await expect(
      resumirTodos({ cliente: owner, ahora: TARDE, opciones: { dia: '2026-12-30', aunqueSeaCero: false }, enviar }),
    ).rejects.toThrow(/cerr/)
    expect(enviar).not.toHaveBeenCalled()
  })

  it('--dia=ayer a las 15:00 ART funciona', async () => {
    await local('resumen-a')
    const enviar = vi.fn().mockResolvedValue('enviado')
    const r = await resumirTodos({ cliente: owner, ahora: TARDE, opciones: { dia: '2026-12-23', aunqueSeaCero: false }, enviar })
    expect(r.dia).toBe('2026-12-23')
    expect(enviar).toHaveBeenCalledTimes(1)
  })

  it('--subdominio sólo ese local', async () => {
    await local('resumen-a')
    const b = await local('resumen-b')
    const enviar = vi.fn().mockResolvedValue('enviado')
    await resumirTodos({ cliente: owner, ahora: NOCHE, opciones: { subdominio: 'resumen-b', aunqueSeaCero: false }, enviar })
    expect(enviar).toHaveBeenCalledTimes(1)
    expect(enviar.mock.calls[0][0]).toEqual({ id: b, subdominio: 'resumen-b' })
  })

  it('saltea suspendido y suspendido_por_pago; incluye trial y gracia', async () => {
    await local('resumen-manual', 'SUSPENDIDO')
    await local('resumen-impago', 'ACTIVO', new Date(NOCHE.getTime() - 30 * DIA_MS))
    await local('resumen-trial', 'TRIAL', new Date(NOCHE.getTime() + 2 * DIA_MS))
    await local('resumen-gracia', 'ACTIVO', new Date(NOCHE.getTime() - 2 * DIA_MS))
    const enviar = vi.fn().mockResolvedValue('enviado')
    const r = await resumirTodos({ cliente: owner, ahora: NOCHE, opciones: sinOpciones, enviar })
    const subs = enviar.mock.calls.map((c) => c[0].subdominio).sort()
    expect(subs).toEqual(['resumen-gracia', 'resumen-trial'])
    expect(r.enviados).toBe(2)
  })

  it('los resultados sin envío cuentan como salteados', async () => {
    await local('resumen-a')
    await local('resumen-b')
    const enviar = vi.fn().mockResolvedValueOnce('sin_ventas').mockResolvedValueOnce('sin_duenos')
    const r = await resumirTodos({ cliente: owner, ahora: NOCHE, opciones: sinOpciones, enviar })
    expect(r).toMatchObject({ enviados: 0, salteados: ajenos + 2, fallidos: 0 })
  })

  it('un local que tira no frena a los demás', async () => {
    await local('resumen-a')
    await local('resumen-b')
    const enviar = vi.fn().mockRejectedValueOnce(new Error('knock caído')).mockResolvedValue('enviado')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = await resumirTodos({ cliente: owner, ahora: NOCHE, opciones: sinOpciones, enviar })
    error.mockRestore()
    expect(r).toMatchObject({ enviados: 1, fallidos: 1 })
    expect(enviar).toHaveBeenCalledTimes(2)
  })
})

describe('el binario', () => {
  it('sin KNOCK_API_KEY sale con 1 y lo dice', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, MIGRATE_DATABASE_URL: urlOwner(), DATABASE_URL: urlOwner() }
    delete env.KNOCK_API_KEY
    const r = await ejecutar('npx', ['tsx', 'scripts/resumen-diario.mts'], { env }).then(
      () => ({ code: 0, stderr: '' }),
      (e: { code: number; stderr: string }) => ({ code: e.code, stderr: e.stderr }),
    )
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('KNOCK_API_KEY')
  }, 60_000)
})
