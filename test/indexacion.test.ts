import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const tenantDelRequest = vi.fn()
vi.mock('@/lib/tenant/desde-request', () => ({
  tenantDelRequest: () => tenantDelRequest(),
}))

// metadataBase sale de piezasDeOrigen(), que lee x-forwarded-proto. Se mockea el
// header y no la función, para que el test ejercite la lista blanca de verdad.
const cabeceras = vi.hoisted(() => ({ proto: 'https' }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-proto': cabeceras.proto }),
}))

const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  notFound: () => notFound(),
}))

// Todo lo que no es el ápex. El sitemap y la canónica son sólo de él.
const FUERA_DEL_APEX = [
  ['un local', { tipo: 'tenant', subdominio: 'flor', tenant: { id: 'x', nombre: 'Flor', estado: 'TRIAL' } }],
  ['un subdominio inexistente', { tipo: 'inexistente', subdominio: 'nadie' }],
  ['un subdominio reservado', { tipo: 'reservado', subdominio: 'www' }],
  ['un dominio ajeno', { tipo: 'ajeno' }],
] as const

/**
 * Un local no quiere su punto de venta en Google, y hasta este ciclo nada lo
 * impedía. La regla es simple y este archivo la sostiene: las páginas públicas
 * del ápex (la portada y /registro) se indexan, todo lo que sea de un tenant no.
 */
describe('indexación', () => {
  beforeEach(() => {
    vi.resetModules()
    tenantDelRequest.mockReset()
  })

  it('el ápex se indexa y tiene metadata de marketing', async () => {
    // Antes este caso no la seteaba y pasaba igual: metadataBase se armaba con
    // `https://${process.env.DOMINIO_BASE}`, y con la variable ausente eso da la
    // URL válida `https://undefined`. Ahora piezasDeOrigen() tira, que es lo que
    // corresponde — es la misma variable sin la cual no se resuelve ni un tenant.
    process.env.DOMINIO_BASE = 'arandano.app'
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const { generateMetadata } = await import('@/app/page')
    const meta = await generateMetadata()
    expect(meta.title).toBeTruthy()
    expect(meta.description).toBeTruthy()
    expect(meta.robots).toBeUndefined()
    expect(meta.openGraph).toBeTruthy()
  })

  // Sin metadataBase, Next arma la URL absoluta de og:image contra el
  // fallback http://localhost:3000 — inalcanzable para WhatsApp, Instagram o
  // cualquier crawler leyendo arandano.app desde afuera del contenedor. Esta
  // rama es dinámica (force-dynamic) y no corre en `next build`, así que el
  // build nunca ejercita este valor — este test es lo único que lo verifica.
  it('el ápex trae metadataBase con el dominio del ápex', async () => {
    process.env.DOMINIO_BASE = 'arandano.app'
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const { generateMetadata } = await import('@/app/page')
    const meta = await generateMetadata()
    expect(meta.metadataBase).toEqual(new URL('https://arandano.app'))
  })

  // El defecto que cerró la review: con el protocolo y el puerto cableados, en
  // dev el og:image resolvía a una dirección inalcanzable y la vista previa de
  // un WhatsApp salía rota. Es el mismo cableado que tenía el link de "Ya tengo
  // cuenta", una función más abajo en el mismo archivo.
  it('y en dev lo trae con el protocolo y el puerto reales', async () => {
    process.env.DOMINIO_BASE = 'dev.arandano.app'
    process.env.PUERTO_PUBLICO = '3000'
    cabeceras.proto = 'http'
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    try {
      const { generateMetadata } = await import('@/app/page')
      const meta = await generateMetadata()
      expect(meta.metadataBase).toEqual(new URL('http://dev.arandano.app:3000'))
    } finally {
      delete process.env.PUERTO_PUBLICO
      cabeceras.proto = 'https'
    }
  })

  it('una página de tenant no se indexa', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      tenant: { id: 'x', nombre: 'Flor', estado: 'TRIAL' },
      subdominio: 'flor',
    })
    const { generateMetadata } = await import('@/app/page')
    const meta = await generateMetadata()
    expect(meta.robots).toMatchObject({ index: false })
  })

  it('el shell de la aplicación no se indexa', async () => {
    const { metadata } = await import('@/app/(app)/layout')
    expect(metadata.robots).toMatchObject({ index: false })
  })

  it('el login no se indexa', async () => {
    const { metadata } = await import('@/app/login/page')
    expect(metadata.robots).toMatchObject({ index: false })
  })
})

describe('URL canónica', () => {
  beforeEach(() => {
    vi.resetModules()
    tenantDelRequest.mockReset()
    process.env.DOMINIO_BASE = 'arandano.app'
  })

  it('la portada declara la suya', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const { generateMetadata } = await import('@/app/page')
    expect((await generateMetadata()).alternates?.canonical).toBe('/')
  })

  // `?plan=<id>` (las tarjetas de la landing) son la misma página: sin la
  // canónica, cada plan es una URL duplicada para un buscador.
  it('/registro declara la suya, contra el dominio del ápex, y se indexa', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const { generateMetadata } = await import('@/app/registro/page')
    const meta = await generateMetadata()
    expect(meta.alternates?.canonical).toBe('/registro')
    expect(meta.metadataBase).toEqual(new URL('https://arandano.app'))
    expect(meta.robots).toBeUndefined()
    expect(meta.title).toBe('Crear tu negocio — Arándano')
    expect(meta.description).toContain('gratis, sin tarjeta')
  })

  it.each(FUERA_DEL_APEX)('%s no declara ninguna', async (_, resolucion) => {
    tenantDelRequest.mockResolvedValue(resolucion)
    const portada = await import('@/app/page')
    const registro = await import('@/app/registro/page')
    expect((await portada.generateMetadata()).alternates).toBeUndefined()
    expect((await registro.generateMetadata()).alternates).toBeUndefined()
  })

  // En el layout raíz la heredarían los locales, y cada uno declararía que su
  // versión canónica es la portada de Arándano.
  it('el layout raíz no declara ninguna: la heredarían los subdominios', () => {
    const fuente = readFileSync(path.join(process.cwd(), 'app/layout.tsx'), 'utf8')
    expect(fuente).not.toMatch(/canonical|alternates/)
  })
})

describe('/sitemap.xml', () => {
  beforeEach(() => {
    vi.resetModules()
    tenantDelRequest.mockReset()
    process.env.DOMINIO_BASE = 'arandano.app'
  })

  // Lista exacta y no "contiene": una página privada o de prueba que se cuele
  // tiene que romper acá.
  it('en el ápex lista la portada y /registro, y nada más', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const { default: sitemap } = await import('@/app/sitemap')
    expect((await sitemap()).map((entrada) => entrada.url)).toEqual([
      'https://arandano.app',
      'https://arandano.app/registro',
    ])
  })

  it.each(FUERA_DEL_APEX)('404 en %s', async (_, resolucion) => {
    tenantDelRequest.mockResolvedValue(resolucion)
    const { default: sitemap } = await import('@/app/sitemap')
    await expect(sitemap()).rejects.toThrow('NEXT_NOT_FOUND')
  })
})

describe('/robots.txt', () => {
  beforeEach(() => {
    vi.resetModules()
    tenantDelRequest.mockReset()
    process.env.DOMINIO_BASE = 'arandano.app'
  })

  it('en el ápex declara el sitemap', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const { default: robots } = await import('@/app/robots')
    expect(await robots()).toEqual({
      rules: { userAgent: '*', allow: '/' },
      sitemap: 'https://arandano.app/sitemap.xml',
    })
  })

  // Sin Disallow a propósito: un buscador que no puede entrar no lee el
  // `noindex` de la página, y puede listar la URL igual.
  it.each(FUERA_DEL_APEX)('en %s no declara sitemap ni bloquea nada', async (_, resolucion) => {
    tenantDelRequest.mockResolvedValue(resolucion)
    const { default: robots } = await import('@/app/robots')
    expect(await robots()).toEqual({ rules: { userAgent: '*', allow: '/' } })
  })
})

// El mismo caso de dev que la portada tiene más arriba: con el protocolo o el
// puerto cableados, en producción no se nota y en dev las URLs no existen.
describe('en dev, con el protocolo y el puerto reales', () => {
  beforeEach(() => {
    vi.resetModules()
    tenantDelRequest.mockReset()
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    process.env.DOMINIO_BASE = 'dev.arandano.app'
    process.env.PUERTO_PUBLICO = '3000'
    cabeceras.proto = 'http'
  })
  afterEach(() => {
    delete process.env.PUERTO_PUBLICO
    cabeceras.proto = 'https'
  })

  it('el sitemap', async () => {
    const { default: sitemap } = await import('@/app/sitemap')
    expect((await sitemap()).map((entrada) => entrada.url)).toEqual([
      'http://dev.arandano.app:3000',
      'http://dev.arandano.app:3000/registro',
    ])
  })

  it('la línea Sitemap de robots.txt', async () => {
    const { default: robots } = await import('@/app/robots')
    expect((await robots()).sitemap).toBe('http://dev.arandano.app:3000/sitemap.xml')
  })

  // La canónica es relativa: la URL que sale la completa metadataBase.
  it('la canónica de /registro', async () => {
    const { generateMetadata } = await import('@/app/registro/page')
    const meta = await generateMetadata()
    expect(meta.alternates?.canonical).toBe('/registro')
    expect(meta.metadataBase).toEqual(new URL('http://dev.arandano.app:3000'))
  })
})

// Sin esto Next los resuelve en el build, donde no hay Host ni DOMINIO_BASE.
it.each(['app/sitemap.ts', 'app/robots.ts'])('%s declara force-dynamic', (archivo) => {
  const fuente = readFileSync(path.join(process.cwd(), archivo), 'utf8')
  expect(fuente).toContain("export const dynamic = 'force-dynamic'")
})

// `npm test` no corre scripts/smoke.sh: esto evita que los casos se pierdan.
it('el smoke test del deploy cubre sitemap, robots y canónica en los dos hosts', () => {
  const smoke = readFileSync(path.join(process.cwd(), 'scripts/smoke.sh'), 'utf8')
  for (const caso of ['caso_indexacion_en_apex', 'caso_indexacion_no_existe_en_tenant']) {
    expect(smoke).toMatch(new RegExp(`^${caso}\\(\\) \\{`, 'm'))
    expect(smoke).toMatch(new RegExp(`^  ${caso} \\\\$`, 'm'))
  }
})
