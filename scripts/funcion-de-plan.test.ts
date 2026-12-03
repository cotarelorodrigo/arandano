import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Client } from 'pg'
import {
  parsearArgumentos,
  cargarCatalogo,
  cambiarFuncionDePlan,
  fechaMinimaDeRecorte,
  type Catalogo,
} from './funcion-de-plan.mts'
import { urlOwner } from '../test/postgres-efimero'
import { crearTenant } from '../test/datos'

const ejecutar = promisify(execFile)

/**
 * `npm run planes:funcion`. Los casos que escriben en la base corren adentro de
 * una transacción con ROLLBACK, como test/funciones-por-plan-schema.test.ts:
 * una fila de plan commiteada le cambiaría la resolución a los demás archivos.
 * Los del binario (que no pueden compartir transacción) limpian lo suyo.
 */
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
  it('acepta un interruptor con si/no y una cantidad con entero o ilimitado', () => {
    expect(parsearArgumentos(['NEGOCIO', 'arca', 'si'], catalogo)).toEqual({
      ok: true,
      args: { plan: 'NEGOCIO', funcion: 'arca', valor: 1, desde: null, aplicar: false },
    })
    expect(parsearArgumentos(['BASICO', 'bot', 'no', '--aplicar'], catalogo)).toMatchObject({
      ok: true,
      args: { valor: 0, aplicar: true },
    })
    expect(parsearArgumentos(['NEGOCIO', 'usuarios', '8'], catalogo)).toMatchObject({ ok: true, args: { valor: 8 } })
    expect(parsearArgumentos(['NEGOCIO', 'usuarios', 'ilimitado'], catalogo)).toMatchObject({
      ok: true,
      args: { valor: null },
    })
    expect(parsearArgumentos(['NEGOCIO', 'usuarios', '0'], catalogo)).toMatchObject({ ok: true, args: { valor: 0 } })
  })

  it('interpreta --desde a las 00:00 de Argentina (UTC-3)', () => {
    const r = parsearArgumentos(['NEGOCIO', 'usuarios', '3', '--desde', '2027-02-01'], catalogo)
    expect(r.ok && r.args.desde?.toISOString()).toBe('2027-02-01T03:00:00.000Z')
    const igual = parsearArgumentos(['NEGOCIO', 'usuarios', '3', '--desde=2027-02-01'], catalogo)
    expect(igual).toEqual(r)
  })

  const falla = (argv: string[], contiene: string) => {
    const r = parsearArgumentos(argv, catalogo)
    expect(r.ok, argv.join(' ')).toBe(false)
    if (!r.ok) expect(r.motivo).toContain(contiene)
  }

  it('rechaza una función desconocida, nombrándola', () => {
    falla(['NEGOCIO', 'arka', 'si'], 'arka')
  })

  it('rechaza un plan desconocido (Premium es a medida)', () => {
    falla(['PREMIUM', 'arca', 'si'], 'PREMIUM')
  })

  it('rechaza si/no en una cantidad', () => {
    falla(['NEGOCIO', 'usuarios', 'si'], 'usuarios')
  })

  it('rechaza un negativo o un decimal en una cantidad', () => {
    falla(['NEGOCIO', 'usuarios', '-1'], '-1')
    falla(['NEGOCIO', 'usuarios', '2.5'], '2.5')
  })

  it('rechaza ilimitado o un número en un interruptor', () => {
    falla(['NEGOCIO', 'arca', 'ilimitado'], 'interruptor')
    falla(['NEGOCIO', 'arca', '1'], 'interruptor')
  })

  // Ruling 15: no bloquean nada en la app, así que apagarlas sólo haría que la
  // página de precios dijera que un plan no vende, cuando sí vende.
  it('rechaza apagar ventas_stock_caja o catalogo_publico, diciendo por qué', () => {
    for (const funcion of ['ventas_stock_caja', 'catalogo_publico']) {
      falla(['BASICO', funcion, 'no'], `${funcion} no se apaga`)
      falla(['BASICO', funcion, 'no', '--desde', '2099-01-01'], 'la página de precios')
      expect(parsearArgumentos(['BASICO', funcion, 'si'], catalogo)).toMatchObject({ ok: true, args: { valor: 1 } })
    }
  })

  it('rechaza una fecha mal escrita o inexistente, y flags o posicionales de más', () => {
    falla(['NEGOCIO', 'usuarios', '3', '--desde', '01/02/2027'], 'AAAA-MM-DD')
    falla(['NEGOCIO', 'usuarios', '3', '--desde', '2027-02-30'], '2027-02-30')
    falla(['NEGOCIO', 'usuarios', '3', '--desde'], '--desde')
    falla(['NEGOCIO', 'usuarios', '3', '--dias', '10'], '--dias')
    falla(['NEGOCIO', 'usuarios'], 'falta')
    falla(['NEGOCIO', 'usuarios', '3', 'de-mas'], 'de-mas')
  })
})

describe('fechaMinimaDeRecorte', () => {
  it('es el primer día cuya medianoche argentina cae a 30 días o más', () => {
    // 2026-12-03 15:00 UTC = 12:00 en Argentina; +30 días = 2027-01-02 12:00 → rige el 3.
    expect(fechaMinimaDeRecorte(new Date('2026-12-03T15:00:00Z'))).toBe('2027-01-03')
    // Justo a medianoche argentina, ese mismo día alcanza.
    expect(fechaMinimaDeRecorte(new Date('2026-12-03T03:00:00Z'))).toBe('2027-01-02')
  })
})

describe('cambiarFuncionDePlan', () => {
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
  const filasNuevas = async () =>
    (await owner.query('SELECT 1 FROM funciones_de_plan WHERE NOT carga_inicial')).rowCount
  const ahoraDeLaBase = async () => new Date((await owner.query('SELECT now() AS n')).rows[0].n)

  it('sin --aplicar no escribe y cuenta los locales afectados', async () => {
    // Un local de pago en NEGOCIO, uno en NEGOCIO con excepción, uno en BASICO,
    // un exento (acceso_hasta NULL) en NEGOCIO.
    const plan = async (c: string) =>
      (await owner.query('SELECT id FROM planes_comerciales WHERE clave = $1', [c])).rows[0].id
    const conPlan = async (sub: string, clave: string, exento = false) => {
      const id = await crearTenant(owner, sub)
      await owner.query(
        `UPDATE tenants SET plan_id = $2, acceso_hasta = ${exento ? 'NULL' : "now() + interval '10 days'"} WHERE id = $1`,
        [id, await plan(clave)],
      )
      return id
    }
    await conPlan('fp-negocio-a', 'NEGOCIO')
    const conExcepcion = await conPlan('fp-negocio-b', 'NEGOCIO')
    await conPlan('fp-basico', 'BASICO')
    await conPlan('fp-exento', 'NEGOCIO', true)
    await owner.query(
      `INSERT INTO excepciones_de_funcion (id, tenant_id, funcion, valor) VALUES (gen_random_uuid(), $1, 'arca', 1)`,
      [conExcepcion],
    )
    const antes = await filasNuevas()
    const r = await cambiarFuncionDePlan(owner, args(['NEGOCIO', 'arca', 'si']), false)
    expect(r.aplicado).toBe(false)
    expect(r.anterior).toBe(0)
    expect(r.valor).toBe(1)
    // Los locales de otros archivos también cuentan: se mide contra la misma
    // consulta escrita a mano, no contra un número fijo.
    const { rows } = await owner.query(
      `SELECT count(*)::int AS n FROM tenants t
        WHERE acceso_hasta IS NOT NULL
          AND plan_id = (SELECT id FROM planes_comerciales WHERE clave = 'NEGOCIO')
          AND NOT EXISTS (SELECT 1 FROM excepciones_de_funcion e
                           WHERE e.tenant_id = t.id AND e.funcion = 'arca' AND e.quitada_en IS NULL)`,
    )
    expect(r.afectados).toBe(rows[0].n)
    expect(r.afectados).toBeGreaterThanOrEqual(1)
    expect(await filasNuevas()).toBe(antes)
  })

  it('el trial (sin plan, no exento) cuenta como PROFESIONAL', async () => {
    const id = await crearTenant(owner, 'fp-trial')
    await owner.query(`UPDATE tenants SET acceso_hasta = now() + interval '10 days' WHERE id = $1`, [id])
    const basico = await cambiarFuncionDePlan(owner, args(['BASICO', 'bot', 'si']), false)
    const profesional = await cambiarFuncionDePlan(owner, args(['PROFESIONAL', 'bot', 'si']), false)
    const { rows } = await owner.query(
      `SELECT count(*)::int AS n FROM tenants WHERE acceso_hasta IS NOT NULL AND plan_id IS NULL`,
    )
    expect(profesional.afectados).toBeGreaterThanOrEqual(rows[0].n)
    expect(profesional.afectados - basico.afectados).toBeGreaterThanOrEqual(1)
  })

  it('con --aplicar inserta la fila con anunciado_en = now() de la base', async () => {
    const r = await cambiarFuncionDePlan(owner, args(['BASICO', 'bot', 'si']), true)
    expect(r.aplicado).toBe(true)
    const { rows } = await owner.query(
      `SELECT valor, carga_inicial, abs(extract(epoch FROM anunciado_en - now())) < 0.001 AS ahora, vigente_desde = anunciado_en AS rige_ya
         FROM funciones_de_plan f JOIN planes_comerciales p ON p.id = f.plan_id
        WHERE p.clave = 'BASICO' AND f.funcion = 'bot' AND NOT f.carga_inicial`,
    )
    expect(rows).toEqual([{ valor: 1, carga_inicial: false, ahora: true, rige_ya: true }])
  })

  it('un recorte sin --desde falla antes de escribir, con la fecha mínima', async () => {
    const antes = await filasNuevas()
    const minima = fechaMinimaDeRecorte(await ahoraDeLaBase())
    for (const aplicar of [false, true]) {
      await expect(cambiarFuncionDePlan(owner, args(['NEGOCIO', 'bot', 'no']), aplicar)).rejects.toThrow(minima)
    }
    expect(await filasNuevas()).toBe(antes)
  })

  it('un recorte con menos de 30 días falla, y con la fecha mínima entra', async () => {
    const ahora = await ahoraDeLaBase()
    const minima = fechaMinimaDeRecorte(ahora)
    const corta = new Date(ahora.getTime() + 10 * 86_400_000).toLocaleDateString('en-CA', {
      timeZone: 'America/Argentina/Buenos_Aires',
    })
    await expect(
      cambiarFuncionDePlan(owner, args(['NEGOCIO', 'usuarios', '3', '--desde', corta]), true),
    ).rejects.toThrow(minima)
    const r = await cambiarFuncionDePlan(owner, args(['NEGOCIO', 'usuarios', '3', '--desde', minima]), true)
    expect(r.aplicado).toBe(true)
    expect(r.vigenteDesde.toISOString()).toBe(`${minima}T03:00:00.000Z`)
  })

  it('subir un límite o pasar a ilimitado rige ya, sin aviso', async () => {
    await expect(cambiarFuncionDePlan(owner, args(['NEGOCIO', 'usuarios', '8']), true)).resolves.toMatchObject({
      aplicado: true,
    })
    await expect(
      cambiarFuncionDePlan(owner, args(['NEGOCIO', 'usuarios', 'ilimitado']), true),
    ).resolves.toMatchObject({ aplicado: true })
  })
})

describe('el binario (npx tsx scripts/funcion-de-plan.mts)', () => {
  const correr = (...argv: string[]) =>
    ejecutar('npx', ['tsx', 'scripts/funcion-de-plan.mts', ...argv], {
      env: { ...process.env, MIGRATE_DATABASE_URL: urlOwner() },
    })
  const condicion = `NOT carga_inicial AND funcion = 'bot'
     AND plan_id = (SELECT id FROM planes_comerciales WHERE clave = 'BASICO')`
  const limpiar = () => owner.query(`DELETE FROM funciones_de_plan WHERE ${condicion}`)
  const filas = async () => (await owner.query(`SELECT 1 FROM funciones_de_plan WHERE ${condicion}`)).rowCount

  beforeEach(limpiar)
  afterEach(limpiar)

  it('sin --aplicar imprime qué cambiaría y no escribe; con --aplicar escribe', async () => {
    const seco = await correr('BASICO', 'bot', 'si')
    expect(seco.stdout).toContain('locales')
    expect(seco.stdout).toContain('--aplicar')
    expect(await filas()).toBe(0)
    await correr('BASICO', 'bot', 'si', '--aplicar')
    expect(await filas()).toBe(1)
  }, 60_000)

  it('un error de uso sale con código 2 y no escribe', async () => {
    let error: { code?: number; stderr?: string } | undefined
    try {
      await correr('BASICO', 'bot', 'ilimitado', '--aplicar')
    } catch (e) {
      error = e as typeof error
    }
    expect(error?.code).toBe(2)
    expect(error?.stderr).toContain('interruptor')
    expect(await filas()).toBe(0)
  }, 30_000)

  it('sin MIGRATE_DATABASE_URL falla diciendo cuál falta', async () => {
    let error: { code?: number; stderr?: string } | undefined
    try {
      await ejecutar('npx', ['tsx', 'scripts/funcion-de-plan.mts', 'BASICO', 'bot', 'si'], {
        env: { ...process.env, MIGRATE_DATABASE_URL: '' },
      })
    } catch (e) {
      error = e as typeof error
    }
    expect(error?.code).toBe(1)
    expect(error?.stderr).toContain('MIGRATE_DATABASE_URL')
  }, 30_000)
})
