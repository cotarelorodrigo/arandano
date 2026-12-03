import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import nextConfig from '@/next.config'

/**
 * Los stacktraces legibles en PostHog (lib/observabilidad/) dependen de tres
 * piezas en tres archivos distintos, y si falta cualquiera no falla nada: los
 * stacks vuelven a decir .next/server/chunks/xxx.js:1:48211 en silencio. Este
 * test es lo único que las ata.
 *
 * Verificado de punta a punta el 2026-12-03 con un build real: con las tres,
 * los frames salen como lib/tenant/desde-request.ts:38; sin
 * --enable-source-maps, los mismos errores daban 39 frames a chunks.
 */
const raiz = path.resolve(import.meta.dirname, '..')
const dockerfile = readFileSync(path.join(raiz, 'Dockerfile'), 'utf8')

function etapa(nombre: string): string {
  const inicio = dockerfile.indexOf(`AS ${nombre}\n`)
  expect(inicio, `no existe la etapa ${nombre} del Dockerfile`).toBeGreaterThan(-1)
  const siguiente = dockerfile.indexOf('\nFROM ', inicio)
  return dockerfile.slice(inicio, siguiente === -1 ? undefined : siguiente)
}

describe('source maps del servidor', () => {
  it('Next los genera', () => {
    expect(nextConfig.experimental?.serverSourceMaps).toBe(true)
  })

  it('la etapa build los copia al standalone, que por defecto los descarta', () => {
    const build = etapa('build')
    const copia = build.indexOf("find . -name '*.map'")
    expect(copia, 'falta la copia de los .map al standalone').toBeGreaterThan(-1)
    expect(build.slice(copia)).toContain('../standalone/.next/server')
    // Después del build, que es el que los genera.
    expect(copia).toBeGreaterThan(build.indexOf('RUN npm run build'))
  })

  it('la imagen de runtime corre Node con --enable-source-maps', () => {
    expect(etapa('runtime')).toMatch(/NODE_OPTIONS=--enable-source-maps/)
  })
})
