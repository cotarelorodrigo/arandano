import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp, urlSuperusuario } from './postgres-efimero'
import { crearTenant } from './datos'

/**
 * Las tablas del cobro del plan (docs/superpowers/specs/
 * 2026-12-02-suscripcion-mercado-pago-design.md, *Modelo de datos*): lo que la
 * base sostiene por su cuenta, sin depender de que la app lo respete.
 */

let owner: Client
let app: Client
let idTenant: string

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  app = new Client({ connectionString: urlApp() })
  await owner.connect()
  await app.connect()
  idTenant = await crearTenant(owner, 'suscripcion-flor')
})

afterAll(async () => {
  await owner.end()
  await app.end()
})

async function idPlan(clave: string): Promise<string> {
  const { rows } = await owner.query('SELECT id FROM planes_comerciales WHERE clave = $1', [clave])
  return rows[0].id
}

async function crearSuscripcion(
  tenantId: string,
  preapproval: string,
  canceladaEn: Date | null = null,
): Promise<string> {
  const { rows } = await owner.query(
    `INSERT INTO suscripciones
       (id, tenant_id, plan_id, mp_preapproval_id, estado_mp, monto_en_mp, payer_email, cancelada_en)
     VALUES (gen_random_uuid(), $1, $2, $3, 'pending', 44900, 'duenio@ejemplo.test', $4)
     RETURNING id`,
    [tenantId, await idPlan('NEGOCIO'), preapproval, canceladaEn],
  )
  return rows[0].id
}

describe('la carga inicial de planes', () => {
  it('trae los tres planes con su precio inicial', async () => {
    const { rows } = await owner.query(`
      SELECT p.clave, p.orden, p.activo, pr.monto::text AS monto, pr.carga_inicial,
             pr.anunciado_en, pr.vigente_desde
        FROM planes_comerciales p JOIN precios_de_plan pr ON pr.plan_id = p.id
       ORDER BY p.orden`)
    expect(rows.map((r) => [r.clave, r.orden, r.monto, r.carga_inicial, r.activo])).toEqual([
      ['BASICO', 1, '24900.00', true, true],
      ['NEGOCIO', 2, '44900.00', true, true],
      ['PROFESIONAL', 3, '79900.00', true, true],
    ])
    for (const r of rows) {
      expect(r.anunciado_en.toISOString()).toBe('2026-12-01T00:00:00.000Z')
      expect(r.vigente_desde.toISOString()).toBe('2026-12-01T00:00:00.000Z')
    }
  })

  it('no toca acceso_hasta: todo local nace exento', async () => {
    const { rows } = await owner.query('SELECT acceso_hasta, plan_id FROM tenants WHERE id = $1', [idTenant])
    expect(rows[0].acceso_hasta).toBeNull()
    expect(rows[0].plan_id).toBeNull()
  })
})

describe('precios_de_plan', () => {
  const insertar = (dias: number) =>
    owner.query(
      `INSERT INTO precios_de_plan (id, plan_id, monto, anunciado_en, vigente_desde)
       VALUES (gen_random_uuid(), $1, 99900, now(), now() + make_interval(days => $2))`,
      [planProfesional, dias],
    )
  let planProfesional: string

  beforeAll(async () => {
    planProfesional = await idPlan('PROFESIONAL')
  })

  it('una suba con menos de 30 días de aviso choca con el CHECK', async () => {
    await owner.query('BEGIN')
    try {
      await expect(insertar(29)).rejects.toMatchObject({ code: '23514' })
    } finally {
      await owner.query('ROLLBACK')
    }
  })

  it('con 30 días de aviso entra', async () => {
    await owner.query('BEGIN')
    try {
      await expect(insertar(30)).resolves.toBeTruthy()
    } finally {
      // ROLLBACK: una suba futura de verdad le cambiaría el aviso a los tests
      // que vengan después.
      await owner.query('ROLLBACK')
    }
  })

  it('no admite una segunda carga inicial para el mismo plan', async () => {
    await owner.query('BEGIN')
    try {
      await expect(
        owner.query(
          `INSERT INTO precios_de_plan (id, plan_id, monto, anunciado_en, vigente_desde, carga_inicial)
           VALUES (gen_random_uuid(), $1, 1, now(), now(), true)`,
          [planProfesional],
        ),
      ).rejects.toMatchObject({ code: '23505' })
    } finally {
      await owner.query('ROLLBACK')
    }
  })
})

describe('suscripciones', () => {
  it('a lo sumo una no cancelada por local', async () => {
    const tenant = await crearTenant(owner, 'suscripcion-dos-vivas')
    await crearSuscripcion(tenant, 'pa-viva-1')
    await expect(crearSuscripcion(tenant, 'pa-viva-2')).rejects.toMatchObject({ code: '23505' })
  })

  it('si la anterior está cancelada, la nueva entra', async () => {
    const tenant = await crearTenant(owner, 'suscripcion-reemplazo')
    await crearSuscripcion(tenant, 'pa-vieja', new Date())
    await expect(crearSuscripcion(tenant, 'pa-nueva')).resolves.toBeTruthy()
  })
})

describe('privilegios del rol de la app', () => {
  it('lee los precios', async () => {
    const { rows } = await app.query('SELECT count(*)::int AS n FROM precios_de_plan WHERE carga_inicial')
    expect(rows[0].n).toBe(3)
  })

  it('no escribe el catálogo de planes', async () => {
    await expect(
      app.query(
        `INSERT INTO precios_de_plan (id, plan_id, monto, anunciado_en, vigente_desde)
         SELECT gen_random_uuid(), id, 1, now(), now() + interval '40 days' FROM planes_comerciales LIMIT 1`,
      ),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(app.query('UPDATE precios_de_plan SET monto = monto')).rejects.toMatchObject({ code: '42501' })
    await expect(app.query('DELETE FROM precios_de_plan WHERE false')).rejects.toMatchObject({ code: '42501' })
    await expect(app.query('UPDATE planes_comerciales SET activo = activo')).rejects.toMatchObject({ code: '42501' })
  })

  it('cobros_de_suscripcion es un libro: no se edita ni se borra', async () => {
    await expect(app.query('UPDATE cobros_de_suscripcion SET estado = estado')).rejects.toMatchObject({
      code: '42501',
    })
    await expect(app.query('DELETE FROM cobros_de_suscripcion WHERE false')).rejects.toMatchObject({
      code: '42501',
    })
  })

  it('suscripciones sí se actualiza (estado_mp, monto_en_mp, cancelada_en)', async () => {
    await expect(app.query('UPDATE suscripciones SET estado_mp = estado_mp')).resolves.toBeDefined()
  })
})

describe('tenant_de_preapproval', () => {
  it('resuelve también una suscripción cancelada', async () => {
    const tenant = await crearTenant(owner, 'suscripcion-pa-1')
    await crearSuscripcion(tenant, 'pa-1', new Date())
    const { rows } = await app.query('SELECT tenant_de_preapproval($1) AS id', ['pa-1'])
    expect(rows[0].id).toBe(tenant)
  })

  it('un preapproval que Arándano no creó no resuelve', async () => {
    const { rows } = await app.query('SELECT tenant_de_preapproval($1) AS id', ['inexistente'])
    expect(rows[0].id).toBeNull()
  })
})

describe('las funciones nuevas', () => {
  const FUNCIONES = [
    'resolver_tenant_acceso(text)',
    'tenant_de_preapproval(text)',
    'hay_locales_con_cobro()',
  ]

  it.each(FUNCIONES)('%s: SECURITY DEFINER, STABLE y con search_path fijado', async (firma) => {
    const { rows } = await owner.query(
      `SELECT prosecdef, provolatile, proconfig, pg_get_userbyid(proowner) AS dueno
         FROM pg_proc WHERE oid = to_regprocedure($1)`,
      [`public.${firma}`],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].prosecdef).toBe(true)
    expect(rows[0].provolatile).toBe('s')
    expect(rows[0].proconfig).toEqual(['search_path=public, pg_temp'])
    expect(rows[0].dueno).toBe('arandano_owner')
  })

  it.each(FUNCIONES)('%s: ejecutable por arandano_app, cerrada para PUBLIC', async (firma) => {
    // Un rol recién creado no tiene ningún grant propio: lo único que podría
    // darle EXECUTE es PUBLIC.
    const superusuario = new Client({ connectionString: urlSuperusuario() })
    await superusuario.connect()
    try {
      await superusuario.query('DROP ROLE IF EXISTS test_sin_grants')
      await superusuario.query('CREATE ROLE test_sin_grants')
      const { rows } = await superusuario.query(
        `SELECT has_function_privilege('arandano_app', $1, 'EXECUTE') AS app,
                has_function_privilege('test_sin_grants', $1, 'EXECUTE') AS nuevo,
                has_function_privilege('public', $1, 'EXECUTE') AS publico`,
        [firma],
      )
      expect(rows[0]).toEqual({ app: true, nuevo: false, publico: false })
    } finally {
      await superusuario.query('DROP ROLE IF EXISTS test_sin_grants')
      await superusuario.end()
    }
  })

  it('hay_locales_con_cobro: false con todos exentos, true con uno que paga', async () => {
    // En una transacción del owner con ROLLBACK: otro archivo de tests que
    // mire esta función no tiene que ver el local que acá se vuelve pago.
    //
    // Y "todos exentos" lo arma el test, sin commitear, en vez de suponerlo:
    // los archivos corren en paralelo contra la misma base y varios dejan
    // locales con acceso_hasta commiteado (el alta de crear-tenant.mts, sin
    // --exento, nace en trial). El LOCK frena a los escritores de `tenants`
    // —no a los lectores— mientras dura la transacción: en READ COMMITTED,
    // un alta commiteada entre el UPDATE y el SELECT volvería a poner un
    // local que paga. La función es STABLE y SECURITY DEFINER pero corre en
    // esta transacción, así que ve el UPDATE sin commitear.
    await owner.query('BEGIN')
    try {
      await owner.query('LOCK TABLE tenants IN SHARE ROW EXCLUSIVE MODE')
      await owner.query('UPDATE tenants SET acceso_hasta = NULL WHERE acceso_hasta IS NOT NULL')
      const antes = await owner.query('SELECT hay_locales_con_cobro() AS hay')
      expect(antes.rows[0].hay).toBe(false)
      await owner.query('UPDATE tenants SET acceso_hasta = now() WHERE id = $1', [idTenant])
      const despues = await owner.query('SELECT hay_locales_con_cobro() AS hay')
      expect(despues.rows[0].hay).toBe(true)
      // Un suspendido a mano no cuenta: no hay a quién cobrarle.
      await owner.query(`UPDATE tenants SET estado = 'SUSPENDIDO' WHERE id = $1`, [idTenant])
      const suspendido = await owner.query('SELECT hay_locales_con_cobro() AS hay')
      expect(suspendido.rows[0].hay).toBe(false)
    } finally {
      await owner.query('ROLLBACK')
    }
  })

  it('hay_locales_con_cobro ve la tabla entera aunque la app no vea ningún local', async () => {
    // Sin GUC, `SELECT FROM tenants` como arandano_app da cero filas: si la
    // función no saltara RLS, nunca vería un local que paga. Commiteado (otra
    // conexión no ve lo que no lo está) y deshecho en el finally.
    const tenant = await crearTenant(owner, 'suscripcion-que-paga')
    try {
      await owner.query('UPDATE tenants SET acceso_hasta = now() WHERE id = $1', [tenant])
      const { rows } = await app.query('SELECT hay_locales_con_cobro() AS hay')
      expect(rows[0].hay).toBe(true)
    } finally {
      await owner.query('UPDATE tenants SET acceso_hasta = NULL WHERE id = $1', [tenant])
    }
  })

  it('resolver_tenant_acceso devuelve acceso_hasta y plan_id', async () => {
    const plan = await idPlan('BASICO')
    const tenant = await crearTenant(owner, 'suscripcion-acceso')
    await owner.query(
      `UPDATE tenants SET acceso_hasta = '2027-01-05T03:00:00Z', plan_id = $2 WHERE id = $1`,
      [tenant, plan],
    )
    try {
      const { rows } = await app.query(
        'SELECT id, nombre, estado, acceso_hasta, plan_id FROM resolver_tenant_acceso($1)',
        ['suscripcion-acceso'],
      )
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ id: tenant, nombre: 'suscripcion-acceso', estado: 'TRIAL', plan_id: plan })
      expect(rows[0].acceso_hasta.toISOString()).toBe('2027-01-05T03:00:00.000Z')
    } finally {
      // Lo vuelve exento: hay_locales_con_cobro mira la tabla entera.
      await owner.query('UPDATE tenants SET acceso_hasta = NULL WHERE id = $1', [tenant])
    }
  })

  it('resolver_tenant_acceso: cero filas para un subdominio inexistente', async () => {
    const { rows } = await app.query('SELECT id FROM resolver_tenant_acceso($1)', ['no-existe'])
    expect(rows).toHaveLength(0)
  })
})
