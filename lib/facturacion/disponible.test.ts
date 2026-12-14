import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'

/**
 * `facturacionDisponible` puede tirar: `entornoArca` lanza con
 * `ARCA_ENVIRONMENT=production` fuera del stack de producción, y
 * `createArcaClient` con un PEM que no parsea. Una página que la usa para
 * decidir si ofrece "Facturar" no puede caerse por eso: /vender en 500 es no
 * poder cobrar. `facturacionDisponibleParaLaPantalla` la envuelve.
 */

const estado = vi.hoisted(() => ({
  puerto: (): unknown => ({}),
  config: async (): Promise<unknown> => ({ estado: 'VERIFICADA', condicion: 'MONOTRIBUTO' }),
}))
const logError = vi.hoisted(() => vi.fn())

vi.mock('./arca', () => ({ puertoArca: () => estado.puerto() }))
vi.mock('./configuracion', () => ({ configuracionFiscal: () => estado.config() }))
vi.mock('@/lib/planes/del-request', () => ({
  funcionesDelRequest: async () => ({ tiene: () => true }),
}))
vi.mock('@/lib/observabilidad/log', () => ({ log: { error: logError, warn: vi.fn(), info: vi.fn() } }))

const { facturacionDisponibleParaLaPantalla } = await import('./disponible')

const sesion = { tenant: { id: 't-1', nombre: 'Flor' } } as unknown as Parameters<
  typeof facturacionDisponibleParaLaPantalla
>[0]

beforeEach(() => {
  logError.mockClear()
  estado.puerto = () => ({})
  estado.config = async () => ({ estado: 'VERIFICADA', condicion: 'MONOTRIBUTO' })
})

describe('facturacionDisponibleParaLaPantalla', () => {
  it('con todo en regla contesta lo mismo que la pregunta de fondo', async () => {
    expect(await facturacionDisponibleParaLaPantalla(sesion)).toEqual({
      disponible: true,
      condicionEmisor: 'MONOTRIBUTO',
    })
    expect(logError).not.toHaveBeenCalled()
  })

  it('si la pregunta tira, la pantalla sigue con "no disponible" y queda en el log, sólo con ids', async () => {
    estado.puerto = () => {
      throw new Error('ARCA_ENVIRONMENT=production sólo se acepta en el stack de producción')
    }
    expect(await facturacionDisponibleParaLaPantalla(sesion)).toEqual({ disponible: false })
    expect(logError).toHaveBeenCalledTimes(1)
    const [, campos] = logError.mock.calls[0]
    expect(campos).toEqual({ tenant_id: 't-1' })
  })

  it('una configuración que no se puede leer tampoco tira la pantalla', async () => {
    estado.config = async () => {
      throw new Error('la base no contesta')
    }
    expect(await facturacionDisponibleParaLaPantalla(sesion)).toEqual({ disponible: false })
  })
})

describe('las páginas preguntan con la versión que no tira', () => {
  it('/vender', () => {
    const fuente = readFileSync('app/(app)/vender/page.tsx', 'utf8')
    expect(fuente).toContain('facturacionDisponibleParaLaPantalla(sesion)')
    expect(fuente).not.toMatch(/\bfacturacionDisponible\(sesion\)/)
  })
})
