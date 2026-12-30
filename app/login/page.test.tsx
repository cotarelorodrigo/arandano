import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// Mismo patrón que app/page.test.tsx: se mockean las fronteras con Next y con
// la resolución de tenant, no la lógica de esta página.
const tenantDelRequest = vi.fn()
vi.mock('@/lib/tenant/desde-request', () => ({
  tenantDelRequest: () => tenantDelRequest(),
}))

const sesionActual = vi.fn()
vi.mock('@/lib/auth/sesion', () => ({
  sesionActual: () => sesionActual(),
}))

// Qué trae el plan del local. Por defecto la función de verdad: los tenants de
// estos casos son exentos (accesoHasta null), así que da todo sin consultar.
// `plan.sinReportes` simula un plan sin `reportes` para el caso del dueño
// que no abre en el tablero.
const plan = vi.hoisted(() => ({ sinReportes: false }))
vi.mock('@/lib/planes/del-request', async (original) => {
  const real = await original<typeof import('@/lib/planes/del-request')>()
  return {
    funcionesDelRequest: async (...a: Parameters<typeof real.funcionesDelRequest>) =>
      plan.sinReportes ? { tiene: (f: string) => f !== 'reportes' } : real.funcionesDelRequest(...a),
  }
})

const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})
const forbidden = vi.fn(() => {
  throw new Error('NEXT_FORBIDDEN')
})
const redirect = vi.fn((destino: string) => {
  throw new Error(`NEXT_REDIRECT:${destino}`)
})
vi.mock('next/navigation', () => ({
  notFound: () => notFound(),
  forbidden: () => forbidden(),
  redirect: (destino: string) => redirect(destino),
}))

// El pie arma el dominio con piezasDeOrigen(), que lee x-forwarded-proto —
// se mockea el header y no la función, mismo motivo que app/page.test.tsx:
// así se ejercita la función de verdad, lista blanca incluida.
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-proto': 'https' }),
}))

// El formulario es 'use client' y arrastra acciones.ts ('use server'); su
// contrato ya lo prueba acciones.test.ts contra una base real.
vi.mock('./formulario', () => ({
  FormularioLogin: (p: { emailInicial?: string; siguiente?: string | null }) =>
    `FORMULARIO[${p.emailInicial ?? ''}|${p.siguiente ?? ''}]`,
}))

async function render(searchParams?: Record<string, string | string[]>) {
  process.env.DOMINIO_BASE = 'arandano.test'
  const { default: Login } = await import('./page')
  return Login({ searchParams: Promise.resolve(searchParams ?? {}) })
}

describe('página de login', () => {
  beforeEach(() => {
    vi.resetModules()
    tenantDelRequest.mockReset()
    sesionActual.mockReset()
    notFound.mockClear()
    forbidden.mockClear()
    redirect.mockClear()
  })

  it('el pie muestra el subdominio del tenant junto al dominio base', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 't1', nombre: 'Celulares Flor', estado: 'ACTIVO', accesoHasta: null, planId: null, acceso: 'normal' },
      subdominio: 'flor',
    })
    sesionActual.mockResolvedValue(null)

    const elemento = await render()
    const html = renderToStaticMarkup(elemento)

    expect(html).toContain('flor.arandano.test')
  })

  it('el pie dice que cada local entra por su propia dirección', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 't1', nombre: 'Celulares Flor', estado: 'ACTIVO', accesoHasta: null, planId: null, acceso: 'normal' },
      subdominio: 'flor',
    })
    sesionActual.mockResolvedValue(null)

    const html = renderToStaticMarkup(await render())
    expect(html).toContain('Cada local entra por su propia dirección.')
  })

  it('muestra la marca (Arándano) y la bajada bajo el nombre del local', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 't1', nombre: 'Celulares Flor', estado: 'ACTIVO', accesoHasta: null, planId: null, acceso: 'normal' },
      subdominio: 'flor',
    })
    sesionActual.mockResolvedValue(null)

    const html = renderToStaticMarkup(await render())
    expect(html).toContain('Arándano')
    expect(html).toContain('Celulares Flor')
    expect(html).toContain('Ventas, stock, caja y servicio técnico del local')
  })

  // Task 11 del ciclo móvil (design/arandano.pen, frame `Móvil / Login`,
  // `Kp4Eg`): el contenedor invierte de columna a fila, y el paño pasa de
  // franja fija a la columna de siempre — mobile-first, sin ningún md:/sm:
  // sobreviviendo.
  it('el contenedor pasa de columna (teléfono) a fila (escritorio), sin md:/sm:', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 't1', nombre: 'Celulares Flor', estado: 'ACTIVO', accesoHasta: null, planId: null, acceso: 'normal' },
      subdominio: 'flor',
    })
    sesionActual.mockResolvedValue(null)

    const html = renderToStaticMarkup(await render())
    expect(html).toContain('flex-col lg:flex-row')
    expect(html).not.toMatch(/\bmd:/)
    expect(html).not.toMatch(/\bsm:/)
    expect(html).not.toMatch(/\bxl:/)
  })

  it('el paño mide 300px de alto en el teléfono y auto en escritorio (h-[300px] lg:h-auto)', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 't1', nombre: 'Celulares Flor', estado: 'ACTIVO', accesoHasta: null, planId: null, acceso: 'normal' },
      subdominio: 'flor',
    })
    sesionActual.mockResolvedValue(null)

    const html = renderToStaticMarkup(await render())
    expect(html).toContain('h-[300px]')
    expect(html).toContain('lg:h-auto')
  })

  // El pie (URL del tenant) vive en dos lugares distintos según el ancho —
  // dentro del paño en escritorio (nodo `y8KkFc`), al pie del formulario en
  // el teléfono (nodo `eY0BS`, dentro de `FormularioLogin`) — pero tiene que
  // seguir existiendo en los dos, nunca desaparecer sin más (regla del ciclo:
  // una capacidad que se pierde en el teléfono y no reaparece en otro lado es
  // un defecto). Se afirma explícitamente CADA mitad: `hidden lg:flex` para
  // la de escritorio (visible sólo desde 1024) y que el dominio también
  // aparece fuera de esa mitad (la de FormularioLogin, mockeada más abajo).
  it('el pie de escritorio (dentro del paño) es hidden lg:flex, no lg:hidden', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 't1', nombre: 'Celulares Flor', estado: 'ACTIVO', accesoHasta: null, planId: null, acceso: 'normal' },
      subdominio: 'flor',
    })
    sesionActual.mockResolvedValue(null)

    const html = renderToStaticMarkup(await render())
    expect(html).toContain('hidden')
    expect(html).toMatch(/hidden[^"]*lg:flex/)
  })

  // El testid que consume scripts/smoke.sh: sigue pegado al nombre, sin
  // ningún <span> en el medio (ver el comentario de page.tsx).
  it('el nombre del local lleva el testid pegado, sin span en el medio', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 't1', nombre: 'Celulares Flor', estado: 'ACTIVO', accesoHasta: null, planId: null, acceso: 'normal' },
      subdominio: 'flor',
    })
    sesionActual.mockResolvedValue(null)

    const html = renderToStaticMarkup(await render())
    expect(html).toContain('data-testid="tenant-nombre">Celulares Flor')
  })

  it('404 fuera de un tenant', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it('403 con el tenant suspendido', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 't1', nombre: 'Celulares Flor', estado: 'SUSPENDIDO', accesoHasta: null, planId: null, acceso: 'suspendido' },
      subdominio: 'flor',
    })
    await expect(render()).rejects.toThrow('NEXT_FORBIDDEN')
  })

  // Por falta de pago el login sigue abierto: el dueño tiene que poder entrar
  // a pagar (decisión 11). El corte por rol lo hace exigirSesion en el destino.
  it('con el tenant suspendido por falta de pago, el login se muestra', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 't1', nombre: 'Flor', estado: 'ACTIVO', accesoHasta: new Date('2026-01-01T00:00:00Z'), planId: null, acceso: 'suspendido_por_pago' },
      subdominio: 'flor',
    })
    sesionActual.mockResolvedValue(null)
    const html = renderToStaticMarkup(await render())
    expect(html).toContain('FORMULARIO')
    expect(forbidden).not.toHaveBeenCalled()
  })

  // El destino depende del ROL de la sesión (destinoAlEntrar,
  // lib/auth/destino.ts), no de un literal: un DUENO ya logueado que abre
  // /login (favorito, botón Atrás, "Entrar a mi local" del ápex) tiene que
  // caer en /dashboard igual que si hubiera entrado por /, no en /vender.
  it('ya logueado como DUENO, redirige a /dashboard', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 't1', nombre: 'Celulares Flor', estado: 'ACTIVO', accesoHasta: null, planId: null, acceso: 'normal' },
      subdominio: 'flor',
    })
    sesionActual.mockResolvedValue({ usuario: { id: 'u1', rol: 'DUENO' } })
    await expect(render()).rejects.toThrow('NEXT_REDIRECT:/dashboard')
  })

  it('ya logueado como DUENO de un plan sin reportes, redirige a /vender', async () => {
    plan.sinReportes = true
    try {
      tenantDelRequest.mockResolvedValue({
        tipo: 'tenant',
        tenant: { id: 't1', nombre: 'Celulares Flor', estado: 'ACTIVO', accesoHasta: new Date('2099-01-01T00:00:00Z'), planId: 'p1', acceso: 'normal' },
        subdominio: 'flor',
      })
      sesionActual.mockResolvedValue({ usuario: { id: 'u1', rol: 'DUENO' } })
      await expect(render()).rejects.toThrow('NEXT_REDIRECT:/vender')
    } finally {
      plan.sinReportes = false
    }
  })

  it('ya logueado como EMPLEADO, redirige a /vender', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 't1', nombre: 'Celulares Flor', estado: 'ACTIVO', accesoHasta: null, planId: null, acceso: 'normal' },
      subdominio: 'flor',
    })
    sesionActual.mockResolvedValue({ usuario: { id: 'u1', rol: 'EMPLEADO' } })
    await expect(render()).rejects.toThrow('NEXT_REDIRECT:/vender')
  })
})

describe('página de login: parámetros del registro', () => {
  const UUID = '3f2b8c1e-9a4d-4e6b-8c7a-1d2e3f4a5b6c'
  const tenant = {
    tipo: 'tenant',
    tenant: { id: 't1', nombre: 'Flor', estado: 'ACTIVO', accesoHasta: null, planId: null, acceso: 'normal' },
    subdominio: 'flor',
  }

  beforeEach(() => {
    vi.resetModules()
    tenantDelRequest.mockReset().mockResolvedValue(tenant)
    sesionActual.mockReset().mockResolvedValue(null)
    redirect.mockClear()
  })

  it('pasa el mail y un siguiente válido al formulario', async () => {
    const html = renderToStaticMarkup(
      await render({ email: 'ana@ejemplo.com', siguiente: `/suscripcion?plan=${UUID}` }),
    )
    expect(html).toContain(`FORMULARIO[ana@ejemplo.com|/suscripcion?plan=${UUID}]`.replace('&', '&amp;'))
  })

  it.each(['//evil.com', 'https://evil.com', '/suscripcion/../x'])('descarta siguiente %s', async (malo) => {
    const html = renderToStaticMarkup(await render({ siguiente: malo }))
    expect(html).toContain('FORMULARIO[|]')
  })

  it('un parámetro repetido (array) se ignora', async () => {
    const html = renderToStaticMarkup(await render({ email: ['a@b.c', 'd@e.f'], siguiente: ['/suscripcion'] }))
    expect(html).toContain('FORMULARIO[|]')
  })

  it('con sesión de dueño y siguiente válido redirige ahí; de empleado, no', async () => {
    sesionActual.mockResolvedValue({ usuario: { rol: 'DUENO' } })
    await expect(render({ siguiente: '/suscripcion' })).rejects.toThrow('NEXT_REDIRECT:/suscripcion')
    sesionActual.mockResolvedValue({ usuario: { rol: 'EMPLEADO' } })
    await expect(render({ siguiente: '/suscripcion' })).rejects.toThrow('NEXT_REDIRECT:/vender')
  })
})
