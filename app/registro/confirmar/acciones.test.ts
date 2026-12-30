import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { createHash } from 'node:crypto'
import { Client } from 'pg'
import { isRedirectError } from 'next/dist/client/components/redirect-error'
import { getURLFromRedirectError } from 'next/dist/client/components/redirect'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { crearTenant } from '@/test/datos'
import { avisosFalso } from '@/test/avisos-falso'
import type { PiezasDeOrigen } from '@/lib/auth/origen'
import type { EstadoConfirmacion } from './acciones'

/**
 * La server action de /registro/confirmar contra la base de verdad,
 * conectando como la app. Los pendientes se crean con `registrar` (el mismo
 * camino que el formulario) y el token se lee del link del mail, como lo
 * recibiría la persona.
 */

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-proto': 'https' }),
}))

let confirmarRegistro: typeof import('./acciones').confirmarRegistro
let registrar: typeof import('@/lib/registro/registrar').registrar
let log: typeof import('@/lib/observabilidad/log').log
let owner: Client

// Propio del test: acciones.ts es 'use server' y sólo exporta funciones async.
const INICIAL: EstadoConfirmacion = { fase: 'confirmar' }
const ORIGEN: PiezasDeOrigen = { protocolo: 'https', dominioBase: 'arandano.test', puerto: '' }

let n = 0
const sufijo = Date.now().toString(36)
function unico(prefijo: string): string {
  n += 1
  return `${prefijo}-${sufijo}-${n}`
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')

/** Un pendiente nuevo, como lo deja el formulario. Devuelve el token del mail. */
async function pendiente(cambios: { planId?: string | null; email?: string } = {}) {
  const avisos = avisosFalso()
  const subdominio = unico('conf')
  const email = cambios.email ?? `${unico('flor')}@ejemplo.test`
  const r = await registrar(
    {
      nombreNegocio: 'Celulares Flor',
      subdominio,
      rubro: 'celulares',
      duenioNombre: 'Flor Gómez',
      email,
      clave: 'la-clave-del-formulario',
      planId: cambios.planId ?? null,
    },
    { avisos, origen: ORIGEN },
  )
  expect(r).toEqual({ ok: true })
  const token = new URL(avisos.enviados[0].datos.link).searchParams.get('token')!
  return { token, subdominio, email }
}

function datos(campos: Record<string, string>): FormData {
  const d = new FormData()
  for (const [k, v] of Object.entries(campos)) d.set(k, v)
  return d
}

/** La URL a la que redirige la action, o falla si no redirige. */
async function destino(promesa: Promise<unknown>): Promise<URL> {
  try {
    await promesa
  } catch (e) {
    if (isRedirectError(e)) return new URL(getURLFromRedirectError(e))
    throw e
  }
  throw new Error('la action no redirigió')
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  process.env.DOMINIO_BASE = 'arandano.test'
  delete process.env.PUERTO_PUBLICO
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  ;({ confirmarRegistro } = await import('./acciones'))
  ;({ registrar } = await import('@/lib/registro/registrar'))
  ;({ log } = await import('@/lib/observabilidad/log'))
})

afterAll(async () => {
  await owner.end()
})

describe('confirmarRegistro', () => {
  it('ok: crea el negocio y manda al login del local con el mail precargado', async () => {
    const { token, subdominio, email } = await pendiente({ email: `${unico('Flor')}@Ejemplo.TEST` })

    const url = await destino(confirmarRegistro(INICIAL, datos({ token })))

    // Absoluta y a OTRO host: el local nace en su subdominio, no en el ápex.
    expect(url.origin).toBe(`https://${subdominio}.arandano.test`)
    expect(url.pathname).toBe('/login')
    expect(url.searchParams.get('email')).toBe(email.toLowerCase())
    expect(url.searchParams.has('siguiente')).toBe(false)
    const { rows } = await owner.query('SELECT estado FROM tenants WHERE subdominio = $1', [subdominio])
    expect(rows).toEqual([{ estado: 'TRIAL' }])
  })

  it('ok con plan elegido: el login sigue a /suscripcion?plan=<id>', async () => {
    const { rows: planes } = await owner.query('SELECT id FROM planes_comerciales WHERE activo ORDER BY orden LIMIT 1')
    const { token } = await pendiente({ planId: planes[0].id })

    const url = await destino(confirmarRegistro(INICIAL, datos({ token })))

    expect(url.searchParams.get('siguiente')).toBe(`/suscripcion?plan=${planes[0].id}`)
    expect(url.searchParams.get('email')).toBeTruthy()
  })

  it('segundo click (ya confirmado): al login del local igual, sin mail ni siguiente', async () => {
    const { rows: planes } = await owner.query('SELECT id FROM planes_comerciales WHERE activo ORDER BY orden LIMIT 1')
    const { token, subdominio } = await pendiente({ planId: planes[0].id })
    await destino(confirmarRegistro(INICIAL, datos({ token })))

    const url = await destino(confirmarRegistro(INICIAL, datos({ token })))

    expect(url.href).toBe(`https://${subdominio}.arandano.test/login`)
  })

  it('token vencido: la pantalla de "el link venció"', async () => {
    const { token, subdominio } = await pendiente()
    await owner.query(`UPDATE registros_pendientes SET vence_en = now() - interval '1 minute' WHERE token_hash = $1`, [
      sha256(token),
    ])

    expect(await confirmarRegistro(INICIAL, datos({ token }))).toEqual({ fase: 'vencido' })
    const { rows } = await owner.query('SELECT 1 FROM tenants WHERE subdominio = $1', [subdominio])
    expect(rows).toHaveLength(0)
  })

  it.each([
    ['desconocido', datos({ token: 'no-es-un-token-de-nadie' })],
    ['vacío', datos({ token: '' })],
    ['ausente', datos({})],
  ])('token %s: la misma pantalla que vencido', async (_caso, formulario) => {
    expect(await confirmarRegistro(INICIAL, formulario)).toEqual({ fase: 'vencido' })
  })

  it('subdominio tomado entre medio: pide otro, y con el mismo token confirma en el acto', async () => {
    const { token, subdominio, email } = await pendiente()
    await crearTenant(owner, subdominio)

    const tomado = await confirmarRegistro(INICIAL, datos({ token }))
    expect(tomado).toEqual({ fase: 'tomado', subdominio, error: null })

    const otro = unico('otro')
    const url = await destino(confirmarRegistro(tomado, datos({ token, subdominio: otro })))
    expect(url.origin).toBe(`https://${otro}.arandano.test`)
    expect(url.searchParams.get('email')).toBe(email)
  })

  it('el reintento con otro tomado vuelve a pedir, nombrando el nuevo', async () => {
    const { token, subdominio } = await pendiente()
    await crearTenant(owner, subdominio)
    const otro = unico('otro')
    await crearTenant(owner, otro)

    const tomado = await confirmarRegistro(INICIAL, datos({ token }))
    expect(await confirmarRegistro(tomado, datos({ token, subdominio: otro }))).toEqual({
      fase: 'tomado',
      subdominio: otro,
      error: null,
    })
  })

  it.each([
    ['reservado', 'www', '"www" está reservado para uso interno'],
    ['corto', 'ab', 'Tiene que tener entre 3 y 63 caracteres'],
    ['vacío', '', 'Tiene que tener entre 3 y 63 caracteres'],
  ])('subdominio nuevo %s: el campo de nuevo, con el motivo', async (_caso, nuevo, mensaje) => {
    const { token, subdominio } = await pendiente()
    await crearTenant(owner, subdominio)
    const tomado = await confirmarRegistro(INICIAL, datos({ token }))

    const r = await confirmarRegistro(tomado, datos({ token, subdominio: nuevo }))

    // Sigue nombrando el que se tomó: el inválido no es "de nadie".
    expect(r).toEqual({ fase: 'tomado', subdominio, error: mensaje })
  })

  it('no deja el token ni el mail en el log', async () => {
    const { token, email } = await pendiente()
    const espias = [vi.spyOn(log, 'info'), vi.spyOn(log, 'warn'), vi.spyOn(log, 'error')]
    const consola = [vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]

    await destino(confirmarRegistro(INICIAL, datos({ token })))

    const escrito = JSON.stringify([...espias, ...consola].flatMap((e) => e.mock.calls))
    expect(escrito).not.toContain(token)
    expect(escrito).not.toContain(email)
    for (const e of [...espias, ...consola]) e.mockRestore()
  })
})
