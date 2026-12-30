import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { Client } from 'pg'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant } from './datos'

/**
 * El catálogo de funciones por plan (docs/superpowers/specs/
 * 2026-12-03-funciones-por-plan-design.md): lo que la base sostiene por su
 * cuenta —función conocida, valor del tipo correcto, aviso de 30 días para un
 * recorte, una sola carga inicial— sin depender de que el comando lo respete.
 *
 * Todo lo que inserta en `funciones_de_plan` va en una transacción con
 * ROLLBACK: los archivos corren en paralelo contra la misma base, y una fila
 * de plan commiteada le cambiaría la resolución a cualquier otro test.
 */

let owner: Client
let app: Client

beforeAll(async () => {
  owner = new Client({ connectionString: urlOwner() })
  app = new Client({ connectionString: urlApp() })
  await owner.connect()
  await app.connect()
})

afterAll(async () => {
  await owner.end()
  await app.end()
})

async function idPlan(clave: string): Promise<string> {
  const { rows } = await owner.query('SELECT id FROM planes_comerciales WHERE clave = $1', [clave])
  return rows[0].id
}

async function enTransaccion(fn: () => Promise<void>) {
  await owner.query('BEGIN')
  try {
    await fn()
  } finally {
    await owner.query('ROLLBACK')
  }
}

/** Inserta una fila de plan anunciada hoy que rige dentro de `dias` días. */
async function insertarValor(plan: string, funcion: string, valor: number | null, dias: number) {
  return owner.query(
    `INSERT INTO funciones_de_plan (id, plan_id, funcion, valor, anunciado_en, vigente_desde)
     VALUES (gen_random_uuid(), $1, $2, $3, now(), now() + make_interval(days => $4))`,
    [await idPlan(plan), funcion, valor, dias],
  )
}

// La carga inicial, tal cual entró. Lo que rige hoy sale de sumarle los cambios
// posteriores: ARCA en Negocio (más abajo, ARA-4).
const CATALOGO = [
  ['usuarios', 'CANTIDAD', '{n} usuarios', 10],
  ['ventas_stock_caja', 'INTERRUPTOR', 'Ventas, stock y caja', 20],
  ['catalogo_publico', 'INTERRUPTOR', 'Catálogo público', 30],
  ['bot', 'INTERRUPTOR', 'Bot de WhatsApp', 40],
  ['reportes', 'INTERRUPTOR', 'Reportes', 50],
  ['arca', 'INTERRUPTOR', 'Facturación ARCA', 60],
]

const VALORES: Record<string, Record<string, number>> = {
  usuarios: { BASICO: 3, NEGOCIO: 5, PROFESIONAL: 15 },
  ventas_stock_caja: { BASICO: 1, NEGOCIO: 1, PROFESIONAL: 1 },
  catalogo_publico: { BASICO: 1, NEGOCIO: 1, PROFESIONAL: 1 },
  bot: { BASICO: 0, NEGOCIO: 1, PROFESIONAL: 1 },
  reportes: { BASICO: 0, NEGOCIO: 1, PROFESIONAL: 1 },
  arca: { BASICO: 0, NEGOCIO: 0, PROFESIONAL: 1 },
}

describe('la carga inicial', () => {
  it('trae el catálogo de funciones con su tipo, rótulo y orden', async () => {
    const { rows } = await owner.query('SELECT clave, tipo, rotulo, orden FROM funciones ORDER BY orden')
    expect(rows.map((r) => [r.clave, r.tipo, r.rotulo, r.orden])).toEqual(CATALOGO)
  })

  it('cubre cada plan × cada función con los valores de la tabla', async () => {
    // Falla cerrado es la red si falta una fila; este test es lo que asegura
    // que de entrada no falte ninguna.
    const { rows } = await owner.query(`
      SELECT p.clave AS plan, f.funcion, f.valor, f.carga_inicial, f.anunciado_en, f.vigente_desde
        FROM funciones_de_plan f JOIN planes_comerciales p ON p.id = f.plan_id
       WHERE f.carga_inicial`)
    const obtenido: Record<string, Record<string, number>> = {}
    for (const r of rows) {
      obtenido[r.funcion] ??= {}
      expect(obtenido[r.funcion][r.plan], `${r.plan} × ${r.funcion} repetido`).toBeUndefined()
      obtenido[r.funcion][r.plan] = r.valor
      expect(r.anunciado_en.toISOString()).toBe('2026-12-01T00:00:00.000Z')
      expect(r.vigente_desde.toISOString()).toBe('2026-12-01T00:00:00.000Z')
    }
    expect(obtenido).toEqual(VALORES)
  })
})

/**
 * ARA-4: ARCA desde Negocio, por migración. Se re-ejecuta el SQL del archivo
 * dentro de una transacción para probarlo sobre una base que ya tenga otra
 * historia: si alguien lo prendió antes con `planes:funcion`, no puede fallar
 * ni duplicar la fila.
 */
describe('la migración que suma ARCA a Negocio', () => {
  const SQL = () => readFileSync('prisma/migrations/20261230120000_arca_en_negocio/migration.sql', 'utf8')
  const filasDeArca = async () =>
    (
      await owner.query(
        `SELECT p.clave, f.valor, f.carga_inicial FROM funciones_de_plan f
           JOIN planes_comerciales p ON p.id = f.plan_id
          WHERE f.funcion = 'arca' ORDER BY p.orden, f.vigente_desde`,
      )
    ).rows.map((r) => [r.clave, r.valor, r.carga_inicial])

  it('prende ARCA en Negocio con una fila nueva, sin pisar el historial ni tocar los otros planes', async () => {
    expect(await filasDeArca()).toEqual([
      ['BASICO', 0, true],
      ['NEGOCIO', 0, true],
      ['NEGOCIO', 1, false],
      ['PROFESIONAL', 1, true],
    ])
  })

  it('si Negocio ya tiene ARCA, no agrega nada', async () => {
    const antes = await filasDeArca()
    await enTransaccion(async () => {
      await owner.query(SQL())
      expect(await filasDeArca()).toEqual(antes)
    })
  })

  // Una fila `arca = 0` a futuro no era un recorte cuando se anunció (Negocio
  // no la tenía), así que entró sin aviso. Prenderla hoy la convierte en uno, y
  // el trigger rechaza el INSERT: por eso el PR pide mirar las filas futuras
  // antes del deploy.
  it.each([
    [10, false],
    [40, true],
  ])('con un "arca = no" ya programado a %i días, entra: %s', async (dias, entra) => {
    await enTransaccion(async () => {
      await owner.query(`DELETE FROM funciones_de_plan WHERE funcion = 'arca' AND NOT carga_inicial`)
      await insertarValor('NEGOCIO', 'arca', 0, dias)
      const corrida = owner.query(SQL())
      if (entra) await expect(corrida).resolves.toBeTruthy()
      else await expect(corrida).rejects.toMatchObject({ code: '23514' })
    })
  })

  it('no toca las excepciones por local', async () => {
    await enTransaccion(async () => {
      const t = await crearTenant(owner, 'mig-arca-negocio')
      await owner.query(
        `INSERT INTO excepciones_de_funcion (id, tenant_id, funcion, valor) VALUES (gen_random_uuid(), $1, 'arca', 0)`,
        [t],
      )
      await owner.query(`DELETE FROM funciones_de_plan WHERE funcion = 'arca' AND NOT carga_inicial`)
      await owner.query(SQL())
      expect(await filasDeArca()).toContainEqual(['NEGOCIO', 1, false])
      const { rows } = await owner.query(
        'SELECT valor, quitada_en FROM excepciones_de_funcion WHERE tenant_id = $1',
        [t],
      )
      expect(rows).toEqual([{ valor: 0, quitada_en: null }])
    })
  })
})

describe('validación del valor', () => {
  it('una función inexistente se rechaza', async () => {
    await enTransaccion(async () => {
      await expect(insertarValor('NEGOCIO', 'arka', 1, 0)).rejects.toMatchObject({ code: '23503' })
    })
  })

  it('un interruptor sólo acepta 0 o 1, y no NULL', async () => {
    for (const valor of [2, -1, null]) {
      await enTransaccion(async () => {
        await expect(insertarValor('BASICO', 'bot', valor, 0)).rejects.toMatchObject({ code: '23514' })
      })
    }
    await enTransaccion(async () => {
      await expect(insertarValor('BASICO', 'bot', 1, 0)).resolves.toBeTruthy()
    })
  })

  it('una cantidad acepta ≥ 0 o NULL, no negativos', async () => {
    await enTransaccion(async () => {
      await expect(insertarValor('NEGOCIO', 'usuarios', -1, 30)).rejects.toMatchObject({ code: '23514' })
    })
    // Subas (rigen ya): 5 → 8 y 5 → ilimitado.
    for (const valor of [8, null]) {
      await enTransaccion(async () => {
        await expect(insertarValor('NEGOCIO', 'usuarios', valor, 0)).resolves.toBeTruthy()
      })
    }
    // Cero es un valor legítimo de cantidad; como recorte, con aviso.
    await enTransaccion(async () => {
      await expect(insertarValor('NEGOCIO', 'usuarios', 0, 30)).resolves.toBeTruthy()
    })
  })
})

describe('aviso de un recorte', () => {
  it('un recorte con menos de 30 días de aviso se rechaza; con 30 entra', async () => {
    await enTransaccion(async () => {
      await expect(insertarValor('NEGOCIO', 'usuarios', 3, 29)).rejects.toMatchObject({ code: '23514' })
    })
    await enTransaccion(async () => {
      await expect(insertarValor('NEGOCIO', 'usuarios', 3, 30)).resolves.toBeTruthy()
    })
  })

  it('apagar un interruptor es un recorte', async () => {
    await enTransaccion(async () => {
      await expect(insertarValor('NEGOCIO', 'bot', 0, 0)).rejects.toMatchObject({ code: '23514' })
    })
    await enTransaccion(async () => {
      await expect(insertarValor('NEGOCIO', 'bot', 0, 30)).resolves.toBeTruthy()
    })
  })

  it('subir un límite o prender una función puede regir desde ya', async () => {
    await enTransaccion(async () => {
      await expect(insertarValor('NEGOCIO', 'usuarios', 8, 0)).resolves.toBeTruthy()
      await expect(insertarValor('BASICO', 'arca', 1, 0)).resolves.toBeTruthy()
    })
  })

  it('NULL (ilimitado) → número es un recorte', async () => {
    await enTransaccion(async () => {
      await insertarValor('NEGOCIO', 'usuarios', null, 0)
      await expect(insertarValor('NEGOCIO', 'usuarios', 100, 1)).rejects.toMatchObject({ code: '23514' })
    })
  })

  it('número → NULL no lo es', async () => {
    await enTransaccion(async () => {
      await expect(insertarValor('NEGOCIO', 'usuarios', null, 0)).resolves.toBeTruthy()
    })
  })

  it('compara con lo vigente en la fecha nueva, no con lo vigente hoy', async () => {
    // Hay un recorte anunciado a 5 que rige en 40 días (de un ilimitado
    // de hoy). Un 5 a los 50 días ya no recorta nada: lo vigente ahí es 5.
    await enTransaccion(async () => {
      await insertarValor('NEGOCIO', 'usuarios', null, 0)
      await insertarValor('NEGOCIO', 'usuarios', 5, 40)
      await expect(
        owner.query(
          `INSERT INTO funciones_de_plan (id, plan_id, funcion, valor, anunciado_en, vigente_desde)
           VALUES (gen_random_uuid(), $1, 'usuarios', 5, now() + interval '25 days', now() + interval '50 days')`,
          [await idPlan('NEGOCIO')],
        ),
      ).resolves.toBeTruthy()
    })
  })

  it('una suba intercalada no convierte en recorte sin aviso a la fila que ya estaba programada', async () => {
    // Programado: 5 → 5 en 10 días (nada cambia). Si ahora entra un 8 que
    // rige hoy, la fila de los 10 días pasa a bajar de 8 a 5 con 10 días de
    // aviso: un recorte por la puerta de atrás.
    await enTransaccion(async () => {
      await insertarValor('NEGOCIO', 'usuarios', 5, 10)
      await expect(insertarValor('NEGOCIO', 'usuarios', 8, 0)).rejects.toMatchObject({ code: '23514' })
    })
    // Con la fila programada a más de 30 días del anuncio, la suba entra.
    await enTransaccion(async () => {
      await insertarValor('NEGOCIO', 'usuarios', 5, 30)
      await expect(insertarValor('NEGOCIO', 'usuarios', 8, 0)).resolves.toBeTruthy()
    })
  })

  it('una segunda carga inicial para el mismo plan y función se rechaza', async () => {
    await enTransaccion(async () => {
      await expect(
        owner.query(
          `INSERT INTO funciones_de_plan (id, plan_id, funcion, valor, anunciado_en, vigente_desde, carga_inicial)
           VALUES (gen_random_uuid(), $1, 'usuarios', 1, now(), now(), true)`,
          [await idPlan('NEGOCIO')],
        ),
      ).rejects.toMatchObject({ code: '23505' })
    })
  })
})

describe('excepciones_de_funcion', () => {
  const insertarExcepcion = (tenant: string, funcion: string, valor: number | null) =>
    owner.query(
      `INSERT INTO excepciones_de_funcion (id, tenant_id, funcion, valor)
       VALUES (gen_random_uuid(), $1, $2, $3) RETURNING id`,
      [tenant, funcion, valor],
    )

  it('valida el valor igual que las filas de plan', async () => {
    const tenant = await crearTenant(owner, 'funciones-valida')
    await expect(insertarExcepcion(tenant, 'arka', 1)).rejects.toMatchObject({ code: '23503' })
    await expect(insertarExcepcion(tenant, 'arca', 2)).rejects.toMatchObject({ code: '23514' })
    await expect(insertarExcepcion(tenant, 'arca', null)).rejects.toMatchObject({ code: '23514' })
    await expect(insertarExcepcion(tenant, 'usuarios', -1)).rejects.toMatchObject({ code: '23514' })
    // Por debajo del plan y sin aviso: es un acuerdo con ese cliente (decisión 12).
    await expect(insertarExcepcion(tenant, 'arca', 0)).resolves.toBeTruthy()
    await expect(insertarExcepcion(tenant, 'usuarios', null)).resolves.toBeTruthy()
  })

  it('a lo sumo una sin quitar por local y función; quitada, entra otra', async () => {
    const tenant = await crearTenant(owner, 'funciones-una-viva')
    const { rows } = await insertarExcepcion(tenant, 'usuarios', 20)
    await expect(insertarExcepcion(tenant, 'usuarios', 30)).rejects.toMatchObject({ code: '23505' })
    await owner.query('UPDATE excepciones_de_funcion SET quitada_en = now() WHERE id = $1', [rows[0].id])
    await expect(insertarExcepcion(tenant, 'usuarios', 30)).resolves.toBeTruthy()
  })

  it('se borra con el tenant', async () => {
    const tenant = await crearTenant(owner, 'funciones-cascada')
    await insertarExcepcion(tenant, 'bot', 1)
    await owner.query('DELETE FROM tenants WHERE id = $1', [tenant])
    const { rows } = await owner.query(
      'SELECT count(*)::int AS n FROM excepciones_de_funcion WHERE tenant_id = $1',
      [tenant],
    )
    expect(rows[0].n).toBe(0)
  })
})

describe('privilegios del rol de la app', () => {
  it('lee el catálogo y los valores de plan', async () => {
    const { rows } = await app.query(
      'SELECT (SELECT count(*) FROM funciones)::int AS f, (SELECT count(*) FROM funciones_de_plan WHERE carga_inicial)::int AS v',
    )
    expect(rows[0]).toEqual({ f: 6, v: 18 })
  })

  it('no puede escribir en ninguna de las tres tablas', async () => {
    const tenant = await crearTenant(owner, 'funciones-sin-escritura')
    await app.query('BEGIN')
    try {
      // Con su propio tenant en la GUC: aun así no puede darse una excepción.
      await app.query(`SELECT set_config('arandano.tenant_id', $1, true)`, [tenant])
      for (const sql of [
        `INSERT INTO funciones (clave, tipo, rotulo, orden) VALUES ('x', 'INTERRUPTOR', 'x', 99)`,
        'UPDATE funciones SET orden = orden',
        'DELETE FROM funciones WHERE false',
        `INSERT INTO funciones_de_plan (id, plan_id, funcion, valor, anunciado_en, vigente_desde)
           SELECT gen_random_uuid(), id, 'arca', 1, now(), now() FROM planes_comerciales LIMIT 1`,
        'UPDATE funciones_de_plan SET valor = valor',
        'DELETE FROM funciones_de_plan WHERE false',
        `INSERT INTO excepciones_de_funcion (id, tenant_id, funcion, valor)
           VALUES (gen_random_uuid(), '${tenant}', 'arca', 1)`,
        'UPDATE excepciones_de_funcion SET valor = valor',
        'DELETE FROM excepciones_de_funcion WHERE false',
      ]) {
        await app.query('SAVEPOINT s')
        await expect(app.query(sql), sql).rejects.toMatchObject({ code: '42501' })
        await app.query('ROLLBACK TO SAVEPOINT s')
      }
    } finally {
      await app.query('ROLLBACK')
    }
  })

  it('sólo lee las excepciones de su tenant', async () => {
    const propio = await crearTenant(owner, 'funciones-propio')
    const ajeno = await crearTenant(owner, 'funciones-ajeno')
    await owner.query(
      `INSERT INTO excepciones_de_funcion (id, tenant_id, funcion, valor)
       VALUES (gen_random_uuid(), $1, 'arca', 1), (gen_random_uuid(), $2, 'bot', 1)`,
      [propio, ajeno],
    )
    await app.query('BEGIN')
    try {
      await app.query(`SELECT set_config('arandano.tenant_id', $1, true)`, [propio])
      const { rows } = await app.query('SELECT tenant_id, funcion FROM excepciones_de_funcion')
      expect(rows).toEqual([{ tenant_id: propio, funcion: 'arca' }])
    } finally {
      await app.query('ROLLBACK')
    }
    // Sin GUC, nada.
    const { rows } = await app.query('SELECT count(*)::int AS n FROM excepciones_de_funcion')
    expect(rows[0].n).toBe(0)
  })
})
