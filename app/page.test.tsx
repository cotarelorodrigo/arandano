import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

const tenantDelRequest = vi.fn()
vi.mock('@/lib/tenant/desde-request', () => ({
  tenantDelRequest: () => tenantDelRequest(),
}))

// exigirSesion se mockea acá y no se deja correr de verdad: su implementación
// real depende de headers(), de authParaTenant y de Postgres, que son detalle
// de otro módulo (ver lib/auth/sesion.test.ts). Lo único que a esta página le
// importa es: sin sesión redirige, con sesión sigue de largo hacia /vender —
// el resultado de exigirSesion() ni se lee, así que a esta página le alcanza
// con que la promesa resuelva.
const exigirSesion = vi.fn()
vi.mock('@/lib/auth/sesion', () => ({
  exigirSesion: () => exigirSesion(),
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

// El formulario de la landing importa el action, y bajo vitest no hay
// servidor de Next para ejecutarlo.
vi.mock('@/app/sitio/acciones', () => ({ enviarLead: vi.fn() }))

// El titular de la landing viaja partido en tres líneas (una <span> por
// línea, para la animación de entrada): se lo busca en el texto, sin etiquetas.
const TITULAR = 'Todo el local en un solo lugar'
const texto = (html: string) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ')

// El ápex ahora arma el link de "Ya tengo cuenta" con piezasDeOrigen(), que lee
// x-forwarded-proto para decidir el protocolo. No se mockea piezasDeOrigen sino
// el header: así el test ejercita la función de verdad —incluida su lista
// blanca— y no una versión de mentira que podría divergir de ella.
const cabeceras = vi.hoisted(() => ({ proto: 'https' }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-proto': cabeceras.proto }),
}))

// Los precios de la landing salen de `precios_de_plan`. Se mockea la lectura y
// no la base: lo que esta página decide es qué hace con lo que recibe, incluido
// que la lectura tire.
const preciosDePlanes = vi.fn()
vi.mock('@/lib/suscripcion/precios', () => ({
  preciosDePlanes: (ahora: Date) => preciosDePlanes(ahora),
}))

// Lo que incluye cada plan sale del catálogo de funciones: mismo criterio.
const incluyeDePlanes = vi.fn()
vi.mock('@/lib/planes/para-precios', () => ({
  incluyeDePlanes: (ahora: Date) => incluyeDePlanes(ahora),
}))

const PRECIOS_DE_LA_BASE = [
  { planId: 'p1', clave: 'BASICO', nombre: 'Básico', vigente: 24900, proximo: null },
  { planId: 'p2', clave: 'NEGOCIO', nombre: 'Negocio', vigente: 44900, proximo: null },
  { planId: 'p3', clave: 'PROFESIONAL', nombre: 'Profesional', vigente: 89900, proximo: null },
]

async function render() {
  const { default: Home } = await import('@/app/page')
  return Home()
}

describe('página raíz', () => {
  beforeEach(() => {
    vi.resetModules()
    tenantDelRequest.mockReset()
    exigirSesion.mockReset()
    notFound.mockClear()
    forbidden.mockClear()
    redirect.mockClear()
    preciosDePlanes.mockReset()
    preciosDePlanes.mockResolvedValue(PRECIOS_DE_LA_BASE)
    incluyeDePlanes.mockReset()
    incluyeDePlanes.mockResolvedValue({ BASICO: [{ texto: '7 usuarios de prueba', proximamente: false }] })
  })

  it('404 para un dominio ajeno', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'ajeno' })
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(exigirSesion).not.toHaveBeenCalled()
  })

  it('404 para un subdominio reservado', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'reservado', subdominio: 'admin' })
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(exigirSesion).not.toHaveBeenCalled()
  })

  it('404 para un subdominio inexistente', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'inexistente', subdominio: 'nadie' })
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(exigirSesion).not.toHaveBeenCalled()
  })

  // 403 y no 404, deliberadamente: son mensajes distintos para situaciones
  // distintas. Y antes de exigirSesion Y antes del redirect: un tenant
  // suspendido no llega ni a preguntar si hay sesión, y no puede terminar en
  // /vender para que otra cosa lo rebote sin decir por qué.
  it('403 para un tenant suspendido', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 'x', nombre: 'Flor', estado: 'SUSPENDIDO', accesoHasta: null, planId: null, acceso: 'suspendido' },
    })
    await expect(render()).rejects.toThrow('NEXT_FORBIDDEN')
    expect(notFound).not.toHaveBeenCalled()
    expect(exigirSesion).not.toHaveBeenCalled()
    expect(redirect).not.toHaveBeenCalled()
  })

  // La suspensión por falta de pago NO es el 403 de arriba: sigue a
  // exigirSesion, que es quien manda al dueño a /suscripcion (decisión 11).
  // Si / cortara acá, el dueño no tendría por dónde llegar a pagar.
  it('un tenant suspendido por falta de pago delega en exigirSesion', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 'x', nombre: 'Flor', estado: 'ACTIVO', accesoHasta: new Date('2026-01-01T00:00:00Z'), planId: null, acceso: 'suspendido_por_pago' },
    })
    exigirSesion.mockImplementation(() => {
      throw new Error('NEXT_REDIRECT:/suscripcion')
    })
    await expect(render()).rejects.toThrow('NEXT_REDIRECT:/suscripcion')
    expect(exigirSesion).toHaveBeenCalled()
    expect(forbidden).not.toHaveBeenCalled()
  })

  // Con el guard puesto, un tenant sin sesión ya no renderiza nada de la home:
  // exigirSesion() es quien decide, y en la realidad redirige a /login (ver
  // lib/auth/sesion.ts). Acá se simula esa redirección con el mismo patrón que
  // notFound/forbidden más arriba, porque a esta página sólo le importa que
  // delega en exigirSesion antes de renderizar, no cómo exigirSesion redirige.
  it('sin sesión, / delega en exigirSesion (que redirige a /login)', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 'x', nombre: 'Flor', estado: 'TRIAL', accesoHasta: null, planId: null, acceso: 'normal' },
    })
    exigirSesion.mockImplementation(() => {
      throw new Error('NEXT_REDIRECT:/login')
    })
    await expect(render()).rejects.toThrow('NEXT_REDIRECT:/login')
    expect(notFound).not.toHaveBeenCalled()
    expect(forbidden).not.toHaveBeenCalled()
  })

  // El home dejó de ser una pantalla: es la aplicación abierta en la pestaña
  // por defecto. Lo que se afirma es el DESTINO, que depende del ROL
  // (destinoAlEntrar, lib/auth/destino.ts) y no es un único literal: un DUENO
  // cae en /dashboard y un EMPLEADO en /vender, los dos casos de abajo.
  it('con sesión, un DUENO va a /dashboard', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 'x', nombre: 'Flor', estado: 'TRIAL', accesoHasta: null, planId: null, acceso: 'normal' },
    })
    exigirSesion.mockResolvedValue({ usuario: { id: 'u1', rol: 'DUENO' } })
    await expect(render()).rejects.toThrow('NEXT_REDIRECT:/dashboard')
    expect(redirect).toHaveBeenCalledWith('/dashboard')
  })

  // Sin `reportes` en el plan, /dashboard es una pantalla con candado: el
  // dueño abre en el mostrador (lib/auth/destino.ts).
  it('con sesión, un DUENO cuyo plan no trae reportes va a /vender', async () => {
    plan.sinReportes = true
    try {
      tenantDelRequest.mockResolvedValue({
        tipo: 'tenant',
        tenant: { id: 'x', nombre: 'Flor', estado: 'ACTIVO', accesoHasta: new Date('2099-01-01T00:00:00Z'), planId: 'p1', acceso: 'normal' },
      })
      exigirSesion.mockResolvedValue({ usuario: { id: 'u1', rol: 'DUENO' } })
      await expect(render()).rejects.toThrow('NEXT_REDIRECT:/vender')
    } finally {
      plan.sinReportes = false
    }
  })

  it('con sesión, un EMPLEADO va a /vender', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 'x', nombre: 'Flor', estado: 'TRIAL', accesoHasta: null, planId: null, acceso: 'normal' },
    })
    exigirSesion.mockResolvedValue({ usuario: { id: 'u1', rol: 'EMPLEADO' } })
    await expect(render()).rejects.toThrow('NEXT_REDIRECT:/vender')
    expect(redirect).toHaveBeenCalledWith('/vender')
  })

  // Mismo criterio que caso_home_responde en scripts/smoke.sh tras el fix de
  // review: el apex no sólo tiene que evitar notFound()/forbidden(), el
  // cuerpo tiene que estar libre de los testids de una página de tenant. Un
  // apex que por error resolviera a un tenant hubiera pasado la aserción
  // vieja igual.
  it('el apex renderiza la landing', async () => {
    process.env.DOMINIO_BASE = 'arandano.app'
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const elemento = await render()
    expect(notFound).not.toHaveBeenCalled()
    expect(forbidden).not.toHaveBeenCalled()
    expect(exigirSesion).not.toHaveBeenCalled()
    expect(redirect).not.toHaveBeenCalled()
    const html = renderToStaticMarkup(elemento)
    expect(texto(html)).toContain(TITULAR)
    expect(html).not.toContain('data-testid="tenant-nombre"')
  })

  it('la landing cotiza el precio vigente de la base', async () => {
    process.env.DOMINIO_BASE = 'arandano.app'
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const html = renderToStaticMarkup(await render())
    expect(preciosDePlanes).toHaveBeenCalled()
    expect(html).toContain('89.900')
    expect(html).not.toContain('79.900')
  })

  // El id que /registro reconoce es el de la fila de `planes`: sale de la
  // misma lectura que el precio, no de otra consulta.
  it('cada tarjeta de la landing lleva al registro con el id del plan de la base', async () => {
    process.env.DOMINIO_BASE = 'arandano.app'
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const html = renderToStaticMarkup(await render())
    for (const id of ['p1', 'p2', 'p3']) expect(html).toContain(`href="/registro?plan=${id}"`)
  })

  // Es lo que muestran Google y el link compartido, y ahí no entra la marca de
  // "Próximamente": mientras no se pueda emitir, no se nombra.
  it('la descripción de la portada no promete facturar', async () => {
    process.env.DOMINIO_BASE = 'arandano.app'
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const { generateMetadata } = await import('@/app/page')
    const meta = await generateMetadata()
    expect(meta.description).toContain('Ventas, stock')
    expect(JSON.stringify([meta.title, meta.description, meta.openGraph])).not.toMatch(/factur|arca\b/i)
  })

  it('la landing lista lo que incluye cada plan según el catálogo', async () => {
    process.env.DOMINIO_BASE = 'arandano.app'
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const html = renderToStaticMarkup(await render())
    expect(incluyeDePlanes).toHaveBeenCalled()
    expect(html).toContain('7 usuarios de prueba')
  })

  it('si la lectura del catálogo tira, la landing sale igual, con las tarjetas sin lista', async () => {
    process.env.DOMINIO_BASE = 'arandano.app'
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    incluyeDePlanes.mockRejectedValue(new Error('la base no responde'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const html = renderToStaticMarkup(await render())
      expect(texto(html)).toContain(TITULAR)
      expect(html).toContain('89.900')
      expect(html).not.toContain('7 usuarios de prueba')
      expect(error).toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
  })

  it('si la lectura de precios tira, la landing sale igual, sin los planes con precio', async () => {
    process.env.DOMINIO_BASE = 'arandano.app'
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    preciosDePlanes.mockRejectedValue(new Error('el plan PROFESIONAL no tiene precio vigente'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const html = renderToStaticMarkup(await render())
      expect(texto(html)).toContain(TITULAR)
      expect(html).toContain('lo armamos a medida')
      expect(html).not.toContain('RECOMENDADO')
      expect(error).toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
  })

  // El link de "Ya tengo cuenta" lo arma el navegador con las piezas que le baja
  // esta página. Cablearlas fue el defecto: decía siempre https:// y sin puerto,
  // que es correcto en producción y en dev manda a una dirección que no existe.
  // Se afirma acá, en la página, porque es el único lugar donde las piezas se
  // leen del entorno — entrar.test.tsx ya prueba la función pura con las dos.
  it('el ápex baja el protocolo y el puerto del entorno, no https cableado', async () => {
    process.env.DOMINIO_BASE = 'dev.arandano.app'
    process.env.PUERTO_PUBLICO = '3000'
    cabeceras.proto = 'http'
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    try {
      // Se mira el elemento y no el markup: el destino del link lo calcula el
      // navegador recién al enviar el formulario (Entrar es de cliente), así que
      // NO aparece en el HTML estático. Lo que esta página decide, y lo único
      // que puede romper acá, son las piezas que le pasa hacia abajo.
      const elemento = (await render()) as { props: { base: unknown } }
      expect(elemento.props.base).toEqual({
        protocolo: 'http',
        dominio: 'dev.arandano.app',
        puerto: ':3000',
      })
    } finally {
      delete process.env.PUERTO_PUBLICO
      cabeceras.proto = 'https'
    }
  })
})
