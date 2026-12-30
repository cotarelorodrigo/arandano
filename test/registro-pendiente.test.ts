import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant, crearUsuario } from './datos'
import { DIAS_DE_TRIAL } from '@/lib/suscripcion/acceso'
import { SUBDOMINIOS_RESERVADOS, validarSubdominio } from '@/lib/tenant/subdominio'

/**
 * El registro público (spec 2026-12-19) le da a arandano_app, por primera vez,
 * un camino para crear un negocio. Ese camino es ANGOSTO a propósito: la app no
 * tiene ningún privilegio sobre `registros_pendientes` ni gana ninguno sobre
 * `tenants`, `users`, `accounts` o `tenant_modules`; todo pasa por cinco
 * funciones SECURITY DEFINER. Este archivo sostiene las dos mitades: que la
 * puerta directa sigue cerrada y que las funciones hacen exactamente lo que el
 * spec dice — conectando como la app para llamarlas y como owner para mirar.
 */

// Import dinámico, como en test/auth.test.ts: lib/auth/para-tenant.ts arrastra
// lib/db.ts, que construye su Pool al importarse leyendo DATABASE_URL.
let authParaTenant: typeof import('@/lib/auth/para-tenant').authParaTenant

const ORIGEN = 'http://registro.arandano.test'
const CLAVE = 'la-clave-del-formulario'

let owner: Client
let app: Client
let hashDeLaClave: string
let tenantAuxiliar: string
let n = 0
const sufijo = Date.now().toString(36)

/** Un valor distinto por llamada, para que los casos no se pisen entre sí. */
function unico(prefijo: string): string {
  n += 1
  return `${prefijo}-${sufijo}-${n}`
}

type Pendiente = {
  token: string
  subdominio: string
  email: string
  nombreNegocio: string
  duenioNombre: string
  modulos: string[]
  planId: string | null
}

function pendienteNuevo(cambios: Partial<Pendiente> = {}): Pendiente {
  return {
    token: unico('hash'),
    subdominio: unico('rp'),
    email: `${unico('mail')}@ejemplo.test`,
    nombreNegocio: 'Flor Celulares',
    duenioNombre: 'Flor',
    modulos: ['ORDENES_DE_TRABAJO'],
    planId: null,
    ...cambios,
  }
}

async function registrar(p: Pendiente) {
  const { rows } = await app.query(
    `SELECT * FROM registrar_pendiente($1, $2, $3, $4::modulo[], $5, $6, $7, $8)`,
    [p.token, p.nombreNegocio, p.subdominio, p.modulos, p.duenioNombre, p.email, hashDeLaClave, p.planId],
  )
  expect(rows).toHaveLength(1)
  return rows[0] as { id: string | null; ya_tiene_negocio: boolean; subdominio_existente: string | null }
}

async function confirmar(token: string, subdominioNuevo: string | null = null) {
  const { rows } = await app.query(`SELECT * FROM confirmar_registro($1, $2, $3)`, [
    token,
    subdominioNuevo,
    DIAS_DE_TRIAL,
  ])
  expect(rows).toHaveLength(1)
  return rows[0] as { resultado: string; subdominio: string | null; email: string | null; plan_id: string | null }
}

async function porToken(token: string) {
  const { rows } = await app.query(`SELECT * FROM registro_por_token($1)`, [token])
  expect(rows).toHaveLength(1)
  return rows[0] as { estado: string; nombre_negocio: string | null; subdominio: string | null }
}

async function reenviar(email: string, tokenNuevo: string) {
  const { rows } = await app.query(`SELECT * FROM reenviar_confirmacion($1, $2)`, [email, tokenNuevo])
  expect(rows).toHaveLength(1)
  return rows[0] as { accion: string; id: string | null; subdominio: string | null }
}

async function filaPorToken(token: string) {
  const { rows } = await owner.query(`SELECT * FROM registros_pendientes WHERE token_hash = $1`, [token])
  return rows[0]
}

async function vencer(token: string, hace = '1 minute') {
  await owner.query(
    `UPDATE registros_pendientes SET vence_en = now() - $2::interval WHERE token_hash = $1`,
    [token, hace],
  )
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ authParaTenant } = await import('@/lib/auth/para-tenant'))

  owner = new Client({ connectionString: urlOwner() })
  app = new Client({ connectionString: urlApp() })
  await owner.connect()
  await app.connect()

  // El hash sale de Better Auth y no de código propio, como en
  // scripts/definir-clave.mts: así el test de login de más abajo prueba el
  // formato real que va a guardar lib/registro/.
  tenantAuxiliar = await crearTenant(owner, unico('rp-aux'))
  const ctx = await authParaTenant(tenantAuxiliar, ORIGEN).$context
  hashDeLaClave = await ctx.password.hash(CLAVE)
})

afterAll(async () => {
  await owner.end()
  await app.end()
})

const FUNCIONES = [
  'subdominio_disponible(text)',
  'registrar_pendiente(text,text,text,modulo[],text,text,text,uuid)',
  'reenviar_confirmacion(text,text)',
  'registro_por_token(text)',
  'confirmar_registro(text,text,integer)',
]

describe('privilegios', () => {
  it('arandano_app no puede leer, insertar, modificar ni borrar registros_pendientes', async () => {
    await expect(app.query('SELECT * FROM registros_pendientes')).rejects.toMatchObject({ code: '42501' })
    await expect(
      app.query(
        `INSERT INTO registros_pendientes (id, token_hash, subdominio, vence_en)
         VALUES (gen_random_uuid(), 'x', 'x', now())`,
      ),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(app.query(`UPDATE registros_pendientes SET subdominio = 'x'`)).rejects.toMatchObject({
      code: '42501',
    })
    await expect(app.query('DELETE FROM registros_pendientes')).rejects.toMatchObject({ code: '42501' })
  })

  it('arandano_app no puede insertar en tenants directo', async () => {
    await expect(
      app.query(
        `INSERT INTO tenants (id, subdominio, nombre, estado, creado_en, actualizado_en)
         VALUES (gen_random_uuid(), $1, 'x', 'TRIAL', now(), now())`,
        [unico('directo')],
      ),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('arandano_app ejecuta las cinco funciones y PUBLIC ninguna', async () => {
    for (const f of FUNCIONES) {
      const { rows } = await owner.query(
        `SELECT has_function_privilege('arandano_app', $1, 'EXECUTE') AS app,
                has_function_privilege('public', $1, 'EXECUTE') AS publico`,
        [f],
      )
      expect(rows[0], f).toEqual({ app: true, publico: false })
    }
  })

  it('las cinco son SECURITY DEFINER con search_path fijo', async () => {
    for (const f of FUNCIONES) {
      const { rows } = await owner.query(
        `SELECT p.prosecdef, p.proconfig FROM pg_proc p WHERE p.oid = $1::regprocedure`,
        [f],
      )
      expect(rows[0].prosecdef, f).toBe(true)
      expect(rows[0].proconfig, f).toEqual(['search_path=public, pg_temp'])
    }
  })
})

describe('subdominio_disponible', () => {
  it('false si existe un tenant con ese subdominio, true si no', async () => {
    const tomado = unico('rp-tomado')
    await crearTenant(owner, tomado)
    const { rows } = await app.query(
      `SELECT subdominio_disponible($1) AS tomado, subdominio_disponible($2) AS libre`,
      [tomado, unico('rp-libre')],
    )
    expect(rows[0]).toEqual({ tomado: false, libre: true })
  })

  it('un pendiente no reserva: el subdominio sigue disponible', async () => {
    const p = pendienteNuevo()
    await registrar(p)
    const { rows } = await app.query(`SELECT subdominio_disponible($1) AS libre`, [p.subdominio])
    expect(rows[0].libre).toBe(true)
  })
})

describe('validación del subdominio en SQL', () => {
  // Las dos direcciones: la lista de SQL no puede tener una palabra de más ni
  // una de menos respecto de lib/tenant/subdominio.ts.
  it('la lista de reservados de SQL es exactamente SUBDOMINIOS_RESERVADOS', async () => {
    const { rows } = await owner.query(`SELECT subdominios_reservados() AS lista`)
    expect([...rows[0].lista].sort()).toEqual([...SUBDOMINIOS_RESERVADOS].sort())
  })

  it('subdominio_valido da lo mismo que validarSubdominio', async () => {
    const casos = [
      'flor', 'flor-celulares', 'abc', 'a1b2', 'x'.repeat(63),
      'ab', 'x'.repeat(64), 'Flor', ' flor', 'flor ', 'flor.cel', 'flor_cel',
      '-flor', 'flor-', 'flór', '', 'a--b', '123',
      ...SUBDOMINIOS_RESERVADOS,
    ]
    for (const caso of casos) {
      const { rows } = await owner.query(`SELECT subdominio_valido($1) AS ok`, [caso])
      expect(rows[0].ok, JSON.stringify(caso)).toBe(validarSubdominio(caso).ok)
    }
  })
})

describe('registro_por_token', () => {
  it('inexistente', async () => {
    expect(await porToken(unico('no-existe'))).toEqual({
      estado: 'inexistente', nombre_negocio: null, subdominio: null,
    })
  })

  it('pendiente, con lo que se va a crear', async () => {
    const p = pendienteNuevo()
    await registrar(p)
    expect(await porToken(p.token)).toEqual({
      estado: 'pendiente', nombre_negocio: p.nombreNegocio, subdominio: p.subdominio,
    })
  })

  it('vencido', async () => {
    const p = pendienteNuevo()
    await registrar(p)
    await vencer(p.token)
    expect((await porToken(p.token)).estado).toBe('vencido')
  })

  it('confirmado, con el subdominio y sin el nombre (la fila ya se vació)', async () => {
    const p = pendienteNuevo()
    await registrar(p)
    expect((await confirmar(p.token)).resultado).toBe('ok')
    expect(await porToken(p.token)).toEqual({
      estado: 'confirmado', nombre_negocio: null, subdominio: p.subdominio,
    })
  })
})

describe('registrar_pendiente', () => {
  it('inserta, con el mail en minúsculas y vence_en a 24 h', async () => {
    const p = pendienteNuevo({ email: `${unico('Mayus')}@Ejemplo.TEST` })
    const r = await registrar(p)
    expect(r.ya_tiene_negocio).toBe(false)
    expect(r.subdominio_existente).toBeNull()
    expect(r.id).toBeTruthy()

    const fila = await filaPorToken(p.token)
    expect(fila.id).toBe(r.id)
    expect(fila.email).toBe(p.email.toLowerCase())
    expect(fila.subdominio).toBe(p.subdominio)
    expect(fila.modulos).toBe('{ORDENES_DE_TRABAJO}')
    expect(fila.password_hash).toBe(hashDeLaClave)
    expect(fila.confirmado_en).toBeNull()
    expect(fila.tenant_id).toBeNull()
    const horas = (fila.vence_en.getTime() - fila.creado_en.getTime()) / 3_600_000
    expect(horas).toBeCloseTo(24, 3)
  })

  it('el mismo mail reemplaza al pendiente anterior: último gana', async () => {
    const primero = pendienteNuevo()
    await registrar(primero)
    const segundo = pendienteNuevo({ email: primero.email.toUpperCase() })
    await registrar(segundo)

    const { rows } = await owner.query(
      `SELECT token_hash FROM registros_pendientes WHERE email = $1`,
      [primero.email],
    )
    expect(rows).toEqual([{ token_hash: segundo.token }])
    expect((await porToken(primero.token)).estado).toBe('inexistente')
  })

  it('el mail de un DUENO devuelve ya_tiene_negocio con el subdominio más antiguo y no inserta', async () => {
    const email = `${unico('duenio')}@ejemplo.test`
    const viejo = unico('rp-viejo')
    const nuevo = unico('rp-nuevo')
    const tViejo = await crearTenant(owner, viejo)
    const tNuevo = await crearTenant(owner, nuevo)
    await owner.query(`UPDATE tenants SET creado_en = now() - interval '1 year' WHERE id = $1`, [tViejo])
    await crearUsuario(owner, tNuevo, email, 'DUENO')
    await crearUsuario(owner, tViejo, email, 'DUENO')

    const p = pendienteNuevo({ email: email.toUpperCase() })
    const r = await registrar(p)
    expect(r).toEqual({ id: null, ya_tiene_negocio: true, subdominio_existente: viejo })
    expect(await filaPorToken(p.token)).toBeUndefined()
  })

  it('el mail de un EMPLEADO no cuenta como negocio propio', async () => {
    const email = `${unico('empleado')}@ejemplo.test`
    const t = await crearTenant(owner, unico('rp-emp'))
    await crearUsuario(owner, t, email, 'EMPLEADO')
    const r = await registrar(pendienteNuevo({ email }))
    expect(r.ya_tiene_negocio).toBe(false)
  })

  it('purga los vencidos hace más de 7 días, confirmados o no, y deja los recientes', async () => {
    const viejo = pendienteNuevo()
    const viejoConfirmado = pendienteNuevo()
    const reciente = pendienteNuevo()
    await registrar(viejo)
    await registrar(viejoConfirmado)
    expect((await confirmar(viejoConfirmado.token)).resultado).toBe('ok')
    await registrar(reciente)
    await vencer(viejo.token, '8 days')
    await vencer(viejoConfirmado.token, '8 days')
    await vencer(reciente.token, '6 days')

    await registrar(pendienteNuevo())

    expect(await filaPorToken(viejo.token)).toBeUndefined()
    expect(await filaPorToken(viejoConfirmado.token)).toBeUndefined()
    expect(await filaPorToken(reciente.token)).toBeDefined()
  })
})

describe('reenviar_confirmacion', () => {
  it('rotado: pisa el token, renueva vence_en y el token viejo deja de servir', async () => {
    const p = pendienteNuevo()
    const { id } = await registrar(p)
    await owner.query(
      `UPDATE registros_pendientes SET vence_en = now() + interval '1 hour' WHERE token_hash = $1`,
      [p.token],
    )
    const tokenNuevo = unico('hash-nuevo')

    const r = await reenviar(p.email.toUpperCase(), tokenNuevo)
    expect(r).toEqual({ accion: 'rotado', id, subdominio: p.subdominio })

    const fila = await filaPorToken(tokenNuevo)
    const horas = (fila.vence_en.getTime() - Date.now()) / 3_600_000
    expect(horas).toBeGreaterThan(23.9)
    expect((await porToken(p.token)).estado).toBe('inexistente')
    expect((await confirmar(p.token)).resultado).toBe('inexistente')
    expect((await confirmar(tokenNuevo)).resultado).toBe('ok')
  })

  it('ya_tiene_negocio para el mail de un dueño, con su subdominio', async () => {
    const email = `${unico('duenio-r')}@ejemplo.test`
    const sub = unico('rp-dr')
    const t = await crearTenant(owner, sub)
    await crearUsuario(owner, t, email, 'DUENO')
    expect(await reenviar(email, unico('hash'))).toEqual({
      accion: 'ya_tiene_negocio', id: null, subdominio: sub,
    })
  })

  it('nada para un mail desconocido', async () => {
    expect(await reenviar(`${unico('nadie')}@ejemplo.test`, unico('hash'))).toEqual({
      accion: 'nada', id: null, subdominio: null,
    })
  })

  it('nada para un pendiente ya vencido: el token vencido no revive', async () => {
    const p = pendienteNuevo()
    await registrar(p)
    await vencer(p.token)
    const tokenNuevo = unico('hash')
    expect((await reenviar(p.email, tokenNuevo)).accion).toBe('nada')
    expect((await porToken(tokenNuevo)).estado).toBe('inexistente')
  })
})

describe('confirmar_registro', () => {
  it('ok: crea tenant, dueño, credencial y módulos, y vacía la fila', async () => {
    const { rows: planes } = await owner.query(`SELECT id FROM planes_comerciales ORDER BY orden LIMIT 1`)
    const p = pendienteNuevo({
      email: `${unico('ok')}@ejemplo.test`,
      modulos: ['ORDENES_DE_TRABAJO', 'TURNOS'],
      planId: planes[0].id,
    })
    await registrar(p)

    const r = await confirmar(p.token)
    expect(r).toEqual({ resultado: 'ok', subdominio: p.subdominio, email: p.email, plan_id: p.planId })

    const { rows: tenants } = await owner.query(`SELECT * FROM tenants WHERE subdominio = $1`, [p.subdominio])
    expect(tenants).toHaveLength(1)
    const t = tenants[0]
    expect(t.nombre).toBe(p.nombreNegocio)
    expect(t.estado).toBe('TRIAL')
    // El plan elegido NO se le asigna al tenant: nace en prueba igual, y
    // `plan_id` del tenant es el plan que paga, NULL hasta suscribirse.
    expect(t.plan_id).toBeNull()
    const dias = (t.acceso_hasta.getTime() - Date.now()) / 86_400_000
    expect(dias).toBeGreaterThan(DIAS_DE_TRIAL - 0.01)
    expect(dias).toBeLessThan(DIAS_DE_TRIAL + 0.01)

    const { rows: users } = await owner.query(`SELECT * FROM users WHERE tenant_id = $1`, [t.id])
    expect(users).toHaveLength(1)
    expect(users[0]).toMatchObject({
      email: p.email, nombre: p.duenioNombre, rol: 'DUENO', email_verificado: true,
    })

    const { rows: accounts } = await owner.query(`SELECT * FROM accounts WHERE tenant_id = $1`, [t.id])
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({
      user_id: users[0].id,
      account_id: users[0].id,
      provider_id: 'credential',
      password: hashDeLaClave,
    })

    const { rows: modulos } = await owner.query(
      `SELECT modulo FROM tenant_modules WHERE tenant_id = $1 ORDER BY modulo`,
      [t.id],
    )
    expect(modulos.map((m) => m.modulo)).toEqual(['ORDENES_DE_TRABAJO', 'TURNOS'])

    const fila = await filaPorToken(p.token)
    expect(fila).toMatchObject({
      email: null, duenio_nombre: null, nombre_negocio: null, password_hash: null,
      tenant_id: t.id, subdominio: p.subdominio,
    })
    expect(fila.confirmado_en).toBeInstanceOf(Date)
  })

  it('el dueño entra con la clave del formulario', async () => {
    const p = pendienteNuevo()
    await registrar(p)
    expect((await confirmar(p.token)).resultado).toBe('ok')
    const { rows } = await owner.query(`SELECT id FROM tenants WHERE subdominio = $1`, [p.subdominio])

    const r = await authParaTenant(rows[0].id, ORIGEN).api.signInEmail({
      body: { email: p.email, password: CLAVE },
      asResponse: true,
    })
    expect(r.status).toBe(200)
  })

  it('sin módulos: el negocio nace sólo con el núcleo', async () => {
    const p = pendienteNuevo({ modulos: [] })
    await registrar(p)
    expect((await confirmar(p.token)).resultado).toBe('ok')
    const { rows } = await owner.query(
      `SELECT count(*)::int AS n FROM tenant_modules m JOIN tenants t ON t.id = m.tenant_id
        WHERE t.subdominio = $1`,
      [p.subdominio],
    )
    expect(rows[0].n).toBe(0)
  })

  it('vencido: no crea nada', async () => {
    const p = pendienteNuevo()
    await registrar(p)
    await vencer(p.token)
    expect(await confirmar(p.token)).toEqual({ resultado: 'vencido', subdominio: null, email: null, plan_id: null })
    const { rows } = await owner.query(`SELECT 1 FROM tenants WHERE subdominio = $1`, [p.subdominio])
    expect(rows).toHaveLength(0)
  })

  it('inexistente', async () => {
    expect(await confirmar(unico('no-existe'))).toEqual({
      resultado: 'inexistente', subdominio: null, email: null, plan_id: null,
    })
  })

  it('el segundo click da ya_confirmado con el subdominio, sin crear otro', async () => {
    const p = pendienteNuevo()
    await registrar(p)
    expect((await confirmar(p.token)).resultado).toBe('ok')
    const r = await confirmar(p.token)
    expect(r.resultado).toBe('ya_confirmado')
    expect(r.subdominio).toBe(p.subdominio)
    expect(r.email).toBeNull()
    const { rows } = await owner.query(`SELECT count(*)::int AS n FROM tenants WHERE subdominio = $1`, [p.subdominio])
    expect(rows[0].n).toBe(1)
  })

  it('subdominio_tomado deja la fila intacta, y el reintento con otro libre da ok', async () => {
    const p = pendienteNuevo()
    await registrar(p)
    // Alguien confirma primero con el mismo subdominio: los pendientes no reservan.
    await crearTenant(owner, p.subdominio)
    const antes = await filaPorToken(p.token)

    expect(await confirmar(p.token)).toEqual({
      resultado: 'subdominio_tomado', subdominio: p.subdominio, email: null, plan_id: null,
    })
    expect(await filaPorToken(p.token)).toEqual(antes)
    const { rows: huerfanos } = await owner.query(`SELECT 1 FROM users WHERE email = $1`, [p.email])
    expect(huerfanos).toHaveLength(0)

    const otro = unico('rp-otro')
    const r = await confirmar(p.token, otro)
    expect(r).toMatchObject({ resultado: 'ok', subdominio: otro, email: p.email })
    expect((await filaPorToken(p.token)).subdominio).toBe(otro)
    const { rows } = await owner.query(`SELECT nombre FROM tenants WHERE subdominio = $1`, [otro])
    expect(rows).toEqual([{ nombre: p.nombreNegocio }])
  })

  it('subdominio_invalido con un subdominio nuevo reservado o mal formado, y la fila intacta', async () => {
    const p = pendienteNuevo()
    await registrar(p)
    const antes = await filaPorToken(p.token)
    for (const malo of ['www', 'Mayus', 'ab', 'con.punto']) {
      expect(await confirmar(p.token, malo), malo).toEqual({
        resultado: 'subdominio_invalido', subdominio: malo, email: null, plan_id: null,
      })
    }
    expect(await filaPorToken(p.token)).toEqual(antes)
    const { rows } = await owner.query(`SELECT 1 FROM tenants WHERE subdominio = 'www'`)
    expect(rows).toHaveLength(0)
  })

  it('subdominio_invalido también si el guardado no cumple el formato', async () => {
    const p = pendienteNuevo({ subdominio: 'admin' })
    await registrar(p)
    expect((await confirmar(p.token)).resultado).toBe('subdominio_invalido')
  })

  it('rechaza días de prueba que no sean positivos', async () => {
    const p = pendienteNuevo()
    await registrar(p)
    await expect(
      app.query(`SELECT * FROM confirmar_registro($1, NULL, 0)`, [p.token]),
    ).rejects.toThrow()
    expect((await filaPorToken(p.token)).confirmado_en).toBeNull()
  })
})

describe('argumentos obligatorios', () => {
  // NULL o vacío después de trim es un bug de quien llama: excepción
  // invalid_parameter_value (22023), como p_dias_trial, y nada se escribe.
  const VACIOS: (string | null)[] = [null, '', '   ']
  const CAMPOS = ['token', 'nombreNegocio', 'subdominio', 'duenioNombre', 'email'] as const

  it('registrar_pendiente rechaza cada obligatorio vacío y no inserta', async () => {
    for (const campo of CAMPOS) {
      for (const vacio of VACIOS) {
        const p = pendienteNuevo()
        const conVacio = { ...p, [campo]: vacio } as unknown as Pendiente
        await expect(registrar(conVacio), `${campo}=${JSON.stringify(vacio)}`).rejects.toMatchObject({
          code: '22023',
        })
        const { rows } = await owner.query(
          `SELECT 1 FROM registros_pendientes WHERE subdominio = $1 OR email = $2`,
          [p.subdominio, p.email],
        )
        expect(rows, campo).toHaveLength(0)
      }
    }
  })

  it('registrar_pendiente rechaza un password_hash vacío', async () => {
    for (const vacio of VACIOS) {
      const p = pendienteNuevo()
      await expect(
        app.query(
          `SELECT * FROM registrar_pendiente($1, $2, $3, $4::modulo[], $5, $6, $7, $8)`,
          [p.token, p.nombreNegocio, p.subdominio, p.modulos, p.duenioNombre, p.email, vacio, null],
        ),
      ).rejects.toMatchObject({ code: '22023' })
      expect(await filaPorToken(p.token)).toBeUndefined()
    }
  })

  it('reenviar_confirmacion rechaza mail o token nuevo vacíos, y no rota', async () => {
    const p = pendienteNuevo()
    await registrar(p)
    for (const vacio of VACIOS) {
      await expect(reenviar(vacio as string, unico('hash'))).rejects.toMatchObject({ code: '22023' })
      await expect(reenviar(p.email, vacio as string)).rejects.toMatchObject({ code: '22023' })
    }
    expect((await porToken(p.token)).estado).toBe('pendiente')
  })

  it('confirmar_registro rechaza un token vacío', async () => {
    for (const vacio of VACIOS) {
      await expect(confirmar(vacio as string)).rejects.toMatchObject({ code: '22023' })
    }
  })
})
