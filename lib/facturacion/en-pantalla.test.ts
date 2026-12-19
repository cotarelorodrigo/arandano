import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// `puertoArcaSiSePuede` envuelta en un spy que llama a la de verdad: así se ve
// si se la llamó, y cuando se la llama corre el `puertoArca` real, que lanza
// por el entorno que arma cada caso.
vi.mock('@/lib/facturacion/arca', async (original) => {
  const real = await original<typeof import('@/lib/facturacion/arca')>()
  return { ...real, puertoArcaSiSePuede: vi.fn(real.puertoArcaSiSePuede) }
})
vi.mock('@/lib/observabilidad/log', () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

import { puertoArca, puertoArcaSiSePuede } from '@/lib/facturacion/arca'
import { facturacionEnPantalla } from '@/lib/facturacion/en-pantalla'
import { log } from '@/lib/observabilidad/log'

/**
 * Encender la facturación es un cambio del `.env` que no pasa por deploy.sh:
 * un entorno mal armado no puede tirar abajo /vender ni el detalle de una
 * venta de todos los locales. Las pantallas que sólo LEEN si se puede
 * facturar resuelven el puerto con `puertoArcaSiSePuede`, que no lanza.
 */

const CLAVE = '-----BEGIN RSA PRIVATE KEY-----\nCLAVE-SECRETA\n-----END RSA PRIVATE KEY-----'
const CERT = '-----BEGIN CERTIFICATE-----\nCERTIFICADO-SECRETO\n-----END CERTIFICATE-----'
const VARIABLES = ['ARCA_TAX_ID', 'ARCA_ENVIRONMENT', 'ARCA_CERTIFICATE_PEM', 'ARCA_PRIVATE_KEY_PEM', 'ARANDANO_STACK']
const antes: Record<string, string | undefined> = {}
const CON_PLAN = { tiene: () => true }
const SIN_PLAN = { tiene: () => false }
const TENANT = '00000000-0000-0000-0000-000000000000'

function entorno(e: Record<string, string>) {
  Object.assign(process.env, {
    ARCA_TAX_ID: '20123456786',
    ARCA_CERTIFICATE_PEM: CERT,
    ARCA_PRIVATE_KEY_PEM: CLAVE,
    ...e,
  })
}

beforeEach(() => {
  for (const v of VARIABLES) antes[v] = process.env[v]
  vi.mocked(log.error).mockClear()
  vi.mocked(puertoArcaSiSePuede).mockClear()
})

afterEach(() => {
  for (const v of VARIABLES) {
    if (antes[v] === undefined) delete process.env[v]
    else process.env[v] = antes[v]
  }
})

/** Ningún log lleva el contenido de un PEM. */
function sinSecretos() {
  const volcado = JSON.stringify(vi.mocked(log.error).mock.calls)
  expect(volcado).not.toContain('SECRETA')
  expect(volcado).not.toContain('SECRETO')
}

describe('las pantallas que leen si se puede facturar no se caen por el entorno de ARCA', () => {
  it('ARCA_ENVIRONMENT=production fuera de prod: puertoArca lanza, la pantalla sigue con lista: false', async () => {
    entorno({ ARCA_ENVIRONMENT: 'production', ARANDANO_STACK: 'dev' })
    expect(() => puertoArca()).toThrow()

    expect(await facturacionEnPantalla(TENANT, CON_PLAN)).toEqual({ lista: false, condicion: null })
    expect(log.error).toHaveBeenCalledTimes(1)
    sinSecretos()
  })

  it('una clave malformada: puertoArca lanza, la pantalla sigue con lista: false', async () => {
    entorno({ ARCA_ENVIRONMENT: 'test', ARANDANO_STACK: 'dev', ARCA_PRIVATE_KEY_PEM: 'basura' })
    expect(() => puertoArca()).toThrow()

    expect(await facturacionEnPantalla(TENANT, CON_PLAN)).toEqual({ lista: false, condicion: null })
    expect(log.error).toHaveBeenCalledTimes(1)
    sinSecretos()
  })

  it('sin ARCA en el plan ni se resuelve el puerto', async () => {
    entorno({ ARCA_ENVIRONMENT: 'production', ARANDANO_STACK: 'dev' })
    expect(await facturacionEnPantalla(TENANT, SIN_PLAN)).toEqual({ lista: false, condicion: null })
    expect(puertoArcaSiSePuede).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
  })

  it('apagada (faltan variables): null sin log', async () => {
    for (const v of VARIABLES) delete process.env[v]
    expect(puertoArcaSiSePuede()).toBeNull()
    expect(log.error).not.toHaveBeenCalled()
  })
})

// Los dos loaders son Server Components que no se montan fuera de un request
// (ver app/(app)/ventas/[id]/page.test.tsx): se fija sobre el fuente que
// resuelven la facturación por acá y no importan el puerto que lanza.
describe.each(['app/(app)/vender/page.tsx', 'app/(app)/ventas/[id]/page.tsx'])('%s', (ruta) => {
  const fuente = readFileSync(ruta, 'utf8')
  it('pregunta por facturacionEnPantalla y no importa lib/facturacion/arca', () => {
    expect(fuente).toContain('facturacionEnPantalla(sesion.tenant.id')
    expect(fuente).not.toMatch(/from '@\/lib\/facturacion\/arca'/)
  })
})
