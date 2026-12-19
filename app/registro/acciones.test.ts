import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { crearTenant, crearUsuario } from '@/test/datos'
import { avisosFalso } from '@/test/avisos-falso'
import type { EstadoRegistro } from './acciones'

/**
 * Las server actions de /registro contra la base de verdad, conectando como la
 * app. Los mails van al doble del puerto (`usarAvisos`), y la IP sale del
 * header que se mockea: cada caso usa la suya para no compartir cupo del freno
 * con los demás.
 */

const estado = vi.hoisted(() => ({ ip: '' }))

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': estado.ip, 'x-forwarded-proto': 'https' }),
}))

let registrarse: typeof import('./acciones').registrarse
let reenviarConfirmacion: typeof import('./acciones').reenviarConfirmacion
let comprobarSubdominio: typeof import('./acciones').comprobarSubdominio
let usarAvisos: typeof import('@/lib/avisos').usarAvisos
let MAXIMO: number
let MENSAJE_FRENO: string
let MENSAJE_ENVIO: string
let owner: Client

// Propio del test y no importado: acciones.ts es 'use server' y sólo puede
// exportar funciones async (test/use-server.test.ts).
const INICIAL: EstadoRegistro = { fase: 'formulario', error: null, campo: null }

let n = 0
const sufijo = Date.now().toString(36)
function unico(prefijo: string): string {
  n += 1
  return `${prefijo}-${sufijo}-${n}`
}

function formulario(cambios: Record<string, string> = {}): FormData {
  const campos: Record<string, string> = {
    nombreNegocio: 'Celulares Flor',
    subdominio: unico('reg'),
    rubro: 'celulares',
    duenioNombre: 'Flor Gómez',
    email: `${unico('flor')}@ejemplo.test`,
    clave: 'la-clave-del-formulario',
    planId: '',
    ...cambios,
  }
  const datos = new FormData()
  for (const [k, v] of Object.entries(campos)) datos.set(k, v)
  return datos
}

async function pendientesDe(email: string): Promise<number> {
  const { rows } = await owner.query('SELECT count(*)::int AS n FROM registros_pendientes WHERE email = $1', [
    email.toLowerCase(),
  ])
  return rows[0].n
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  process.env.DOMINIO_BASE = 'arandano.test'
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  ;({ registrarse, reenviarConfirmacion, comprobarSubdominio } = await import('./acciones'))
  ;({ usarAvisos } = await import('@/lib/avisos'))
  ;({ MAXIMO_REGISTROS_POR_HORA: MAXIMO, MENSAJE_FRENO } = await import('@/lib/registro/limite'))
  ;({ MENSAJE_ENVIO } = await import('@/lib/registro/mails'))
})

afterAll(async () => {
  usarAvisos(null)
  await owner.end()
})

afterEach(() => {
  usarAvisos(null)
})

describe('registrarse', () => {
  it('un alta buena muestra "Revisá tu mail" con el mail tal como se tipeó, y el mail sale', async () => {
    estado.ip = '10.6.0.1'
    const avisos = avisosFalso()
    usarAvisos(avisos)
    const email = `${unico('Flor')}@Ejemplo.test`

    const r = await registrarse(INICIAL, formulario({ email: `  ${email} ` }))

    expect(r).toEqual({ fase: 'enviado', email })
    expect(avisos.enviados).toHaveLength(1)
    expect(await pendientesDe(email)).toBe(1)
  })

  it('la respuesta es la misma para un mail nuevo que para uno que ya es dueño de un local', async () => {
    estado.ip = '10.6.0.2'
    const avisos = avisosFalso()
    usarAvisos(avisos)
    const existente = unico('existente')
    const emailDuenio = `${unico('duenia')}@ejemplo.test`
    const tenantId = await crearTenant(owner, existente)
    await crearUsuario(owner, tenantId, emailDuenio, 'DUENO')
    const emailNuevo = `${unico('nueva')}@ejemplo.test`

    const nuevo = await registrarse(INICIAL, formulario({ email: emailNuevo }))
    const duenio = await registrarse(INICIAL, formulario({ email: emailDuenio }))

    // Iguales salvo el mail que la persona tipeó, que es lo único que muestran.
    expect(nuevo).toEqual({ fase: 'enviado', email: emailNuevo })
    expect(duenio).toEqual({ fase: 'enviado', email: emailDuenio })
    expect({ ...duenio, email: '' }).toEqual({ ...nuevo, email: '' })
    // La dirección del local existente viaja sólo en el mail, nunca a la página.
    expect(JSON.stringify(duenio)).not.toContain(existente)
    expect(avisos.enviados).toHaveLength(2)
  })

  it('el honeypot completo responde igual que un alta buena, sin guardar, mandar ni gastar cupo', async () => {
    estado.ip = '10.6.0.3'
    const avisos = avisosFalso()
    usarAvisos(avisos)
    const email = `${unico('bot')}@ejemplo.test`

    const r = await registrarse(INICIAL, formulario({ email, 'sitio-web': 'https://spam.example' }))

    expect(r).toEqual({ fase: 'enviado', email })
    expect(avisos.enviados).toHaveLength(0)
    expect(await pendientesDe(email)).toBe(0)
    // El cupo de esa IP sigue entero: las MAXIMO altas de verdad entran.
    for (let i = 0; i < MAXIMO; i++) {
      expect((await registrarse(INICIAL, formulario())).fase).toBe('enviado')
    }
  })

  it('una validación vuelve al formulario con el campo que falló y no gasta cupo', async () => {
    estado.ip = '10.6.0.4'
    usarAvisos(avisosFalso())

    const r = await registrarse(INICIAL, formulario({ subdominio: 'Con Espacios' }))
    expect(r).toMatchObject({ fase: 'formulario', campo: 'subdominio' })
    expect(r.fase === 'formulario' && r.error).toMatch(/dirección/)

    const sinPlan = await registrarse(INICIAL, formulario({ planId: 'no-es-un-plan' }))
    expect(sinPlan).toMatchObject({ fase: 'formulario', campo: 'planId' })

    for (let i = 0; i < MAXIMO; i++) {
      expect((await registrarse(INICIAL, formulario())).fase).toBe('enviado')
    }
  })

  it('frena el alta que pasa del máximo por hora desde la misma IP, y reenviar cuenta contra el mismo cupo', async () => {
    estado.ip = '10.6.0.5'
    usarAvisos(avisosFalso())

    for (let i = 0; i < MAXIMO; i++) {
      expect((await registrarse(INICIAL, formulario())).fase).toBe('enviado')
    }
    const email = `${unico('frenada')}@ejemplo.test`
    const frenada = await registrarse(INICIAL, formulario({ email }))
    expect(frenada).toEqual({ fase: 'formulario', error: MENSAJE_FRENO, campo: null })
    expect(await pendientesDe(email)).toBe(0)

    expect(await reenviarConfirmacion(email)).toEqual({ ok: false, error: MENSAJE_FRENO })

    // Otra IP no comparte el cubo.
    estado.ip = '10.6.0.6'
    expect((await registrarse(INICIAL, formulario())).fase).toBe('enviado')
  })

  it('si el mail no sale, la pantalla lo dice y ofrece reintentar con reenviar', async () => {
    estado.ip = '10.6.0.7'
    usarAvisos(avisosFalso({ falla: new Error('knock caído') }))
    const email = `${unico('sin-mail')}@ejemplo.test`

    const r = await registrarse(INICIAL, formulario({ email }))

    expect(r).toEqual({ fase: 'sin-envio', email, error: MENSAJE_ENVIO })
    // El pendiente queda: el reintento lo reenvía sin volver a pedir los datos.
    expect(await pendientesDe(email)).toBe(1)

    const avisos = avisosFalso()
    usarAvisos(avisos)
    expect(await reenviarConfirmacion(email)).toEqual({ ok: true })
    expect(avisos.enviados).toHaveLength(1)
  })
})

describe('reenviarConfirmacion', () => {
  it('responde igual para un mail con pendiente, uno que ya es dueño y uno que no existe', async () => {
    estado.ip = '10.6.1.1'
    const avisos = avisosFalso()
    usarAvisos(avisos)
    const conPendiente = `${unico('pendiente')}@ejemplo.test`
    await registrarse(INICIAL, formulario({ email: conPendiente }))
    const existente = unico('existente')
    const emailDuenio = `${unico('duenia')}@ejemplo.test`
    await crearUsuario(owner, await crearTenant(owner, existente), emailDuenio, 'DUENO')

    const respuestas = [
      await reenviarConfirmacion(conPendiente),
      await reenviarConfirmacion(emailDuenio),
      await reenviarConfirmacion(`${unico('nadie')}@ejemplo.test`),
    ]

    expect(respuestas).toEqual([{ ok: true }, { ok: true }, { ok: true }])
    expect(JSON.stringify(respuestas)).not.toContain(existente)
  })

  it('un argumento que no es texto no rompe ni llega a la base', async () => {
    estado.ip = '10.6.1.2'
    usarAvisos(avisosFalso())
    const r = await reenviarConfirmacion(42 as unknown as string)
    expect(r).toMatchObject({ ok: false })
  })
})

describe('comprobarSubdominio', () => {
  it('libre, tomado o inválido; sin mandar nada', async () => {
    const avisos = avisosFalso()
    usarAvisos(avisos)
    const existente = unico('tomado')
    await crearTenant(owner, existente)

    expect(await comprobarSubdominio(unico('libre'))).toEqual({ estado: 'disponible' })
    expect(await comprobarSubdominio(existente)).toEqual({ estado: 'tomado' })
    expect(await comprobarSubdominio('ab')).toMatchObject({ estado: 'invalido' })
    expect(await comprobarSubdominio('admin')).toMatchObject({ estado: 'invalido' })
    expect(await comprobarSubdominio(7 as unknown as string)).toMatchObject({ estado: 'invalido' })
    expect(avisos.enviados).toHaveLength(0)
  })

  it('no gasta cupo del freno del registro', async () => {
    estado.ip = '10.6.2.1'
    usarAvisos(avisosFalso())
    for (let i = 0; i < MAXIMO * 3; i++) await comprobarSubdominio(unico('tecla'))
    expect((await registrarse(INICIAL, formulario())).fase).toBe('enviado')
  })
})
