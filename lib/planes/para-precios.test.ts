import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import type { LineaDePlan } from './proximamente'

/**
 * Lo que la página de precios lista por plan, leído del catálogo
 * (spec 2026-12-03-funciones-por-plan, decisión 8).
 *
 * Los cambios de prueba se cargan en 2099 y se borran en el afterAll: las
 * tablas son globales, y una fila con `vigente_desde` en el pasado real le
 * cambiaría la página a cualquier otro test que la lea.
 */

const DIA = 24 * 60 * 60 * 1000
// Después de todas las migraciones (la de ARCA en Negocio rige desde que se
// aplica) y antes de las filas de prueba.
const HOY = new Date('2098-12-01T12:00:00.000Z')
const ANUNCIO = new Date('2099-01-01T00:00:00.000Z')

/** Los renglones como se leen: "Facturación ARCA (Próximamente)". */
const leidas = (lineas: LineaDePlan[] | undefined) =>
  lineas?.map((l) => (l.proximamente ? `${l.texto} (Próximamente)` : l.texto))

let owner: Client
let p: typeof import('./para-precios')
const cargadas: string[] = []

async function cargar(plan: string, funcion: string, valor: number | null, vigenteDesde: Date) {
  const { rows } = await owner.query(
    `INSERT INTO funciones_de_plan (id, plan_id, funcion, valor, anunciado_en, vigente_desde)
     SELECT gen_random_uuid(), id, $2, $3, $4, $5 FROM planes_comerciales WHERE clave = $1::clave_plan
     RETURNING id`,
    [plan, funcion, valor, ANUNCIO, vigenteDesde],
  )
  cargadas.push(rows[0].id)
}

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  process.env.DATABASE_URL = urlApp()
  p = await import('./para-precios')
})

afterAll(async () => {
  if (cargadas.length) await owner.query('DELETE FROM funciones_de_plan WHERE id = ANY($1)', [cargadas])
  await owner.end()
})

describe('incluyeDePlanes', () => {
  it('lista cada plan con las cantidades, "Todo lo del" anterior y lo que el anterior no tenía', async () => {
    const incluye = await p.incluyeDePlanes(HOY)
    expect(leidas(incluye.BASICO)).toEqual(['3 usuarios', 'Ventas, stock y caja', 'Catálogo público'])
    expect(leidas(incluye.NEGOCIO)).toEqual([
      '5 usuarios',
      'Todo lo del Básico',
      'Bot de WhatsApp',
      'Reportes',
      'Facturación ARCA (Próximamente)',
    ])
    expect(leidas(incluye.PROFESIONAL)).toEqual(['15 usuarios', 'Todo lo del Negocio', 'Facturación ARCA (Próximamente)'])
  })

  // Profesional la repite aunque diga "Todo lo del Negocio": escondida ahí
  // adentro se daría por disponible.
  it('ARCA va marcada en los dos planes que la tienen, y nada más lleva la marca', async () => {
    const incluye = await p.incluyeDePlanes(HOY)
    const marcadas = Object.entries(incluye).flatMap(([plan, lineas]) =>
      lineas.filter((l) => l.proximamente).map((l) => `${plan}: ${l.texto}`),
    )
    expect(marcadas).toEqual(['NEGOCIO: Facturación ARCA', 'PROFESIONAL: Facturación ARCA'])
  })

  it('la página ya no promete sucursales, ventas frías ni reseñas', async () => {
    const todo = Object.values(await p.incluyeDePlanes(HOY)).flatMap(leidas).join(' | ')
    expect(todo).not.toMatch(/sucursal/i)
    expect(todo).not.toContain('Seguimiento de ventas frías')
    expect(todo).not.toContain('Pedido de reseñas')
  })

  it('un recorte futuro no cambia la página antes de su fecha, y sí desde ella', async () => {
    const desde = new Date(ANUNCIO.getTime() + 30 * DIA)
    await cargar('NEGOCIO', 'usuarios', 4, desde)
    const antes = await p.incluyeDePlanes(new Date(desde.getTime() - 1))
    expect(leidas(antes.NEGOCIO)?.[0]).toBe('5 usuarios')
    const despues = await p.incluyeDePlanes(desde)
    expect(leidas(despues.NEGOCIO)?.[0]).toBe('4 usuarios')
  })

  it('una cantidad ilimitada se escribe "Usuarios ilimitados"', async () => {
    const desde = new Date(ANUNCIO.getTime() + 60 * DIA)
    await cargar('PROFESIONAL', 'usuarios', null, desde)
    const incluye = await p.incluyeDePlanes(desde)
    expect(leidas(incluye.PROFESIONAL)?.[0]).toBe('Usuarios ilimitados')
    expect(leidas((await p.incluyeDePlanes(HOY)).PROFESIONAL)?.[0]).toBe('15 usuarios')
  })

  // "Todo lo del Negocio" sólo es verdad si Profesional tiene todo lo que da
  // Negocio. Con reportes apagado en Profesional dejaría de serlo: la tarjeta
  // pasa a listar sus interruptores uno por uno, sin la línea acumulativa.
  it('si el plan no tiene todo lo del anterior, no dice "Todo lo del": lista lo suyo', async () => {
    const desde = new Date(ANUNCIO.getTime() + 90 * DIA)
    await cargar('PROFESIONAL', 'reportes', 0, desde)
    const incluye = await p.incluyeDePlanes(desde)
    expect(leidas(incluye.PROFESIONAL)?.slice(1)).toEqual([
      'Ventas, stock y caja',
      'Catálogo público',
      'Bot de WhatsApp',
      'Facturación ARCA (Próximamente)',
    ])
    // Negocio sí tiene todo lo del Básico: sigue acumulando. (Su cantidad la
    // cambió el caso del recorte de arriba, que también rige en esta fecha.)
    expect(leidas(incluye.NEGOCIO)?.slice(1)).toEqual([
      'Todo lo del Básico',
      'Bot de WhatsApp',
      'Reportes',
      'Facturación ARCA (Próximamente)',
    ])
  })
})
