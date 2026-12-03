import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { reconciliarTodas, DIAS_DE_COBROS_TARDIOS } from './reconciliar-cobros.mts'
import type { PuertoMercadoPago } from '../lib/suscripcion/puerto'
import { urlOwner } from '../test/postgres-efimero'
import { crearTenant } from '../test/datos'

const ejecutar = promisify(execFile)

/**
 * La pasada diaria elige qué suscripciones reconciliar y no deja que una falla
 * corte el resto. La acreditación en sí es `reconciliarCobros`, probada contra
 * la base en lib/suscripcion/notificacion.test.ts: acá se inyecta un doble.
 *
 * Como `reconciliarTodas` corre como owner y ve las suscripciones de TODOS los
 * locales, cada caso corre adentro de una transacción que manda las de otros
 * archivos a una cancelación vieja (fuera de la ventana de cobros tardíos),
 * arma lo suyo y termina en ROLLBACK.
 */
const AHORA = new Date('2026-12-03T12:00:00.000Z')
const DIA = 24 * 60 * 60 * 1000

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
  await owner.query(`UPDATE suscripciones SET cancelada_en = '2000-01-01T00:00:00Z'`)
})

afterEach(async () => {
  await owner.query('ROLLBACK')
})

let secuencia = 0
async function suscripcion(e: { preapproval: string; estado: string; canceladaEn?: Date | null }) {
  const tenant = await crearTenant(owner, `reconciliar-${e.preapproval}`)
  secuencia += 1
  await owner.query(
    `INSERT INTO suscripciones
       (id, tenant_id, plan_id, mp_preapproval_id, estado_mp, monto_en_mp, payer_email, cancelada_en, creada_en)
     SELECT gen_random_uuid(), $1, id, $2, $3, 44900, 'duenio@ejemplo.test', $4,
            '2026-12-01T00:00:00Z'::timestamptz + make_interval(secs => $5)
       FROM planes_comerciales WHERE clave = 'NEGOCIO'`,
    [tenant, e.preapproval, e.estado, e.canceladaEn ?? null, secuencia],
  )
}

const noUsar = () => {
  throw new Error('reconciliarTodas no le habla al puerto: eso es de reconciliar')
}
const puerto: PuertoMercadoPago = {
  crearSuscripcion: noUsar,
  leerSuscripcion: noUsar,
  leerCobro: noUsar,
  buscarCobros: noUsar,
  cambiarMonto: noUsar,
  cancelar: noUsar,
}

describe('reconciliarTodas', () => {
  it('mira las vivas de cualquier estado y las canceladas dentro de la ventana, en orden de alta', async () => {
    await suscripcion({ preapproval: 'rc-autorizada', estado: 'authorized' })
    await suscripcion({ preapproval: 'rc-pendiente', estado: 'pending' })
    await suscripcion({
      preapproval: 'rc-cancelada-reciente',
      estado: 'canceled',
      canceladaEn: new Date(AHORA.getTime() - 10 * DIA),
    })
    await suscripcion({
      preapproval: 'rc-cancelada-vieja',
      estado: 'canceled',
      canceladaEn: new Date(AHORA.getTime() - (DIAS_DE_COBROS_TARDIOS + 1) * DIA),
    })
    const vistas: string[] = []

    const r = await reconciliarTodas({
      cliente: owner,
      puerto,
      ahora: AHORA,
      reconciliar: async (id) => {
        vistas.push(id)
        return 0
      },
    })

    expect(vistas).toEqual(['rc-autorizada', 'rc-pendiente', 'rc-cancelada-reciente'])
    expect(r).toEqual({ revisadas: 3, nuevos: 0, fallidas: 0 })
  })

  it('una falla no corta el resto, y suma los cobros nuevos', async () => {
    await suscripcion({ preapproval: 'rc-falla', estado: 'authorized' })
    await suscripcion({ preapproval: 'rc-dos', estado: 'authorized' })
    await suscripcion({ preapproval: 'rc-uno', estado: 'authorized' })
    const cobros: Record<string, number> = { 'rc-dos': 2, 'rc-uno': 1 }

    const r = await reconciliarTodas({
      cliente: owner,
      puerto,
      ahora: AHORA,
      reconciliar: async (id) => {
        if (id === 'rc-falla') throw new Error('Mercado Pago respondió 503')
        return cobros[id]
      },
    })

    expect(r).toEqual({ revisadas: 3, nuevos: 3, fallidas: 1 })
  })
})

describe('el binario (npx tsx scripts/reconciliar-cobros.mts)', () => {
  it('sin DATABASE_URL ni MP_ACCESS_TOKEN sale con código distinto de 0 y las nombra', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, MIGRATE_DATABASE_URL: urlOwner() }
    delete env.DATABASE_URL
    delete env.MP_ACCESS_TOKEN
    let error: { code?: number; stderr?: string } | undefined
    try {
      await ejecutar('npx', ['tsx', 'scripts/reconciliar-cobros.mts'], { env })
    } catch (e) {
      error = e as { code?: number; stderr?: string }
    }
    expect(error, 'tenía que fallar sin las variables').toBeDefined()
    expect(error!.code).not.toBe(0)
    expect(error!.stderr).toContain('DATABASE_URL')
    expect(error!.stderr).toContain('MP_ACCESS_TOKEN')
    expect(error!.stderr).not.toContain('ERR_MODULE_NOT_FOUND')
  }, 30_000)
})
