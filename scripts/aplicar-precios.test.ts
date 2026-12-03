import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { aplicarPrecios } from './aplicar-precios.mts'
import type { PuertoMercadoPago } from '../lib/suscripcion/puerto'
import { urlOwner } from '../test/postgres-efimero'
import { crearTenant } from '../test/datos'

const ejecutar = promisify(execFile)

/**
 * `aplicarPrecios` corre como owner y ve las suscripciones de TODOS los locales,
 * así que en la base compartida también vería las que dejaron otros archivos.
 * Cada caso corre adentro de una transacción que cancela esas, arma lo suyo y
 * termina en ROLLBACK: no queda ni la suba, ni los locales, ni nada con
 * `acceso_hasta` (test/suscripcion-schema.test.ts afirma que todo local nace
 * exento).
 *
 * La suba se anuncia "hoy" a 30 días —lo que el CHECK exige— y `ahora` se corre
 * 31 días adelante: es la forma de tener una suba ya vigente sin escribir fechas
 * pasadas en la base.
 */
let owner: Client

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
})

afterAll(async () => {
  await owner.end()
})

beforeEach(async () => {
  await owner.query('BEGIN')
  await owner.query('UPDATE suscripciones SET cancelada_en = now() WHERE cancelada_en IS NULL')
})

afterEach(async () => {
  await owner.query('ROLLBACK')
})

const DIA = 24 * 60 * 60 * 1000

async function subaVigente(monto: number): Promise<Date> {
  await owner.query(
    `INSERT INTO precios_de_plan (id, plan_id, monto, anunciado_en, vigente_desde)
     SELECT gen_random_uuid(), id, $1, now(), now() + interval '30 days'
       FROM planes_comerciales WHERE clave = 'PROFESIONAL'`,
    [monto],
  )
  const { rows } = await owner.query('SELECT now() AS ahora')
  return new Date((rows[0].ahora as Date).getTime() + 31 * DIA)
}

let secuencia = 0
async function suscripcion(e: { estado: string; monto: number; preapproval: string }): Promise<void> {
  const tenant = await crearTenant(owner, `aplicar-precios-${e.preapproval}`)
  // creada_en explícito: adentro de una transacción now() es el mismo para
  // todas, y el orden en que se aplican tiene que ser el de alta.
  secuencia += 1
  await owner.query(
    `INSERT INTO suscripciones
       (id, tenant_id, plan_id, mp_preapproval_id, estado_mp, monto_en_mp, payer_email, creada_en)
     SELECT gen_random_uuid(), $1, id, $2, $3, $4, 'duenio@ejemplo.test',
            '2026-12-01T00:00:00Z'::timestamptz + make_interval(secs => $5)
       FROM planes_comerciales WHERE clave = 'PROFESIONAL'`,
    [tenant, e.preapproval, e.estado, e.monto, secuencia],
  )
}

async function montoEnMp(preapproval: string): Promise<number> {
  const { rows } = await owner.query('SELECT monto_en_mp FROM suscripciones WHERE mp_preapproval_id = $1', [
    preapproval,
  ])
  return Number(rows[0].monto_en_mp)
}

/** Un doble del puerto que sólo sabe cambiar el monto, y falla para los ids que se le digan. */
function doble(fallaPara: string[] = []) {
  const llamadas: [string, number][] = []
  const noUsar = () => {
    throw new Error('aplicarPrecios no debería llamar esto')
  }
  const puerto: PuertoMercadoPago = {
    crearSuscripcion: noUsar,
    leerSuscripcion: noUsar,
    leerCobro: noUsar,
    buscarCobros: noUsar,
    cancelar: noUsar,
    async cambiarMonto(id, monto) {
      llamadas.push([id, monto])
      if (fallaPara.includes(id)) throw new Error('Mercado Pago respondió 500')
    },
  }
  return { puerto, llamadas }
}

describe('aplicarPrecios', () => {
  it('le aplica la suba vigente a la autorizada atrasada, y sólo a ésa', async () => {
    const ahora = await subaVigente(89900)
    await suscripcion({ estado: 'authorized', monto: 79900, preapproval: 'pa-atrasada' })
    await suscripcion({ estado: 'authorized', monto: 89900, preapproval: 'pa-al-dia' })
    await suscripcion({ estado: 'pending', monto: 79900, preapproval: 'pa-pendiente' })
    const { puerto, llamadas } = doble()

    const r = await aplicarPrecios({ cliente: owner, puerto, ahora })

    expect(llamadas).toEqual([['pa-atrasada', 89900]])
    expect(r).toEqual({ aplicadas: 1, fallidas: 0 })
    expect(await montoEnMp('pa-atrasada')).toBe(89900)
    expect(await montoEnMp('pa-pendiente')).toBe(79900)
  })

  it('antes de que la suba rija, no toca nada', async () => {
    await subaVigente(89900)
    await suscripcion({ estado: 'authorized', monto: 79900, preapproval: 'pa-todavia-no' })
    const { puerto, llamadas } = doble()

    const r = await aplicarPrecios({ cliente: owner, puerto, ahora: new Date() })

    expect(llamadas).toEqual([])
    expect(r).toEqual({ aplicadas: 0, fallidas: 0 })
  })

  it('una falla no corta el resto', async () => {
    const ahora = await subaVigente(89900)
    await suscripcion({ estado: 'authorized', monto: 79900, preapproval: 'pa-falla' })
    await suscripcion({ estado: 'authorized', monto: 79900, preapproval: 'pa-sigue' })
    const { puerto, llamadas } = doble(['pa-falla'])

    const r = await aplicarPrecios({ cliente: owner, puerto, ahora })

    expect(llamadas.map(([id]) => id)).toEqual(['pa-falla', 'pa-sigue'])
    expect(r).toEqual({ aplicadas: 1, fallidas: 1 })
    // La que falló queda con el monto viejo: mañana se reintenta sola.
    expect(await montoEnMp('pa-falla')).toBe(79900)
    expect(await montoEnMp('pa-sigue')).toBe(89900)
  })

  it('una cancelada no se toca aunque esté atrasada', async () => {
    const ahora = await subaVigente(89900)
    await suscripcion({ estado: 'authorized', monto: 79900, preapproval: 'pa-cancelada' })
    await owner.query(`UPDATE suscripciones SET cancelada_en = now() WHERE mp_preapproval_id = 'pa-cancelada'`)
    const { puerto, llamadas } = doble()

    expect(await aplicarPrecios({ cliente: owner, puerto, ahora })).toEqual({ aplicadas: 0, fallidas: 0 })
    expect(llamadas).toEqual([])
  })
})

describe('el binario (npx tsx scripts/aplicar-precios.mts)', () => {
  it('sin MP_ACCESS_TOKEN sale con código distinto de 0 y lo dice', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, MIGRATE_DATABASE_URL: urlOwner() }
    delete env.MP_ACCESS_TOKEN
    let error: { code?: number; stderr?: string } | undefined
    try {
      await ejecutar('npx', ['tsx', 'scripts/aplicar-precios.mts'], { env })
    } catch (e) {
      error = e as { code?: number; stderr?: string }
    }
    expect(error, 'tenía que fallar sin MP_ACCESS_TOKEN').toBeDefined()
    expect(error!.code).not.toBe(0)
    expect(error!.stderr).toContain('MP_ACCESS_TOKEN')
    expect(error!.stderr).not.toContain('ERR_MODULE_NOT_FOUND')
  }, 30_000)
})
