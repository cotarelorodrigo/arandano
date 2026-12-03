import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { runChecks } from '@/lib/health/runChecks'

// El check de postgres habla con el pool real; acá sólo interesa qué hace con
// la respuesta, no que haya una base levantada.
const query = vi.fn()
const clienteQuery = vi.fn()
const release = vi.fn()
vi.mock('@/lib/db', () => ({
  pool: {
    query: (...a: unknown[]) => query(...a),
    // El check de tenant necesita la MISMA conexión para las dos mitades:
    // set_config(..., true) es local a la transacción, y pool.query() no
    // garantiza que dos llamadas caigan en el mismo cliente.
    connect: async () => ({
      query: (...a: unknown[]) => clienteQuery(...a),
      release: () => release(),
    }),
  },
}))

// El check de planes pregunta por funcionesDelLocal; contra la base de verdad
// lo prueba test/health-planes.test.ts. Acá sólo qué hace con la respuesta.
const funcionesDelLocal = vi.fn()
vi.mock('@/lib/planes/funciones', () => ({
  funcionesDelLocal: (...a: unknown[]) => funcionesDelLocal(...a),
}))

async function correrPostgresCheck() {
  const { checks } = await import('@/lib/health/checks')
  // Sólo el check de postgres: desde que se sumó el check de tenant, `checks`
  // trae un tercero que también puede fallar (p. ej. sin
  // TENANT_CANARIO_SUBDOMINIO, que este describe no define), y estos tests
  // afirman sobre `report.status` en conjunto — aislar el check bajo prueba es
  // lo que hace que esa afirmación siga hablando sólo de postgres.
  const check = checks.find((c) => c.name === 'postgres')!
  return runChecks([check])
}

describe('check de postgres', () => {
  const entornoOriginal = process.env.ARANDANO_DB_ESPERADA

  beforeEach(() => {
    query.mockReset()
    vi.resetModules()
  })

  afterEach(() => {
    if (entornoOriginal === undefined) delete process.env.ARANDANO_DB_ESPERADA
    else process.env.ARANDANO_DB_ESPERADA = entornoOriginal
  })

  it('pasa y reporta la base cuando la identidad coincide', async () => {
    process.env.ARANDANO_DB_ESPERADA = 'arandano_prod'
    query.mockResolvedValue({ rows: [{ db: 'arandano_prod' }] })

    const report = await correrPostgresCheck()

    expect(report.status).toBe('ok')
    expect(report.checks[0].detail).toBe('db=arandano_prod')
  })

  it('falla cuando responde una base distinta de la esperada', async () => {
    // El escenario real: una app de prod con DATABASE_URL apuntando al
    // Postgres de dev. Con `SELECT 1` esto devolvía 200 y sano.
    process.env.ARANDANO_DB_ESPERADA = 'arandano_prod'
    query.mockResolvedValue({ rows: [{ db: 'arandano_dev' }] })

    const report = await correrPostgresCheck()

    expect(report.status).toBe('degraded')
    expect(report.checks[0].ok).toBe(false)
    expect(report.checks[0].detail).toContain('arandano_dev')
    expect(report.checks[0].detail).toContain('arandano_prod')
  })

  it('falla si ARANDANO_DB_ESPERADA no está definida, en vez de asumir que está bien', async () => {
    delete process.env.ARANDANO_DB_ESPERADA
    query.mockResolvedValue({ rows: [{ db: 'arandano_prod' }] })

    const report = await correrPostgresCheck()

    expect(report.status).toBe('degraded')
    expect(report.checks[0].detail).toContain('ARANDANO_DB_ESPERADA')
  })
})

describe('check de identidad del rol', () => {
  beforeEach(() => {
    query.mockReset()
    vi.resetModules()
    process.env.ARANDANO_DB_ESPERADA = 'arandano_prod'
  })

  function respuestaDeRol(fila: Record<string, unknown>) {
    query.mockImplementation((sql: string) => {
      if (String(sql).includes('current_database')) {
        return Promise.resolve({ rows: [{ db: 'arandano_prod' }] })
      }
      return Promise.resolve({ rows: [fila] })
    })
  }

  it('pasa con un rol sin privilegios', async () => {
    respuestaDeRol({ rol: 'arandano_app', super: false, bypassrls: false, es_dueno: false })
    const { checks } = await import('@/lib/health/checks')
    const reporte = await runChecks(checks)
    const rol = reporte.checks.find((c) => c.name === 'rol')
    expect(rol?.ok).toBe(true)
    expect(rol?.detail).toBe('rol=arandano_app')
  })

  it('falla si el rol es superusuario, porque RLS se ignoraría en silencio', async () => {
    respuestaDeRol({ rol: 'arandano_dev', super: true, bypassrls: false, es_dueno: false })
    const { checks } = await import('@/lib/health/checks')
    const reporte = await runChecks(checks)
    const rol = reporte.checks.find((c) => c.name === 'rol')
    expect(rol?.ok).toBe(false)
    expect(rol?.detail).toMatch(/superusuario/i)
  })

  it('falla si el rol tiene BYPASSRLS', async () => {
    respuestaDeRol({ rol: 'arandano_app', super: false, bypassrls: true, es_dueno: false })
    const { checks } = await import('@/lib/health/checks')
    const reporte = await runChecks(checks)
    expect(reporte.checks.find((c) => c.name === 'rol')?.detail).toMatch(/bypassrls/i)
  })

  it('falla si el rol es dueño de las tablas, porque el dueño está exento', async () => {
    respuestaDeRol({ rol: 'arandano_owner', super: false, bypassrls: false, es_dueno: true })
    const { checks } = await import('@/lib/health/checks')
    const reporte = await runChecks(checks)
    expect(reporte.checks.find((c) => c.name === 'rol')?.detail).toMatch(/due/i)
  })
})

describe('check de tenant', () => {
  const original = process.env.TENANT_CANARIO_SUBDOMINIO

  beforeEach(() => {
    query.mockReset()
    clienteQuery.mockReset()
    release.mockReset()
    vi.resetModules()
    process.env.TENANT_CANARIO_SUBDOMINIO = 'canario'
  })

  afterEach(() => {
    if (original === undefined) delete process.env.TENANT_CANARIO_SUBDOMINIO
    else process.env.TENANT_CANARIO_SUBDOMINIO = original
  })

  async function correrTenantCheck() {
    const { checks } = await import('@/lib/health/checks')
    const check = checks.find((c) => c.name === 'tenant')!
    const { runChecks } = await import('@/lib/health/runChecks')
    return runChecks([check])
  }

  /** Programa las respuestas de la conexión dedicada: BEGIN, set_config,
   *  count propio, set_config, count ajeno, ROLLBACK. */
  function conCuentas(propio: number, ajeno: number) {
    clienteQuery.mockImplementation((sql: string) => {
      if (/count/.test(sql)) {
        const n = clienteQuery.mock.calls.filter((c) => /count/.test(c[0] as string)).length
        return Promise.resolve({ rows: [{ n: n === 1 ? propio : ajeno }] })
      }
      return Promise.resolve({ rows: [] })
    })
  }

  it('pasa cuando el canario existe y RLS filtra en las dos direcciones', async () => {
    query.mockResolvedValue({ rows: [{ id: 'id-del-canario' }] })
    conCuentas(1, 0)

    const report = await correrTenantCheck()

    expect(report.status).toBe('ok')
    expect(report.checks[0].detail).toBe('canario=canario')
    expect(release).toHaveBeenCalled()
  })

  it('falla si el canario no existe', async () => {
    query.mockResolvedValue({ rows: [] })

    const report = await correrTenantCheck()

    expect(report.status).toBe('degraded')
    // toMatch(/no existe/) y no toContain('canario'): el detail de ÉXITO
    // ("canario=canario") también contiene la palabra "canario", así que ese
    // toContain pasaría igual si el check devolviera el string de éxito por
    // error.
    expect(report.checks[0].detail).toMatch(/no existe/)
  })

  // La mitad que hace que este check valga algo. Sin ella, el check pasa
  // igual con RLS apagado — que es exactamente el estado que existe para
  // detectar.
  it('falla si con un tenant_id inventado igual ve filas', async () => {
    query.mockResolvedValue({ rows: [{ id: 'id-del-canario' }] })
    conCuentas(1, 3)

    const report = await correrTenantCheck()

    expect(report.status).toBe('degraded')
    expect(report.checks[0].detail).toMatch(/RLS/)
  })

  it('falla si con el tenant_id del canario no ve su propia fila', async () => {
    query.mockResolvedValue({ rows: [{ id: 'id-del-canario' }] })
    conCuentas(0, 0)

    const report = await correrTenantCheck()

    expect(report.status).toBe('degraded')
    // Como sus hermanos: sin esto, el test pasaría igual si el check
    // fallara por cualquier otro motivo, no específicamente por el conteo
    // "propio".
    expect(report.checks[0].detail).toMatch(/tendría que devolver 1/)
  })

  it('falla ruidosamente si falta TENANT_CANARIO_SUBDOMINIO', async () => {
    delete process.env.TENANT_CANARIO_SUBDOMINIO
    const report = await correrTenantCheck()

    expect(report.status).toBe('degraded')
    expect(report.checks[0].detail).toContain('TENANT_CANARIO_SUBDOMINIO')
  })

  it('emite ROLLBACK y suelta la conexión aunque la transacción falle', async () => {
    query.mockResolvedValue({ rows: [{ id: 'id-del-canario' }] })
    clienteQuery.mockRejectedValue(new Error('se cayó la base'))

    await correrTenantCheck()

    // Hallazgo 1 de la review: sin este ROLLBACK explícito en el catch,
    // pg-pool devuelve el cliente al pool todavía adentro de la transacción
    // abortada (25P02) -- ninguna consulta futura de cualquiera que lo tome
    // vuelve a funcionar, ni siquiera la próxima corrida de este mismo check.
    expect(clienteQuery).toHaveBeenCalledWith('ROLLBACK')
    expect(release).toHaveBeenCalled()
  })
})

describe('check de planes', () => {
  const original = process.env.TENANT_CANARIO_SUBDOMINIO

  beforeEach(() => {
    query.mockReset()
    funcionesDelLocal.mockReset()
    vi.resetModules()
    process.env.TENANT_CANARIO_SUBDOMINIO = 'canario'
  })

  afterEach(() => {
    if (original === undefined) delete process.env.TENANT_CANARIO_SUBDOMINIO
    else process.env.TENANT_CANARIO_SUBDOMINIO = original
  })

  async function correrPlanesCheck() {
    const { checks } = await import('@/lib/health/checks')
    const check = checks.find((c) => c.name === 'planes')
    expect(check, 'el check de planes tiene que estar en la lista').toBeDefined()
    return runChecks([check!])
  }

  function conFunciones(ventas: boolean, usuarios: number | null) {
    funcionesDelLocal.mockResolvedValue({
      tiene: (f: string) => (f === 'ventas_stock_caja' ? ventas : false),
      limite: () => usuarios,
    })
  }

  it('pregunta por el canario como trial: acceso en el futuro y sin plan', async () => {
    query.mockResolvedValue({ rows: [{ id: 'id-del-canario' }] })
    conFunciones(true, 15)

    const report = await correrPlanesCheck()

    expect(report.status).toBe('ok')
    expect(report.checks[0].detail).toBe('trial=ventas_stock_caja,usuarios=15')
    const [tenant, ahora] = funcionesDelLocal.mock.calls[0] as [
      { id: string; accesoHasta: Date | null; planId: string | null },
      Date,
    ]
    expect(tenant.id).toBe('id-del-canario')
    expect(tenant.planId).toBeNull()
    // No exento: un accesoHasta null volvería sin consultar, que es justo lo
    // que este check existe para no hacer.
    expect(tenant.accesoHasta).toBeInstanceOf(Date)
    expect(tenant.accesoHasta!.getTime()).toBeGreaterThan(ahora.getTime())
  })

  it('falla si el trial resuelve sin ventas_stock_caja', async () => {
    query.mockResolvedValue({ rows: [{ id: 'id-del-canario' }] })
    conFunciones(false, 15)

    const report = await correrPlanesCheck()

    expect(report.status).toBe('degraded')
    expect(report.checks[0].detail).toMatch(/sin ventas_stock_caja/)
  })

  it('falla si el trial resuelve 0 usuarios (la falla cerrada de una fila que no se ve)', async () => {
    query.mockResolvedValue({ rows: [{ id: 'id-del-canario' }] })
    conFunciones(true, 0)

    const report = await correrPlanesCheck()

    expect(report.status).toBe('degraded')
    expect(report.checks[0].detail).toMatch(/resuelve 0 usuarios/)
  })

  // El número es comercial: el dueño lo cambia con planes:funcion sin deploy,
  // y el healthcheck no puede ponerse rojo por eso.
  it.each([
    [8, 'usuarios=8'],
    [40, 'usuarios=40'],
    [null, 'usuarios=ilimitado'],
  ] as const)('pasa con cualquier límite que exista (%s)', async (usuarios, detalle) => {
    query.mockResolvedValue({ rows: [{ id: 'id-del-canario' }] })
    conFunciones(true, usuarios)

    const report = await correrPlanesCheck()

    expect(report.status).toBe('ok')
    expect(report.checks[0].detail).toBe(`trial=ventas_stock_caja,${detalle}`)
  })

  it('falla si la consulta tira (p. ej. sin GRANT)', async () => {
    query.mockResolvedValue({ rows: [{ id: 'id-del-canario' }] })
    funcionesDelLocal.mockRejectedValue(new Error('permission denied for table funciones'))

    const report = await correrPlanesCheck()

    expect(report.status).toBe('degraded')
    expect(report.checks[0].detail).toMatch(/permission denied/)
  })

  it('falla si el canario no existe', async () => {
    query.mockResolvedValue({ rows: [] })

    const report = await correrPlanesCheck()

    expect(report.status).toBe('degraded')
    expect(report.checks[0].detail).toMatch(/no existe/)
    expect(funcionesDelLocal).not.toHaveBeenCalled()
  })
})
