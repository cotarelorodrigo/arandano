import { describe, it, expect, vi, beforeEach } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import Module, { createRequire } from 'node:module'
import type { Metadata } from 'next'
// Interno de Next, a propósito: el error que esto cuida está en el ORDEN en que
// Next resuelve los segmentos, y no se ve en lo que devuelve generateMetadata().
// La versión de Next va exacta en package.json; si un upgrade mueve esta
// función, el import falla y hay que volver a mirarlo.
import type { accumulateMetadata as Acumular } from 'next/dist/lib/metadata/resolve-metadata'
import { size, contentType, alt } from '@/app/opengraph-image'

// El módulo pide `server-only`, que no es un paquete instalado: lo resuelve el
// bundler de Next. Se carga con la misma copia vacía que usa Next.
function cargarDeNext(): { accumulateMetadata: typeof Acumular } {
  const requerir = createRequire(import.meta.url)
  const interno = Module as unknown as { _resolveFilename: (id: string, ...r: unknown[]) => string }
  const original = interno._resolveFilename
  interno._resolveFilename = function (id, ...resto) {
    const pedido = id === 'server-only' ? 'next/dist/compiled/server-only/empty' : id
    return original.call(this, pedido, ...resto)
  }
  try {
    return requerir('next/dist/lib/metadata/resolve-metadata')
  } finally {
    interno._resolveFilename = original
  }
}
const { accumulateMetadata } = cargarDeNext()

const tenantDelRequest = vi.fn()
vi.mock('@/lib/tenant/desde-request', () => ({
  tenantDelRequest: () => tenantDelRequest(),
}))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-proto': 'https' }),
}))

// Lo que Next arma con app/opengraph-image.tsx: una URL relativa.
const IMAGEN_RAIZ = {
  icon: [],
  apple: [],
  openGraph: [{ url: '/opengraph-image?abc', ...size, type: contentType, alt }],
  twitter: undefined,
  manifest: undefined,
}

/** Layout raíz (con su imagen) → segmento `registro` → página, como en Next. */
async function resolverRegistro(pagina: Metadata) {
  type Items = Parameters<typeof accumulateMetadata>[1]
  const items = [
    [{ title: 'Arándano' }, IMAGEN_RAIZ],
    [null, null],
    [pagina, null],
  ] as unknown as Items
  const contexto = { trailingSlash: false, isStaticMetadataRouteFile: false }
  return accumulateMetadata('/registro', items, Promise.resolve('/registro'), contexto)
}

const urls = (imagenes: unknown) =>
  (imagenes as { url: string | URL }[]).map((imagen) => String(imagen.url))

describe('la imagen social de /registro', () => {
  beforeEach(() => {
    process.env.DOMINIO_BASE = 'arandano.app'
    tenantDelRequest.mockReset()
  })

  // Si esto deja de cumplirse, Next cambió y el arreglo de la página sobra.
  it('heredada del segmento raíz, ignora el metadataBase de la página', async () => {
    const meta = await resolverRegistro({ metadataBase: new URL('https://arandano.app') })
    expect(urls(meta.openGraph?.images)[0]).toContain('http://localhost')
  })

  it('en el ápex sale con el dominio público, en og: y en twitter:', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const { generateMetadata } = await import('@/app/registro/page')
    const meta = await resolverRegistro(await generateMetadata())

    expect(urls(meta.openGraph?.images)).toEqual(['https://arandano.app/opengraph-image'])
    expect(urls(meta.twitter?.images)).toEqual(['https://arandano.app/opengraph-image'])
    expect(JSON.stringify(meta)).not.toContain('localhost')
    // Declarar openGraph en la página reemplaza al heredado entero: que no se
    // pierdan los textos ni las medidas de la vista previa.
    expect(meta.openGraph?.title?.absolute).toBe('Crear tu negocio — Arándano')
    expect(meta.openGraph?.description).toContain('gratis, sin tarjeta')
    expect(meta.openGraph?.images).toMatchObject([{ ...size, type: contentType, alt }])
    expect(meta.twitter).toMatchObject({ card: 'summary_large_image' })
  })

  it('la ruta escrita a mano en la página es la de un archivo que existe', () => {
    expect(existsSync('app/opengraph-image.tsx')).toBe(true)
  })

  it('en el host de un local la página no declara imagen', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'tenant', subdominio: 'flor' })
    const { generateMetadata } = await import('@/app/registro/page')
    expect((await generateMetadata()).openGraph).toBeUndefined()
  })
})

// `npm test` no corre scripts/smoke.sh, que es quien lo mira contra el build de
// producción: esto evita que el caso se pierda.
it('el smoke test del deploy mira la imagen social de las páginas públicas', () => {
  const smoke = readFileSync('scripts/smoke.sh', 'utf8')
  expect(smoke).toMatch(/^caso_imagen_social_en_apex\(\) \{/m)
  expect(smoke).toMatch(/^ {2}caso_imagen_social_en_apex \\$/m)
})
