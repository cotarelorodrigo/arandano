import { describe, it, expect, beforeAll } from 'vitest'
import {
  ArcaAuthenticationError,
  ArcaInvalidSoapResponseError,
  ArcaLockTimeoutError,
  ArcaServiceError,
  ArcaSoapFaultError,
  ArcaTransportError,
} from 'facturas'
import { urlApp } from './postgres-efimero'

/**
 * Cómo se lee cada error de la librería `facturas`. Vive en test/ y no al lado
 * de arca.ts porque construye los errores de la librería, y bajo lib/ el único
 * que puede importarla es arca.ts (test/limite-de-facturas.test.ts).
 *
 * De esta tabla depende a quién se le echa la culpa. `NO_AUTORIZADO` le saca la
 * verificación a un local y le dice que no delegó, así que tiene que querer
 * decir exactamente eso: que ARCA rechazó la RELACIÓN con ese CUIT. Un rechazo
 * que habla del certificado de Arándano (el computador fiscal sin asociar al
 * servicio, el día que se encienda producción o se renueve el certificado) no
 * puede caer ahí: bajaría a "sin verificar" a todos los locales que toquen
 * Verificar ese día, por un problema que es nuestro.
 */
let fallaDe: typeof import('@/lib/facturacion/arca').fallaDe

beforeAll(async () => {
  // arca.ts arrastra lib/db.ts, que arma su Pool al importarse.
  process.env.DATABASE_URL = urlApp()
  ;({ fallaDe } = await import('@/lib/facturacion/arca'))
})

const auth = (reason: ConstructorParameters<typeof ArcaAuthenticationError>[1]['reason']) =>
  new ArcaAuthenticationError('rechazo', {
    reason,
    service: 'wsfe',
    operation: 'FECompUltimoAutorizado',
  })

describe('fallaDe', () => {
  // Medido contra homologación el 2026-11-30: representar a un CUIT que no nos
  // autorizó devuelve reason 'invalid_token', providerCode '600'.
  it.each(['invalid_token', 'missing_relationship'] as const)(
    'un rechazo de autenticación "%s" es del local: NO_AUTORIZADO',
    (reason) => {
      expect(fallaDe(auth(reason))).toBe('NO_AUTORIZADO')
    },
  )

  it.each(['unauthorized_computer', 'authentication_rejected'] as const)(
    'un rechazo "%s" habla del certificado de Arándano, no del local: OTRA',
    (reason) => {
      expect(fallaDe(auth(reason))).toBe('OTRA')
    },
  )

  it('una falla de transporte es NO_RESPONDE', () => {
    expect(fallaDe(new ArcaTransportError('sin red'))).toBe('NO_RESPONDE')
  })

  it('una respuesta que no es SOAP (la página de error de un proxy) es NO_RESPONDE', () => {
    expect(
      fallaDe(new ArcaInvalidSoapResponseError('html', { service: 'wsfe', operation: 'x' })),
    ).toBe('NO_RESPONDE')
  })

  // Dos verificaciones a la vez esperan el mismo lock del ticket de acceso; la
  // que se queda sin tiempo no llegó a preguntarle nada a ARCA.
  it('quedarse esperando el lock del store es NO_RESPONDE', () => {
    expect(fallaDe(new ArcaLockTimeoutError('lock', { reason: 'held' }))).toBe('NO_RESPONDE')
  })

  it('un SOAP fault (el ticket de acceso ya tomado) no se sabe clasificar: OTRA', () => {
    expect(
      fallaDe(new ArcaSoapFaultError('El CEE ya posee un TA valido', { faultCode: 'ns1:coe.alreadyAuthenticated' })),
    ).toBe('OTRA')
  })

  it('un error de servicio de WSFE es OTRA', () => {
    expect(fallaDe(new ArcaServiceError('rechazo'))).toBe('OTRA')
  })

  it('cualquier otra cosa es OTRA', () => {
    expect(fallaDe(new Error('algo'))).toBe('OTRA')
    expect(fallaDe('texto')).toBe('OTRA')
  })
})
