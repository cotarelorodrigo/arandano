import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Seguimiento } from './seguimiento'

afterEach(() => vi.unstubAllEnvs())

describe('Seguimiento', () => {
  it('sin la clave no manda nada al navegador: dev y stage quedan afuera', () => {
    vi.stubEnv('POSTHOG_PROJECT_KEY', '')
    expect(Seguimiento({})).toBeNull()
  })

  it('con la clave pasa el contexto y la versión desplegada', () => {
    vi.stubEnv('POSTHOG_PROJECT_KEY', 'phc_x')
    vi.stubEnv('GIT_SHA', 'abc1234')
    expect(Seguimiento({ contexto: { tenant_id: 't1', rol: 'DUENO' } })?.props).toMatchObject({
      clave: 'phc_x',
      host: 'https://us.i.posthog.com',
      contexto: { tenant_id: 't1', rol: 'DUENO', version: 'abc1234' },
    })
  })

  it.each([
    'app/(app)/layout.tsx',
    'app/login/page.tsx',
    'app/suscripcion/layout.tsx',
    'app/page.tsx',
    'app/registro/page.tsx',
    'app/registro/confirmar/page.tsx',
  ])(
    'está montado en %s',
    (archivo) => {
      expect(readFileSync(archivo, 'utf8')).toMatch(/<Seguimiento[ /]/)
    },
  )
})
