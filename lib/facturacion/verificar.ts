import type { CondicionFiscal } from '@/generated/prisma/client'
import { enTransaccionDeTenant } from '@/lib/tenant/transaccion'
import { configuracionFiscal } from './configuracion'
import { entornoArca } from './entorno'
import { ErrorFiscal } from './errores'
import { ErrorDeArca, type PuertoArca } from './puerto'
import { log } from '@/lib/observabilidad/log'

export type ResultadoDeVerificar =
  | { estado: 'VERIFICADA' }
  | { estado: 'SIN_VERIFICAR'; codigo: 'DELEGACION_FALTA' | 'CONFIRMACION_FALTA' | 'ARCA_NO_RESPONDE'; mensaje: string }

// Los tres textos que lee el dueño del local (plan 1, Task 5). El segundo
// existe porque la delegación tiene un paso de Arándano y ARCA contesta lo
// mismo en los dos casos: lo único que los distingue es si el local ya avisó.
// Exportado: el motor de comprobantes lo deja en la configuración cuando ARCA
// deja de autorizar una emisión, con el mismo texto que la verificación.
export const FALTA_DELEGAR =
  'ARCA todavía no nos deja facturar por tu CUIT. Falta que delegues el servicio Facturación Electrónica a Arándano desde el Administrador de Relaciones.'
const FALTA_ARANDANO =
  'Ya recibimos tu aviso. Falta que Arándano acepte la delegación de su lado; te avisamos cuando esté. Si pasaron más de 48 horas, escribinos.'
// ARCA contestó, pero Arándano todavía no confirmó que ese CUIT es del local.
const CONFIRMACION_FALTA_TEXTO =
  'ARCA ya nos deja facturar por tu CUIT. Falta que Arándano confirme que ese CUIT es de tu local; te avisamos cuando esté. Si pasaron más de 48 horas, escribinos.'
const ARCA_NO_RESPONDE =
  'ARCA no está respondiendo. No es un problema de tu configuración: probá de nuevo en unos minutos.'

const ARCA_ERROR_INESPERADO =
  'ARCA devolvió un error que no esperábamos. No es un problema de tu configuración: probá de nuevo en unos minutos y, si sigue, escribinos.'

/**
 * Si Arándano tiene cargada su identidad frente a ARCA. Con `false`, la
 * pantalla de facturación dice que no está disponible y el menú no la muestra:
 * es el estado normal de producción hasta que exista el certificado de
 * producción (spec, decisión 15).
 *
 * Lee el entorno y no construye el cliente: preguntar si hay facturación no
 * tiene por qué abrir nada contra ARCA.
 */
export function facturacionDisponible(): boolean {
  return entornoArca(process.env).habilitada
}

/** Factura B (6) para un responsable inscripto, Factura C (11) para el resto:
 *  el tipo que ese local va a emitir seguro, sea quien sea el comprador. */
function tipoParaVerificar(condicion: CondicionFiscal): number {
  return condicion === 'RESPONSABLE_INSCRIPTO' ? 6 : 11
}

/**
 * Le pregunta a ARCA, representando al local, por el último comprobante de su
 * punto de venta. Que conteste es la prueba de que la delegación funciona.
 * **Nunca emite.**
 *
 * El CUIT sale de la configuración GUARDADA del tenant, no de un parámetro:
 * quien llama no puede hacer verificar (ni, más adelante, facturar) por un CUIT
 * que no es el de su local.
 *
 * Tres desenlaces, y el tercero es el que importa no confundir:
 * - ARCA contesta → `VERIFICADA`.
 * - ARCA dice EXPLÍCITAMENTE que no estamos autorizados →
 *   `SIN_VERIFICAR`, aunque antes estuviera verificada: así se entera Arándano
 *   de que un local revocó la delegación.
 * - ARCA no contesta, o contesta algo que no se sabe clasificar → **no se toca la fila**. Una caída de ARCA no puede
 *   sacarle la facturación a un local que la tenía, ni decirle que no delegó.
 *
 * `arca` llega por parámetro para que los tests pasen un doble del puerto; la
 * action le pasa `puertoArca()`. `null` es "facturación apagada".
 */
export async function verificarDelegacion(e: {
  tenantId: string
  arca: PuertoArca | null
}): Promise<ResultadoDeVerificar> {
  if (!e.arca) {
    throw new ErrorFiscal(
      'FACTURACION_APAGADA',
      'La facturación electrónica todavía no está disponible en Arándano.',
    )
  }
  const config = await configuracionFiscal(e.tenantId)
  if (!config) {
    throw new ErrorFiscal('SIN_CONFIGURAR', 'Primero cargá los datos fiscales del local.')
  }

  // La llamada a ARCA va FUERA de toda transacción: puede tardar 20 segundos, y
  // una transacción abierta retiene una de las 5 conexiones del pool.
  try {
    await e.arca.ultimoAutorizado({
      cuitRepresentado: config.cuit,
      puntoDeVenta: config.puntoDeVenta,
      tipoDeComprobante: tipoParaVerificar(config.condicion),
    })
  } catch (err) {
    if (!(err instanceof ErrorDeArca)) throw err
    if (err.falla === 'NO_RESPONDE') {
      return { estado: 'SIN_VERIFICAR', codigo: 'ARCA_NO_RESPONDE', mensaje: ARCA_NO_RESPONDE }
    }
    // Sólo un "no autorizado" EXPLÍCITO de ARCA habla de la delegación. Lo que
    // no se sabe clasificar no toca la fila ni le dice al local que no delegó:
    // medido contra homologación el 2026-11-30, con el ticket de acceso tomado
    // por otro proceso ARCA contesta un SOAP fault ("El CEE ya posee un TA
    // válido") que no tiene nada que ver con el local. Tratarlo como
    // delegación faltante le sacaría la facturación a un local verificado.
    if (err.falla !== 'NO_AUTORIZADO') {
      log.error('[facturacion] ARCA devolvió un error sin clasificar al verificar', { tenant_id: e.tenantId, falla: err.falla }, err)
      return { estado: 'SIN_VERIFICAR', codigo: 'ARCA_NO_RESPONDE', mensaje: ARCA_ERROR_INESPERADO }
    }
    const mensaje = config.delegacionAvisadaEn ? FALTA_ARANDANO : FALTA_DELEGAR
    await enTransaccionDeTenant(e.tenantId, (tx) =>
      tx.configuracionFiscal.updateMany({
        data: { estado: 'SIN_VERIFICAR', verificadaEn: null, ultimoError: mensaje },
      }),
    )
    return { estado: 'SIN_VERIFICAR', codigo: 'DELEGACION_FALTA', mensaje }
  }

  // Que ARCA conteste no prueba que el CUIT sea del local: con un solo
  // certificado contesta por cualquier CUIT que delegue. Sin la confirmación de
  // Arándano no se verifica; el local queda en la lista de `npm run delegaciones`
  // aunque no haya tocado "Ya delegué". Mismo WHERE que la verificación: si el
  // dueño cambió el CUIT o el punto de venta mientras ARCA contestaba, no se
  // toca la fila nueva.
  if (config.delegacionAceptadaEn === null) {
    await enTransaccionDeTenant(e.tenantId, (tx) =>
      tx.configuracionFiscal.updateMany({
        where: { cuit: config.cuit, puntoDeVenta: config.puntoDeVenta },
        data: {
          estado: 'SIN_VERIFICAR',
          verificadaEn: null,
          ultimoError: CONFIRMACION_FALTA_TEXTO,
          delegacionAvisadaEn: config.delegacionAvisadaEn ?? new Date(),
        },
      }),
    )
    return { estado: 'SIN_VERIFICAR', codigo: 'CONFIRMACION_FALTA', mensaje: CONFIRMACION_FALTA_TEXTO }
  }

  await enTransaccionDeTenant(e.tenantId, (tx) =>
    tx.configuracionFiscal.updateMany({
      // El WHERE por CUIT y punto de venta: si el dueño los cambió mientras
      // ARCA contestaba, lo que se verificó ya no es lo guardado y no se marca.
      where: { cuit: config.cuit, puntoDeVenta: config.puntoDeVenta },
      // El aviso "Ya delegué" queda cumplido. Si no se borrara, un local que
      // más adelante revoca la delegación leería "falta la parte de Arándano"
      // —cuando el que tiene que volver a delegar es él— y reaparecería en
      // `npm run delegaciones` con la fecha del aviso viejo.
      data: {
        estado: 'VERIFICADA',
        verificadaEn: new Date(),
        ultimoError: null,
        delegacionAvisadaEn: null,
      },
    }),
  )
  return { estado: 'VERIFICADA' }
}
