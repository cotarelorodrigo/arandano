import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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

describe('source maps del navegador', () => {
  it('se generan, y la etapa build corre el script que los sube y los borra', () => {
    expect(nextConfig.productionBrowserSourceMaps).toBe(true)
    const build = etapa('build')
    const script = build.indexOf('sh scripts/source-maps-navegador.sh .next/static')
    expect(script, 'sin el script, los .map quedan públicos en .next/static').toBeGreaterThan(-1)
    expect(script).toBeGreaterThan(build.indexOf('RUN npm run build'))
  })

  it('la API key entra como secreto y no como ARG ni ENV, que quedan en la imagen', () => {
    expect(dockerfile).not.toMatch(/^\s*(ARG|ENV)\s+HOG_/m)
    expect(etapa('build')).toContain('--mount=type=secret,id=hog_api_key')
  })

  // `npx` de mentira en el PATH: lo que se prueba es qué hace el script según
  // cómo le va a la subida, no la subida.
  it.each([
    ['sin credenciales', {}, 0],
    ['con la subida bien', { HOG_PERSONAL_API_KEY: 'k', HOG_PROJECT_ID: '1' }, 0],
    ['con PostHog caído', { HOG_PERSONAL_API_KEY: 'k', HOG_PROJECT_ID: '1' }, 1],
  ])('%s, el build sigue y no queda ningún .map', (_caso, env, salidaDeHog) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'maps-'))
    try {
      const estaticos = path.join(dir, 'static', 'chunks')
      mkdirSync(estaticos, { recursive: true })
      mkdirSync(path.join(dir, 'bin'))
      writeFileSync(path.join(estaticos, 'a.js'), '1')
      writeFileSync(path.join(estaticos, 'a.js.map'), '{}')
      writeFileSync(path.join(dir, 'bin', 'npx'), `#!/bin/sh\nexit ${salidaDeHog}\n`, { mode: 0o755 })
      writeFileSync(path.join(dir, 'bin', 'timeout'), '#!/bin/sh\nshift\nexec "$@"\n', { mode: 0o755 })

      const { status } = spawnSync('sh', [path.join(raiz, 'scripts/source-maps-navegador.sh'), path.join(dir, 'static')], {
        env: { ...env, PATH: `${path.join(dir, 'bin')}:/usr/bin:/bin`, GIT_SHA: 'abc', NODE_ENV: 'test' },
      })
      expect(status).toBe(0)
      expect(existsSync(path.join(estaticos, 'a.js'))).toBe(true)
      expect(existsSync(path.join(estaticos, 'a.js.map'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
