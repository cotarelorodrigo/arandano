import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { DIAS_DE_AVISO_DE_PRECIO } from './acceso'

/**
 * El precio vigente y la suba anunciada, leídos de `precios_de_plan`
 * (spec 2026-12-02-suscripcion-mercado-pago, *Modelo de datos*).
 *
 * La suba se carga en 2099 y se borra en el afterAll: la tabla es global, y
 * una fila con `vigente_desde` en el pasado real le cambiaría el precio
 * vigente a cualquier otro test que lo lea.
 */

const DIA = 24 * 60 * 60 * 1000
const AHORA = new Date('2099-01-10T12:00:00.000Z')
const DESDE = new Date(AHORA.getTime() + DIAS_DE_AVISO_DE_PRECIO * DIA)

let owner: Client
let p: typeof import('./precios')
let subaId: string

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  process.env.DATABASE_URL = urlApp()
  p = await import('./precios')
  const { rows } = await owner.query(
    `INSERT INTO precios_de_plan (id, plan_id, monto, anunciado_en, vigente_desde)
     SELECT gen_random_uuid(), id, 49900, $1, $2 FROM planes_comerciales WHERE clave = 'NEGOCIO'
     RETURNING id`,
    [AHORA, DESDE],
  )
  subaId = rows[0].id
})

afterAll(async () => {
  await owner.query('DELETE FROM precios_de_plan WHERE id = $1', [subaId])
  await owner.end()
})

describe('preciosDePlanes', () => {
  it('los tres planes activos, en orden, con el precio de la carga inicial', async () => {
    const planes = await p.preciosDePlanes(new Date('2026-12-02T12:00:00.000Z'))
    expect(planes.map((x) => [x.clave, x.vigente])).toEqual([
      ['BASICO', 24900],
      ['NEGOCIO', 44900],
      ['PROFESIONAL', 79900],
    ])
    expect(planes[0].nombre).toBeTruthy()
    expect(planes[0].planId).toMatch(/[0-9a-f-]{36}/)
  })

  it('con una suba a +30 días: vigente el viejo, próximo la suba', async () => {
    const negocio = (await p.preciosDePlanes(AHORA)).find((x) => x.clave === 'NEGOCIO')!
    expect(negocio.vigente).toBe(44900)
    expect(negocio.proximo).toEqual({ monto: 49900, desde: DESDE })
    const basico = (await p.preciosDePlanes(AHORA)).find((x) => x.clave === 'BASICO')!
    expect(basico.proximo).toBeNull()
  })

  it('a +31 días: vigente la suba, sin próximo', async () => {
    const negocio = (await p.preciosDePlanes(new Date(AHORA.getTime() + 31 * DIA))).find(
      (x) => x.clave === 'NEGOCIO',
    )!
    expect(negocio.vigente).toBe(49900)
    expect(negocio.proximo).toBeNull()
  })

  it('justo en vigente_desde ya rige la suba', async () => {
    const negocio = (await p.preciosDePlanes(DESDE)).find((x) => x.clave === 'NEGOCIO')!
    expect(negocio.vigente).toBe(49900)
  })

  it('un plan apagado no aparece', async () => {
    await owner.query(`UPDATE planes_comerciales SET activo = false WHERE clave = 'BASICO'`)
    try {
      const claves = (await p.preciosDePlanes(AHORA)).map((x) => x.clave)
      expect(claves).toEqual(['NEGOCIO', 'PROFESIONAL'])
    } finally {
      await owner.query(`UPDATE planes_comerciales SET activo = true WHERE clave = 'BASICO'`)
    }
  })
})
