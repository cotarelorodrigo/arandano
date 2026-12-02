import { describe, it, expect, vi, beforeEach } from 'vitest'

// Las guardas frente al ACCESO efectivo (decisión 11 del spec del cobro):
// la suspensión manual sigue siendo un bloqueo total, la suspensión por falta
// de pago deja entrar al dueño sólo a /suscripcion, y la gracia se comporta
// como si nada. Mismo armado de mocks que lib/auth/sesion.test.ts.

const estado = vi.hoisted(() => ({
  resolucion: null as unknown,
  usuario: null as unknown,
}))

vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/lib/tenant/desde-request', () => ({
  tenantDelRequest: async () => estado.resolucion,
}))
vi.mock('@/lib/auth/origen', () => ({ origenDelRequest: async () => 'http://x.test' }))
vi.mock('@/lib/auth/para-tenant', () => ({
  authParaTenant: () => ({
    api: { getSession: async () => (estado.usuario ? { user: estado.usuario } : null) },
  }),
}))

const redirigido = vi.hoisted(() =>
  vi.fn((destino: string) => {
    throw new Error(`REDIRECT:${destino}`)
  }),
)
const prohibido = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('FORBIDDEN')
  }),
)
const inexistente = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('NOT_FOUND')
  }),
)
vi.mock('next/navigation', () => ({ redirect: redirigido, forbidden: prohibido, notFound: inexistente }))

const { sesionActual, exigirSesion, exigirDuenioParaSuscripcion } = await import('./sesion')

type Acceso = 'normal' | 'gracia' | 'suspendido_por_pago' | 'suspendido'

function tenantCon(acceso: Acceso) {
  return {
    tipo: 'tenant',
    tenant: {
      id: 't1',
      nombre: 'Flor',
      estado: acceso === 'suspendido' ? 'SUSPENDIDO' : 'ACTIVO',
      accesoHasta: null,
      planId: null,
      acceso,
    },
    subdominio: 'flor',
  }
}

const DUENO = { id: 'u1', name: 'Flor', email: 'f@x.test', rol: 'DUENO', desactivadoEn: null }
const EMPLEADO = { id: 'u2', name: 'Juan', email: 'j@x.test', rol: 'EMPLEADO', desactivadoEn: null }

beforeEach(() => {
  redirigido.mockClear()
  prohibido.mockClear()
  inexistente.mockClear()
})

describe('suspendido por falta de pago', () => {
  beforeEach(() => {
    estado.resolucion = tenantCon('suspendido_por_pago')
  })

  it('sesionActual devuelve la sesión: el dueño tiene que poder pagar', async () => {
    estado.usuario = DUENO
    expect((await sesionActual())?.usuario.rol).toBe('DUENO')
  })

  it('un EMPLEADO choca con 403 en exigirSesion', async () => {
    estado.usuario = EMPLEADO
    await expect(exigirSesion()).rejects.toThrow('FORBIDDEN')
    expect(prohibido).toHaveBeenCalled()
    expect(redirigido).not.toHaveBeenCalled()
  })

  it('al DUENO exigirSesion lo manda a /suscripcion', async () => {
    estado.usuario = DUENO
    await expect(exigirSesion()).rejects.toThrow('REDIRECT')
    expect(redirigido).toHaveBeenCalledWith('/suscripcion')
    expect(prohibido).not.toHaveBeenCalled()
  })

  it('exigirDuenioParaSuscripcion deja pasar al DUENO', async () => {
    estado.usuario = DUENO
    const sesion = await exigirDuenioParaSuscripcion()
    expect(sesion.usuario.rol).toBe('DUENO')
    expect(redirigido).not.toHaveBeenCalled()
    expect(prohibido).not.toHaveBeenCalled()
  })

  it('exigirDuenioParaSuscripcion le da 403 a un EMPLEADO', async () => {
    estado.usuario = EMPLEADO
    await expect(exigirDuenioParaSuscripcion()).rejects.toThrow('FORBIDDEN')
  })
})

describe('suspendido a mano', () => {
  beforeEach(() => {
    estado.resolucion = tenantCon('suspendido')
  })

  it('sesionActual sigue siendo null', async () => {
    estado.usuario = DUENO
    expect(await sesionActual()).toBeNull()
  })

  it('exigirSesion sigue mandando a /login', async () => {
    estado.usuario = DUENO
    await expect(exigirSesion()).rejects.toThrow('REDIRECT')
    expect(redirigido).toHaveBeenCalledWith('/login')
  })

  // Sin sesión (sesionActual da null ante un suspendido a mano), pero mandarlo
  // a /login sería mandarlo a otra pantalla que también lo rebota: la función
  // decide el 403 mirando el tenant ella misma.
  it('exigirDuenioParaSuscripcion da 403 y no manda a /login', async () => {
    estado.usuario = DUENO
    await expect(exigirDuenioParaSuscripcion()).rejects.toThrow('FORBIDDEN')
    expect(redirigido).not.toHaveBeenCalled()
  })
})

describe('gracia y normal', () => {
  it('en gracia un EMPLEADO entra como siempre', async () => {
    estado.resolucion = tenantCon('gracia')
    estado.usuario = EMPLEADO
    expect((await exigirSesion()).usuario.rol).toBe('EMPLEADO')
    expect(redirigido).not.toHaveBeenCalled()
    expect(prohibido).not.toHaveBeenCalled()
  })

  it('exigirDuenioParaSuscripcion sin sesión manda a /login', async () => {
    estado.resolucion = tenantCon('normal')
    estado.usuario = null
    await expect(exigirDuenioParaSuscripcion()).rejects.toThrow('REDIRECT')
    expect(redirigido).toHaveBeenCalledWith('/login')
  })

  it('exigirDuenioParaSuscripcion le da 403 a un EMPLEADO de un local al día', async () => {
    estado.resolucion = tenantCon('normal')
    estado.usuario = EMPLEADO
    await expect(exigirDuenioParaSuscripcion()).rejects.toThrow('FORBIDDEN')
  })
})

// Review de Task 4: en el ápex (o en un subdominio que no es de ningún local)
// no hay a qué login mandar a nadie — /login también da 404 ahí. La respuesta
// honesta es la misma que la de esa pantalla.
describe('fuera de un local', () => {
  it('exigirDuenioParaSuscripcion en el ápex da 404 y no manda a /login', async () => {
    estado.resolucion = { tipo: 'apex' }
    estado.usuario = DUENO
    await expect(exigirDuenioParaSuscripcion()).rejects.toThrow('NOT_FOUND')
    expect(redirigido).not.toHaveBeenCalled()
  })
})
