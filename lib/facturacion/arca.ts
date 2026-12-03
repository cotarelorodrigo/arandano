import {
  createArcaClient,
  createPostgresStore,
  ArcaAuthenticationError,
  ArcaInvalidSoapResponseError,
  ArcaLockTimeoutError,
  ArcaTransportError,
} from 'facturas'
import { pool } from '@/lib/db'
import { entornoArca } from './entorno'
import { ErrorDeArca, type FallaDeArca, type PuertoArca } from './puerto'
import { log } from '@/lib/observabilidad/log'

/**
 * El ÚNICO archivo del repo que importa `facturas`
 * (test/limite-de-facturas.test.ts lo exige).
 *
 * La librería está antes de la 1.0 y su API cambia entre versiones menores:
 * por eso la versión va exacta en package.json, y cada método que se use acá
 * se verifica contra `node_modules/facturas/dist/index.d.ts`, no contra la
 * memoria (ver AGENTS.md).
 */

/** Lo que se espera a ARCA antes de rendirse. ARCA es lento seguido, y sin tope
 *  una llamada colgada retiene el pedido del usuario indefinidamente. */
const TOPE_MS = 20_000

type ClienteArca = ReturnType<typeof createArcaClient>

// Un cliente por proceso, por lo mismo que el pool de lib/db.ts: el hot reload
// de Next reevalúa los módulos, y cada cliente nuevo pediría su propio ticket
// de acceso — y ARCA no le da dos tickets vigentes al mismo certificado para
// el mismo servicio (instructivo de delegación, preguntas frecuentes).
const global = globalThis as unknown as { arandanoArca?: ClienteArca }

function cliente(): ClienteArca | null {
  const entorno = entornoArca(process.env)
  if (!entorno.habilitada) return null
  if (global.arandanoArca) return global.arandanoArca

  const nuevo = createArcaClient({
    taxId: entorno.cuitDeArandano,
    environment: entorno.ambiente,
    certificatePem: entorno.certificadoPem,
    privateKeyPem: entorno.clavePrivadaPem,
    // El store guarda el ticket de acceso (compartido entre procesos, por lo
    // de arriba) y, cuando se emita, las reservas de número. Va por el pool de
    // la app y no por Prisma: `arca_store` no tiene tenant_id ni RLS, así que
    // no hay tenant que setear, y la librería trae su propio SQL.
    store: createPostgresStore({
      query: (texto, parametros) => pool.query(texto, parametros),
      table: 'arca_store',
    }),
    // En `debug` la librería vuelca los pedidos SOAP, con datos de clientes.
    logger: { level: 'warn' },
  })
  global.arandanoArca = nuevo
  return nuevo
}

/**
 * Traduce un error de `facturas` a las tres fallas del puerto. Exportada sólo
 * para test/facturacion-fallas.test.ts, que la recorre caso por caso.
 *
 * De esta función depende a quién se le echa la culpa, así que `NO_AUTORIZADO`
 * quiere decir UNA sola cosa: ARCA rechazó la relación con ese CUIT.
 *
 * - `invalid_token` y `missing_relationship` son eso. Medido contra
 *   homologación el 2026-11-30 con una sonda de sólo lectura: pedir
 *   `lastAuthorized` representando a un CUIT que no autorizó a nuestro
 *   certificado devuelve `ArcaAuthenticationError` con `reason:
 *   'invalid_token'` y `providerCode: '600'`.
 * - `unauthorized_computer` y `authentication_rejected` hablan del certificado
 *   de ARÁNDANO (el computador fiscal sin asociar al servicio: el día que se
 *   encienda producción, o después de renovar el certificado). No dicen nada
 *   del local, así que van a `OTRA`, que no toca su fila. Tratarlos como
 *   delegación faltante bajaría a "sin verificar" a cada local que toque
 *   Verificar ese día. (Esto sale de leer la librería; sólo el 600 está medido.)
 * - Quedarse sin tiempo esperando el lock del store es `NO_RESPONDE`: esa
 *   llamada no llegó a preguntarle nada a ARCA. El tope de TOPE_MS llega como
 *   `ArcaTransportError`: la librería envuelve el abort.
 *
 * Lo que NO se puede detectar así: un punto de venta que no existe. En
 * homologación `lastAuthorized` de un punto de venta inexistente contesta 0,
 * igual que uno recién dado de alta. Ese error recién aparece al emitir.
 */
export function fallaDe(e: unknown): FallaDeArca {
  if (e instanceof ArcaAuthenticationError) {
    return e.reason === 'invalid_token' || e.reason === 'missing_relationship'
      ? 'NO_AUTORIZADO'
      : 'OTRA'
  }
  if (
    e instanceof ArcaTransportError ||
    e instanceof ArcaInvalidSoapResponseError ||
    e instanceof ArcaLockTimeoutError
  ) {
    return 'NO_RESPONDE'
  }
  return 'OTRA'
}

/**
 * El puerto real, o `null` si la facturación está apagada (faltan las ARCA_*).
 * Quien lo llama tiene que tratar el `null`: es el estado normal de producción
 * hasta que Arándano tenga su certificado de producción.
 */
export function puertoArca(): PuertoArca | null {
  const arca = cliente()
  if (!arca) return null
  return {
    async ultimoAutorizado({ cuitRepresentado, puntoDeVenta, tipoDeComprobante }) {
      try {
        return await arca.lastAuthorized(
          { salesPoint: puntoDeVenta, voucherType: tipoDeComprobante },
          { representedTaxId: cuitRepresentado, abortSignal: AbortSignal.timeout(TOPE_MS) },
        )
      } catch (e) {
        const falla = fallaDe(e)
        // Todo rechazo de autenticación queda en el log con su motivo: es la
        // única forma de que Arándano vea si el problema es la delegación de
        // un local (600/601) o su propio certificado. Los errores de la
        // librería son "seguros" por diseño: no llevan credenciales.
        if (e instanceof ArcaAuthenticationError) {
          log.warn('[facturacion] ARCA rechazó la autenticación', {
            falla: String(falla),
            reason: e.reason,
            provider_code: e.providerCode == null ? undefined : String(e.providerCode),
            operation: e.operation == null ? undefined : String(e.operation),
          })
        }
        // El mensaje no se le muestra al dueño: sólo viaja para el log.
        throw new ErrorDeArca(falla, e instanceof Error ? e.message : String(e))
      }
    },
  }
}
