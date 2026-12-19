import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

/**
 * La página del link del mail: dónde existe, qué muestra en cada estado del
 * token y que abrirla NO confirma. El POST lo prueba acciones.test.ts contra
 * la base.
 */

const tenantDelRequest = vi.fn()
vi.mock('@/lib/tenant/desde-request', () => ({
  tenantDelRequest: () => tenantDelRequest(),
}))

const estadoDelToken = vi.fn()
const confirmar = vi.fn()
vi.mock('@/lib/registro/confirmar', () => ({
  estadoDelToken: (token: string) => estadoDelToken(token),
  confirmar: (...args: unknown[]) => confirmar(...args),
}))

const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})
const redirect = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT ${url}`)
})
vi.mock('next/navigation', () => ({
  notFound: () => notFound(),
  redirect: (url: string) => redirect(url),
}))

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-proto': 'https' }),
}))

// 'use server': bajo vitest no hay servidor de Next.
vi.mock('./acciones', () => ({ confirmarRegistro: vi.fn() }))
vi.mock('../acciones', () => ({ comprobarSubdominio: vi.fn(), registrarse: vi.fn(), reenviarConfirmacion: vi.fn() }))

const TOKEN = 'el-token-del-mail_xyz'

async function render(token?: string | string[]) {
  const { default: Confirmar } = await import('./page')
  return renderToStaticMarkup(
    await Confirmar({ searchParams: Promise.resolve(token === undefined ? {} : { token }) }),
  )
}

const texto = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

describe('/registro/confirmar', () => {
  beforeEach(() => {
    vi.resetModules()
    tenantDelRequest.mockReset()
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    estadoDelToken.mockReset()
    confirmar.mockReset()
    notFound.mockClear()
    redirect.mockClear()
    process.env.DOMINIO_BASE = 'arandano.app'
    delete process.env.PUERTO_PUBLICO
  })

  it('404 en el host de un local, sin mirar el token', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      subdominio: 'flor',
      tenant: { id: 'x', nombre: 'Flor', estado: 'TRIAL', accesoHasta: null, planId: null, acceso: 'normal' },
    })
    await expect(render(TOKEN)).rejects.toThrow('NEXT_NOT_FOUND')
    expect(estadoDelToken).not.toHaveBeenCalled()
  })

  it.each([[{ tipo: 'ajeno' }], [{ tipo: 'inexistente', subdominio: 'nadie' }], [{ tipo: 'reservado', subdominio: 'admin' }]])(
    '404 fuera del ápex: %o',
    async (resolucion) => {
      tenantDelRequest.mockResolvedValue(resolucion)
      await expect(render(TOKEN)).rejects.toThrow('NEXT_NOT_FOUND')
    },
  )

  it('pendiente: muestra qué se va a crear y el botón, SIN confirmar', async () => {
    estadoDelToken.mockResolvedValue({ estado: 'pendiente', nombreNegocio: 'Celulares Flor', subdominio: 'celularesflor' })

    const html = await render(TOKEN)
    const t = texto(html)

    expect(estadoDelToken).toHaveBeenCalledWith(TOKEN)
    // Abrir el link no crea nada: los escáneres de links del correo lo abren
    // antes que la persona.
    expect(confirmar).not.toHaveBeenCalled()
    expect(t).toContain('Todo listo para empezar')
    expect(t).toContain('Vas a crear Celulares Flor en celularesflor.arandano.app')
    expect(t).toContain('Confirmar y crear mi negocio')
    // El token viaja en el POST, en un campo oculto.
    expect(html).toMatch(new RegExp(`<input type="hidden" name="token" value="${TOKEN}"`))
    // Y no se filtra por el Referer, ni la página se indexa.
    const { metadata } = await import('./page')
    expect(metadata.referrer).toBe('no-referrer')
    expect(metadata.robots).toMatchObject({ index: false })
  })

  it('el nombre del negocio se escapa: viene del formulario de cualquiera', async () => {
    estadoDelToken.mockResolvedValue({ estado: 'pendiente', nombreNegocio: '<b>Flor</b>', subdominio: 'flor' })
    const html = await render(TOKEN)
    expect(html).not.toContain('<b>Flor</b>')
    expect(html).toContain('&lt;b&gt;Flor&lt;/b&gt;')
  })

  it.each(['vencido', 'inexistente'] as const)('%s: "el link venció" con el camino a /registro', async (estado) => {
    estadoDelToken.mockResolvedValue({ estado })
    const html = await render(TOKEN)
    const t = texto(html)
    expect(t).toContain('El link venció')
    expect(t).toContain('Volvé a registrarte')
    expect(html).toMatch(/<a[^>]*href="\/registro"/)
    expect(html).not.toContain('name="token"')
    expect(confirmar).not.toHaveBeenCalled()
  })

  it.each([[undefined], [['a', 'b']]])('sin un token de texto (%o) es inexistente, sin ir a la base', async (token) => {
    estadoDelToken.mockResolvedValue({ estado: 'inexistente' })
    const t = texto(await render(token))
    expect(estadoDelToken).toHaveBeenCalledWith('')
    expect(t).toContain('El link venció')
  })

  it('confirmado (segundo click): al login del local, sin mail', async () => {
    estadoDelToken.mockResolvedValue({ estado: 'confirmado', subdominio: 'celularesflor' })
    await expect(render(TOKEN)).rejects.toThrow('NEXT_REDIRECT')
    expect(redirect).toHaveBeenCalledWith('https://celularesflor.arandano.app/login')
    expect(confirmar).not.toHaveBeenCalled()
  })
})

describe('el marcado de la confirmación usa clases que existen', () => {
  // El mismo chequeo que app/registro/page.test.tsx, que lee sólo
  // app/registro/*.tsx y no esta carpeta.
  const css = readFileSync('app/registro/registro.module.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const declaradas = new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]))
  const fuentes = readdirSync('app/registro/confirmar')
    .filter((archivo) => archivo.endsWith('.tsx') && !archivo.endsWith('.test.tsx'))
    .map((archivo) => readFileSync(path.join('app/registro/confirmar', archivo), 'utf8'))
    .join('\n')

  it('cada clase que pide el marcado existe en registro.module.css', () => {
    const pedidas = new Set<string>()
    for (const [, argumento] of fuentes.matchAll(/\bc\(([^)]*)\)/g)) {
      const sinInterpolar = argumento.replace(/\$\{[^}]*\}/g, ' ')
      for (const [, a, b, d] of sinInterpolar.matchAll(/'([^']*)'|`([^`]*)`|"([^"]*)"/g)) {
        for (const parte of (a ?? b ?? d).split(/\s+/)) if (parte) pedidas.add(parte)
      }
    }
    const faltan = [...pedidas].filter((clase) => !declaradas.has(clase))
    expect(faltan).toEqual([])
    expect(pedidas.size).toBeGreaterThan(10)
  })
})

describe('"Alguien tomó x mientras tanto"', () => {
  it('un solo campo, arrancando en la tomada, con el token y el error del reintento', async () => {
    const { OtraDireccion } = await import('./confirmacion')
    const html = renderToStaticMarkup(
      <OtraDireccion
        token={TOKEN}
        nombreNegocio="Celulares Flor"
        dominio="arandano.app"
        estado={{ fase: 'tomado', subdominio: 'celularesflor', error: 'Tiene que tener entre 3 y 63 caracteres' }}
        accion={() => {}}
        enviando={false}
      />,
    )
    const t = texto(html)
    expect(t).toContain('Alguien tomó celularesflor mientras tanto')
    expect(t).toContain('Elegí otra dirección para Celulares Flor')
    expect(t).toContain('Tiene que tener entre 3 y 63 caracteres')
    expect(t).toContain('.arandano.app')
    expect(html.match(/<input[^>]*type="text"/g)).toHaveLength(1)
    expect(html).toMatch(/<input[^>]*name="subdominio"[^>]*value="celularesflor"/)
    expect(html).toMatch(new RegExp(`<input type="hidden" name="token" value="${TOKEN}"`))
    expect(html).toContain('aria-invalid="true"')
  })
})

describe('"Alguien tomó x mientras tanto" sin JS', () => {
  // Sin action, el form de otra dirección sería un GET con el token del mail
  // en la URL. `accion` imita la referencia de Next a la server action (con
  // `$$FORM_ACTION`), que es lo que hace que el HTML salga como POST.
  it('es un POST a la server action, nunca un GET con el token', async () => {
    const { OtraDireccion } = await import('./confirmacion')
    const accion = Object.assign(() => {}, {
      $$FORM_ACTION: () => ({ name: '$ACTION_ID_confirmar', method: 'POST', encType: 'multipart/form-data', data: null }),
    })
    const html = renderToStaticMarkup(
      <OtraDireccion
        token={TOKEN}
        nombreNegocio="Celulares Flor"
        dominio="arandano.app"
        estado={{ fase: 'tomado', subdominio: 'celularesflor', error: null }}
        accion={accion}
        enviando={false}
      />,
    )
    const form = html.match(/<form[^>]*>/)?.[0] ?? ''
    expect(form).toMatch(/method="POST"/i)
    expect(html).toContain('$ACTION_ID_confirmar')
  })
})
