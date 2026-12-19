import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { Client } from 'pg'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { crearTenant, crearUsuario } from '@/test/datos'
import { avisosFalso } from '@/test/avisos-falso'
import { VARIABLES_DE_WORKFLOW, WORKFLOW_CONFIRMAR_REGISTRO, WORKFLOW_YA_TENES_NEGOCIO } from '@/lib/avisos/puerto'
import type { PiezasDeOrigen } from '@/lib/auth/origen'

/**
 * lib/registro/ contra la base de verdad, conectando como la app. Los mails no
 * salen: van al doble del puerto (`test/avisos-falso.ts`), y se leen de ahí el
 * link y el token tal como los recibiría la persona.
 */

// Imports dinámicos: lib/db.ts construye su pool al importarse leyendo
// DATABASE_URL, que tiene que estar puesta antes.
let registrar: typeof import('./registrar').registrar
let reenviar: typeof import('./reenviar').reenviar
let confirmar: typeof import('./confirmar').confirmar
let estadoDelToken: typeof import('./confirmar').estadoDelToken
let conFreno: typeof import('./limite').conFreno
let registroBloqueado: typeof import('./limite').registroBloqueado
let authParaTenant: typeof import('@/lib/auth/para-tenant').authParaTenant
let log: typeof import('@/lib/observabilidad/log').log

let owner: Client
let n = 0
const sufijo = Date.now().toString(36)
function unico(prefijo: string): string {
  n += 1
  return `${prefijo}-${sufijo}-${n}`
}

// Dev: http y puerto. Lo que importa es que los links salgan de estas piezas
// y no de un `https://` cableado.
const ORIGEN: PiezasDeOrigen = { protocolo: 'http', dominioBase: 'arandano.test', puerto: ':3000' }
const CLAVE = 'la-clave-del-formulario'

function entrada(cambios: Partial<import('./registrar').EntradaRegistro> = {}) {
  return {
    nombreNegocio: 'Celulares Flor',
    subdominio: unico('reg'),
    rubro: 'celulares',
    duenioNombre: 'Flor Gómez',
    email: `${unico('flor')}@ejemplo.test`,
    clave: CLAVE,
    planId: null as string | null,
    ...cambios,
  }
}

function tokenDelLink(link: string): string {
  const token = new URL(link).searchParams.get('token')
  expect(token).toBeTruthy()
  return token!
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')

/** Un local existente con un dueño: el caso "ya tenés un negocio". */
async function localConDuenio(): Promise<{ subdominio: string; email: string }> {
  const subdominio = unico('existente')
  const email = `${unico('duenia')}@ejemplo.test`
  const tenantId = await crearTenant(owner, subdominio)
  await crearUsuario(owner, tenantId, email, 'DUENO')
  return { subdominio, email }
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  ;({ registrar } = await import('./registrar'))
  ;({ reenviar } = await import('./reenviar'))
  ;({ confirmar, estadoDelToken } = await import('./confirmar'))
  ;({ conFreno, registroBloqueado } = await import('./limite'))
  ;({ authParaTenant } = await import('@/lib/auth/para-tenant'))
  ;({ log } = await import('@/lib/observabilidad/log'))
})

afterAll(async () => {
  await owner.end()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('registrar', () => {
  it('manda el mail de confirmación con un link que crea el negocio, y la clave del formulario entra', async () => {
    const avisos = avisosFalso()
    const e = entrada({ email: `${unico('Flor')}@Ejemplo.TEST` })
    expect(await registrar(e, { avisos, origen: ORIGEN })).toEqual({ ok: true })

    expect(avisos.enviados).toHaveLength(1)
    const [envio] = avisos.enviados
    expect(envio.workflow).toBe(WORKFLOW_CONFIRMAR_REGISTRO)
    expect(envio.destinatario.email).toBe(e.email.toLowerCase())
    // Exactamente las variables que la plantilla de Knock conoce.
    expect(Object.keys(envio.datos).sort()).toEqual([...VARIABLES_DE_WORKFLOW[WORKFLOW_CONFIRMAR_REGISTRO]].sort())
    expect(envio.datos.negocio).toBe('Celulares Flor')
    expect(envio.datos.direccion).toBe(`${e.subdominio}.arandano.test`)
    expect(envio.datos.link).toMatch(/^http:\/\/arandano\.test:3000\/registro\/confirmar\?token=/)

    // El token viaja sólo en el link; la base guarda su sha256, y el
    // destinatario de Knock es efímero, atado al pendiente.
    const token = tokenDelLink(envio.datos.link)
    expect(Buffer.from(token, 'base64url')).toHaveLength(32)
    const { rows } = await owner.query('SELECT * FROM registros_pendientes WHERE token_hash = $1', [sha256(token)])
    expect(rows).toHaveLength(1)
    expect(envio.destinatario.id).toBe(`registro:${rows[0].id}`)
    expect(rows[0].email).toBe(e.email.toLowerCase())
    expect(rows[0].modulos).toBe('{ORDENES_DE_TRABAJO}')
    expect(rows[0].password_hash).not.toContain(CLAVE)

    expect(await estadoDelToken(token)).toEqual({
      estado: 'pendiente',
      nombreNegocio: 'Celulares Flor',
      subdominio: e.subdominio,
    })

    const confirmado = await confirmar(token)
    expect(confirmado).toEqual({
      resultado: 'ok',
      subdominio: e.subdominio,
      email: e.email.toLowerCase(),
      planId: null,
    })

    const { rows: t } = await owner.query('SELECT id FROM tenants WHERE subdominio = $1', [e.subdominio])
    const r = await authParaTenant(t[0].id, `http://${e.subdominio}.arandano.test:3000`).api.signInEmail({
      body: { email: e.email.toLowerCase(), password: CLAVE },
      asResponse: true,
    })
    expect(r.status).toBe(200)
  })

  it('"otro comercio" nace sin módulos', async () => {
    const avisos = avisosFalso()
    const e = entrada({ rubro: 'otro' })
    expect(await registrar(e, { avisos, origen: ORIGEN })).toEqual({ ok: true })
    const token = tokenDelLink(avisos.enviados[0].datos.link)
    const { rows } = await owner.query('SELECT modulos FROM registros_pendientes WHERE token_hash = $1', [sha256(token)])
    expect(rows[0].modulos).toBe('{}')
  })

  it('guarda el plan elegido y confirmar lo devuelve', async () => {
    const { rows: planes } = await owner.query('SELECT id FROM planes_comerciales WHERE activo ORDER BY orden LIMIT 1')
    const avisos = avisosFalso()
    const e = entrada({ planId: planes[0].id })
    expect(await registrar(e, { avisos, origen: ORIGEN })).toEqual({ ok: true })
    const confirmado = await confirmar(tokenDelLink(avisos.enviados[0].datos.link))
    expect(confirmado).toMatchObject({ resultado: 'ok', planId: planes[0].id })
  })

  it('con un mail que ya es dueño manda el otro mail, y la respuesta es idéntica', async () => {
    const existente = await localConDuenio()

    const avisosNuevo = avisosFalso()
    const nuevo = await registrar(entrada(), { avisos: avisosNuevo, origen: ORIGEN })

    const avisos = avisosFalso()
    const e = entrada({ email: existente.email.toUpperCase() })
    const conNegocio = await registrar(e, { avisos, origen: ORIGEN })

    expect(conNegocio).toEqual(nuevo)
    expect(JSON.stringify(conNegocio)).not.toContain(existente.subdominio)

    expect(avisos.enviados).toHaveLength(1)
    const [envio] = avisos.enviados
    expect(envio.workflow).toBe(WORKFLOW_YA_TENES_NEGOCIO)
    expect(envio.destinatario.email).toBe(existente.email)
    expect(envio.datos.direccion).toBe(`${existente.subdominio}.arandano.test`)
    expect(envio.datos.link).toBe(`http://${existente.subdominio}.arandano.test:3000/login`)
    expect(Object.keys(envio.datos).sort()).toEqual([...VARIABLES_DE_WORKFLOW[WORKFLOW_YA_TENES_NEGOCIO]].sort())

    // No quedó ningún pendiente: un mail es una prueba.
    const { rows } = await owner.query('SELECT 1 FROM registros_pendientes WHERE email = $1', [existente.email])
    expect(rows).toHaveLength(0)
  })

  describe('validaciones: no tocan la base ni mandan nada', () => {
    it.each([
      ['nombreNegocio', { nombreNegocio: '   ' }],
      ['nombreNegocio', { nombreNegocio: 'x'.repeat(101) }],
      ['subdominio', { subdominio: 'www' }],
      ['subdominio', { subdominio: 'Con Espacios' }],
      ['subdominio', { subdominio: 'ab' }],
      ['rubro', { rubro: 'veterinaria' }],
      ['rubro', { rubro: 'toString' }],
      ['duenioNombre', { duenioNombre: '' }],
      ['email', { email: 'sin-arroba' }],
      ['email', { email: '   ' }],
      ['clave', { clave: '1234567' }],
      ['clave', { clave: 'x'.repeat(129) }],
      ['planId', { planId: 'no-es-un-uuid' }],
      ['planId', { planId: '00000000-0000-0000-0000-000000000000' }],
    ] as const)('%s inválido: %j', async (campo, cambios) => {
      const avisos = avisosFalso()
      const e = entrada(cambios as Partial<import('./registrar').EntradaRegistro>)
      const r = await registrar(e, { avisos, origen: ORIGEN })
      expect(r).toMatchObject({ ok: false, motivo: 'validacion', campo })
      if (!r.ok) expect(r.error).toBeTruthy()
      expect(avisos.enviados).toHaveLength(0)
      const { rows } = await owner.query('SELECT 1 FROM registros_pendientes WHERE email = $1', [
        e.email.trim().toLowerCase(),
      ])
      expect(rows).toHaveLength(0)
    })

    it('una dirección que ya es de un local se rechaza en el campo, sin pendiente ni mail', async () => {
      const existente = await localConDuenio()
      const avisos = avisosFalso()
      const e = entrada({ subdominio: existente.subdominio })
      const r = await registrar(e, { avisos, origen: ORIGEN })
      expect(r).toEqual({
        ok: false,
        motivo: 'validacion',
        campo: 'subdominio',
        error: 'Esa dirección ya está tomada. Elegí otra.',
      })
      expect(avisos.enviados).toHaveLength(0)
      const { rows } = await owner.query('SELECT 1 FROM registros_pendientes WHERE email = $1', [e.email])
      expect(rows).toHaveLength(0)
    })

    it('un plan apagado no se puede elegir', async () => {
      // `clave` es un enum sin valores libres, así que no hay cómo sumar un
      // plan apagado de prueba: se apaga uno existente y se lo prende al final.
      const { rows: planes } = await owner.query('SELECT id FROM planes_comerciales ORDER BY orden LIMIT 1')
      await owner.query('UPDATE planes_comerciales SET activo = false WHERE id = $1', [planes[0].id])
      try {
        const r = await registrar(entrada({ planId: planes[0].id }), { avisos: avisosFalso(), origen: ORIGEN })
        expect(r).toMatchObject({ ok: false, motivo: 'validacion', campo: 'planId' })
      } finally {
        await owner.query('UPDATE planes_comerciales SET activo = true WHERE id = $1', [planes[0].id])
      }
    })
  })

  describe('cuando Knock falla', () => {
    it('ok:false con mensaje, el pendiente queda, el freno se revierte y el log lleva sólo el id', async () => {
      const espia = vi.spyOn(log, 'error')
      const avisos = avisosFalso({ falla: new Error('knock caído') })
      const ip = unico('ip')
      const e = entrada()

      const r = await conFreno(ip, () => registrar(e, { avisos, origen: ORIGEN }))
      expect(r).toMatchObject({ ok: false, motivo: 'envio' })
      if (!r.ok) expect(r.error).toMatch(/mail/i)

      const { rows } = await owner.query('SELECT id FROM registros_pendientes WHERE email = $1', [e.email])
      expect(rows).toHaveLength(1)

      // El freno no se gastó: cinco más entran enteros.
      for (let i = 0; i < 5; i++) {
        expect(await conFreno(ip, async () => ({ ok: true as const }))).toEqual({ ok: true })
      }
      expect(registroBloqueado(ip)).toBe(true)

      expect(espia).toHaveBeenCalledTimes(1)
      const [, atributos] = espia.mock.calls[0]
      expect(atributos).toEqual({ pendienteId: rows[0].id })
      const todo = JSON.stringify(espia.mock.calls[0])
      for (const dato of [e.email, e.nombreNegocio, e.duenioNombre, e.subdominio]) expect(todo).not.toContain(dato)
    })

    it('la falla es idéntica con un mail que ya es dueño, y no deja el subdominio en el log', async () => {
      const espia = vi.spyOn(log, 'error')
      const existente = await localConDuenio()
      const avisos = avisosFalso({ falla: new Error('knock caído') })

      const nuevo = await registrar(entrada(), { avisos, origen: ORIGEN })
      const conNegocio = await registrar(entrada({ email: existente.email }), { avisos, origen: ORIGEN })
      expect(conNegocio).toEqual(nuevo)

      const todo = JSON.stringify(espia.mock.calls)
      expect(todo).not.toContain(existente.subdominio)
      expect(todo).not.toContain(existente.email)
    })
  })
})

describe('reenviar', () => {
  it('con un pendiente vivo rota el token: el link viejo deja de servir y el nuevo crea el negocio', async () => {
    const avisos = avisosFalso()
    const e = entrada()
    await registrar(e, { avisos, origen: ORIGEN })
    const viejo = tokenDelLink(avisos.enviados[0].datos.link)

    expect(await reenviar(e.email.toUpperCase(), { avisos, origen: ORIGEN })).toEqual({ ok: true })
    expect(avisos.enviados).toHaveLength(2)
    const envio = avisos.enviados[1]
    expect(envio.workflow).toBe(WORKFLOW_CONFIRMAR_REGISTRO)
    expect(envio.datos.negocio).toBe(e.nombreNegocio)
    expect(envio.datos.direccion).toBe(`${e.subdominio}.arandano.test`)
    const nuevo = tokenDelLink(envio.datos.link)
    expect(nuevo).not.toBe(viejo)

    expect(await confirmar(viejo)).toEqual({ resultado: 'inexistente' })
    expect(await confirmar(nuevo)).toMatchObject({ resultado: 'ok', subdominio: e.subdominio })
  })

  it('responde igual con mail nuevo, con mail de dueño y con mail desconocido', async () => {
    const existente = await localConDuenio()
    const conPendiente = entrada()
    await registrar(conPendiente, { avisos: avisosFalso(), origen: ORIGEN })

    const aPendiente = avisosFalso()
    const aDuenio = avisosFalso()
    const aNadie = avisosFalso()
    const r1 = await reenviar(conPendiente.email, { avisos: aPendiente, origen: ORIGEN })
    const r2 = await reenviar(existente.email, { avisos: aDuenio, origen: ORIGEN })
    const r3 = await reenviar(`${unico('nadie')}@ejemplo.test`, { avisos: aNadie, origen: ORIGEN })

    expect(r1).toEqual({ ok: true })
    expect(r2).toEqual(r1)
    expect(r3).toEqual(r1)

    expect(aPendiente.enviados.map((x) => x.workflow)).toEqual([WORKFLOW_CONFIRMAR_REGISTRO])
    expect(aDuenio.enviados.map((x) => x.workflow)).toEqual([WORKFLOW_YA_TENES_NEGOCIO])
    expect(aDuenio.enviados[0].datos.direccion).toBe(`${existente.subdominio}.arandano.test`)
    expect(aNadie.enviados).toHaveLength(0)
  })

  it('mail sin arroba: error de validación, sin tocar nada', async () => {
    const avisos = avisosFalso()
    expect(await reenviar('sin-arroba', { avisos, origen: ORIGEN })).toMatchObject({
      ok: false,
      motivo: 'validacion',
      campo: 'email',
    })
    expect(avisos.enviados).toHaveLength(0)
  })

  // Un ok:false acá delataría el mail: el desconocido no manda nada, así que
  // nunca puede fallar. Reenviar responde ok siempre y la falla va al log.
  it('con Knock caído responde igual para mail con pendiente, de dueño y desconocido; el log lleva sólo el id', async () => {
    const espia = vi.spyOn(log, 'error')
    const existente = await localConDuenio()
    const e = entrada()
    await registrar(e, { avisos: avisosFalso(), origen: ORIGEN })
    const falla = avisosFalso({ falla: new Error('knock caído') })

    const desconocido = await reenviar(`${unico('nadie')}@ejemplo.test`, { avisos: falla, origen: ORIGEN })
    const conPendiente = await reenviar(e.email, { avisos: falla, origen: ORIGEN })
    const deDuenio = await reenviar(existente.email, { avisos: falla, origen: ORIGEN })
    expect(conPendiente).toEqual(desconocido)
    expect(deDuenio).toEqual(desconocido)
    expect(desconocido).toEqual({ ok: true })

    const { rows } = await owner.query('SELECT id FROM registros_pendientes WHERE email = $1', [e.email])
    expect(espia).toHaveBeenCalledTimes(2)
    expect(espia.mock.calls[0][1]).toEqual({ pendienteId: rows[0].id })
    const todo = JSON.stringify(espia.mock.calls)
    for (const dato of [e.email, existente.email, existente.subdominio, e.subdominio]) expect(todo).not.toContain(dato)
  })
})

describe('confirmar', () => {
  it('un token vacío o desconocido es inexistente, sin excepción', async () => {
    expect(await confirmar('')).toEqual({ resultado: 'inexistente' })
    expect(await confirmar('no-existe')).toEqual({ resultado: 'inexistente' })
    expect(await estadoDelToken('')).toEqual({ estado: 'inexistente' })
  })

  it('vencido', async () => {
    const avisos = avisosFalso()
    await registrar(entrada(), { avisos, origen: ORIGEN })
    const token = tokenDelLink(avisos.enviados[0].datos.link)
    await owner.query(`UPDATE registros_pendientes SET vence_en = now() - interval '1 minute' WHERE token_hash = $1`, [
      sha256(token),
    ])
    expect(await estadoDelToken(token)).toEqual({ estado: 'vencido' })
    expect(await confirmar(token)).toEqual({ resultado: 'vencido' })
  })

  it('subdominio tomado entre medio: se reintenta con otro y confirma; el segundo click da ya_confirmado', async () => {
    const avisos = avisosFalso()
    const e = entrada()
    await registrar(e, { avisos, origen: ORIGEN })
    const token = tokenDelLink(avisos.enviados[0].datos.link)
    await crearTenant(owner, e.subdominio)

    expect(await confirmar(token)).toEqual({ resultado: 'subdominio_tomado', subdominio: e.subdominio })
    expect(await confirmar(token, 'www')).toMatchObject({ resultado: 'subdominio_invalido' })

    const otro = unico('otro')
    expect(await confirmar(token, otro)).toMatchObject({ resultado: 'ok', subdominio: otro })
    expect(await confirmar(token)).toEqual({ resultado: 'ya_confirmado', subdominio: otro, planId: null })
    expect(await estadoDelToken(token)).toEqual({ estado: 'confirmado', subdominio: otro })
  })
})
