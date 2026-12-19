import {
  createArcaClient,
  createPostgresStore,
  ArcaAuthenticationError,
  ArcaInputError,
  ArcaInvalidSoapResponseError,
  ArcaLockTimeoutError,
  ArcaTransportError,
  type IssueInput,
  type IssueOutcome,
  type VatItem,
} from 'facturas'
import { pool } from '@/lib/db'
import { entornoArca } from './entorno'
import {
  ErrorDeArca,
  ErrorDeDatosFiscales,
  type ConsultaPendiente,
  type FallaDeArca,
  type FallaDeDatos,
  type PedidoDeFactura,
  type PuertoArca,
  type ResultadoDeEmision,
} from './puerto'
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

/** Condición frente al IVA, del emisor o del receptor (salvo consumidor final). */
const CONDICION = {
  MONOTRIBUTO: 'monotributo',
  RESPONSABLE_INSCRIPTO: 'responsable_inscripto',
  EXENTO: 'exento',
  NO_ALCANZADO: 'no_alcanzado',
} as const

const CONCEPTO = {
  PRODUCTOS: 'products',
  SERVICIOS: 'services',
  PRODUCTOS_Y_SERVICIOS: 'products_and_services',
} as const

type Fecha = NonNullable<IssueInput['date']>

/**
 * Nuestro pedido → el `IssueInput` de `facturas`. Exportada sólo para
 * test/facturacion-traduccion.test.ts, como `fallaDe`.
 *
 * - Los importes van tal cual, en centavos: la librería trabaja en unidades
 *   menores, y el pedido ya es exactamente lo cobrado.
 * - Un ítem sin alícuota (clase C: monotributo, exento) es un `amount`; uno con
 *   alícuota (responsable inscripto) es un `gross`, IVA incluido — así se cobró.
 * - Con servicios, ARCA pide el período facturado y el vencimiento del pago:
 *   es una venta de mostrador ya cobrada, así que las tres son la fecha del
 *   comprobante.
 * - El receptor que no es consumidor final va siempre con CUIT: la librería no
 *   acepta otro documento ahí. Si llegara sin documento, viaja vacío y la
 *   librería lo rechaza como error de input (`validar` → `OTRA`).
 */
export function aInputDeFacturas(p: PedidoDeFactura): IssueInput {
  const fecha = p.fecha as Fecha
  const doc = p.receptor.documento
  const to: IssueInput['to'] =
    p.receptor.condicion === 'CONSUMIDOR_FINAL'
      ? {
          condition: 'consumidor_final',
          ...(doc?.tipo === 'DNI' ? { dni: doc.numero } : {}),
          ...(doc?.tipo === 'CUIT' ? { cuit: doc.numero } : {}),
        }
      : { condition: CONDICION[p.receptor.condicion], cuit: doc?.numero ?? '' }
  const comun = {
    salesPoint: p.puntoDeVenta,
    date: fecha,
    concept: CONCEPTO[p.concepto],
    to,
    ...(p.concepto === 'PRODUCTOS' ? {} : { service: { from: fecha, to: fecha, dueDate: fecha } }),
  }
  const items = p.items.map((i) =>
    i.alicuota === null
      ? { amount: i.centavos, description: i.descripcion }
      : { gross: i.centavos, vat: Number(i.alicuota) as VatItem['vat'], description: i.descripcion },
  )
  // Un cast, y no dos ramas por emisor: `pedido.ts` ya garantiza que sólo el
  // responsable inscripto lleva alícuota. Si algún día no fuera así, el input
  // mezclado no viaja: la librería lo rechaza con ARCA_INPUT_INVALID_VALUE
  // (probado contra 0.28.0), y `validar` lo devuelve como ErrorDeDatosFiscales.
  return { issuer: CONDICION[p.emisor], ...comun, items } as IssueInput
}

/** Lo que devuelven `issue` y `recover` para un comprobante nacional, por WSFE
 *  o WSMTXCA (`recover` no sabe de antemano cuál de los dos lo emitió). */
type OutcomeNacional = IssueOutcome<{ service?: 'wsfe' | 'wsmtxca' }>

const CONSULTA: Record<Extract<OutcomeNacional, { kind: 'indeterminate' }>['lookup']['kind'], ConsultaPendiente> = {
  not_found: 'NO_ENCONTRADO',
  incomplete: 'INCOMPLETO',
  failed: 'FALLO',
  aborted: 'CORTADO',
  blocked: 'BLOQUEADO',
  superseded: 'SUPERADO',
}

/**
 * El `IssueOutcome` de `facturas` → nuestro resultado. Exportada sólo para
 * test/facturacion-traduccion.test.ts.
 *
 * Las dos variantes de `authorized` son la misma cosa para nosotros: con
 * `recoveredByMatch` la librería encontró en ARCA el comprobante que este
 * intento había mandado sin saber si llegó, y lo dio por autorizado.
 */
export function resultadoDe(o: OutcomeNacional): ResultadoDeEmision {
  switch (o.kind) {
    case 'authorized':
      return {
        tipo: 'AUTORIZADO',
        tipoDeComprobante: o.voucher.voucherType,
        clase: o.voucher.voucherClass,
        numero: o.voucher.number,
        cae: o.voucher.cae,
        caeVence: o.voucher.caeExpiry,
        fecha: o.voucher.date,
        qrUrl: o.voucher.qr ?? null,
      }
    case 'rejected':
      return {
        tipo: 'RECHAZADO',
        motivos: o.issues.map((i) => ({ codigo: i.code ?? null, mensaje: i.message })),
      }
    case 'indeterminate':
      return { tipo: 'INDETERMINADO', consulta: CONSULTA[o.lookup.kind] }
    case 'conflict':
      return { tipo: 'EN_CONFLICTO', numero: o.attempted.number }
  }
}

/**
 * Un error de input de `facturas` → nuestra falla de datos; `null` si no es
 * un `ArcaInputError` (entonces es de red o de ARCA, y va por `fallaDe`).
 *
 * El umbral de identificación del consumidor final (RG 5866) no tiene código
 * propio: la librería lanza `ARCA_INPUT_MISSING_FIELD` con `field: 'to'`. Se
 * leyó del código de `facturas` 0.28.0 y lo fija
 * test/facturacion-traduccion.test.ts con un `preview` de verdad.
 */
export function fallaDeDatos(e: unknown): FallaDeDatos | null {
  if (!(e instanceof ArcaInputError)) return null
  if (e.code === 'ARCA_INPUT_DATE_OUTSIDE_WINDOW') return 'FUERA_DE_FECHA'
  if (e.code === 'ARCA_INPUT_MISSING_FIELD' && e.field === 'to') return 'FALTA_IDENTIFICAR'
  return 'OTRA'
}

/**
 * Un error que no es de input → `ErrorDeArca`, con el rechazo de
 * autenticación al log: es la única forma de que Arándano vea si el problema
 * es la delegación de un local (600/601) o su propio certificado. Los errores
 * de la librería son "seguros" por diseño: no llevan credenciales.
 */
function errorDeArca(e: unknown): ErrorDeArca {
  const falla = fallaDe(e)
  if (e instanceof ArcaAuthenticationError) {
    log.warn('[facturacion] ARCA rechazó la autenticación', {
      falla: String(falla),
      reason: e.reason,
      provider_code: e.providerCode == null ? undefined : String(e.providerCode),
      operation: e.operation == null ? undefined : String(e.operation),
    })
  }
  // El mensaje no se le muestra al dueño: sólo viaja para el log.
  return new ErrorDeArca(falla, e instanceof Error ? e.message : String(e))
}

function errorDeDatos(e: ArcaInputError): ErrorDeDatosFiscales {
  return new ErrorDeDatosFiscales(fallaDeDatos(e) ?? 'OTRA', e.message)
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
        throw errorDeArca(e)
      }
    },

    validar({ cuitRepresentado, pedido }) {
      let enviado: number
      try {
        // `preview` no hace I/O y lanza todo error de input que lanzaría `issue`.
        enviado = arca.preview(aInputDeFacturas(pedido), { representedTaxId: cuitRepresentado }).amounts
          .sentTotal
      } catch (e) {
        if (e instanceof ArcaInputError) throw errorDeDatos(e)
        throw e
      }
      if (enviado !== pedido.totalCentavos) {
        throw new ErrorDeDatosFiscales(
          'IMPORTE_DISTINTO',
          `el comprobante sumaría ${enviado} centavos y lo cobrado es ${pedido.totalCentavos}`,
        )
      }
    },

    async emitir({ cuitRepresentado, pedido, clave }) {
      try {
        const o = await arca.issue(aInputDeFacturas(pedido), {
          idempotencyKey: clave,
          representedTaxId: cuitRepresentado,
          abortSignal: AbortSignal.timeout(TOPE_MS),
        })
        return resultadoDe(o)
      } catch (e) {
        // Estos dos códigos no hablan de los datos: la librería los lanza al
        // re-jugar una reserva que YA existe para esta clave (MISMATCH: la
        // clave reservó número con otro pedido), así que puede haber un
        // comprobante autorizado detrás. Como ErrorDeDatosFiscales ("nada se
        // emitió") invitarían a corregir y emitir con otra clave: un segundo
        // comprobante. Como ErrorDeArca la clave se conserva y se recupera.
        // RESERVATION_NOT_FOUND no debería salir de `issue`; va acá por las dudas.
        if (
          e instanceof ArcaInputError &&
          (e.code === 'ARCA_INPUT_IDEMPOTENCY_MISMATCH' || e.code === 'ARCA_INPUT_RESERVATION_NOT_FOUND')
        ) {
          throw new ErrorDeArca('OTRA', e.message)
        }
        if (e instanceof ArcaInputError) throw errorDeDatos(e)
        throw errorDeArca(e)
      }
    },

    async recuperar({ cuitRepresentado, clave }) {
      try {
        const o = await arca.recover(clave, {
          representedTaxId: cuitRepresentado,
          abortSignal: AbortSignal.timeout(TOPE_MS),
        })
        // Sólo emitimos comprobantes nacionales: un resultado de exportación
        // (WSFEX) bajo una clave nuestra no tiene sentido.
        if ('service' in o) throw new ErrorDeArca('OTRA', 'la reserva es de un comprobante de exportación')
        return resultadoDe(o)
      } catch (e) {
        if (e instanceof ErrorDeArca) throw e
        if (e instanceof ArcaInputError && e.code === 'ARCA_INPUT_RESERVATION_NOT_FOUND') {
          return { tipo: 'SIN_RESERVA' as const }
        }
        // `recuperar` no manda input: otro error de input habla de la reserva
        // (por ejemplo, una clave reservada con otro contenido), no de datos
        // que el usuario pueda corregir.
        if (e instanceof ArcaInputError) throw new ErrorDeArca('OTRA', e.message)
        throw errorDeArca(e)
      }
    },
  }
}

/**
 * `puertoArca()` para quien sólo LEE si se puede facturar (el cobro de
 * /vender y el detalle de una venta, en cada render): nunca lanza.
 *
 * `puertoArca()` lanza a propósito con un entorno mal armado —producción de
 * ARCA fuera del stack de producción (`entornoArca`), una clave o un
 * certificado que la librería no acepta (`ArcaConfigurationError`)—, y
 * encender la facturación es un cambio del `.env` que no pasa por deploy.sh.
 * Sin esto, ese error tiraría abajo el punto de venta de TODOS los locales.
 * Acá se trata como facturación apagada, y el error va al log —sin el
 * mensaje: el de la librería nombra los campos, el nuestro el entorno, y
 * ninguno se arriesga a llevar un PEM—. Quien emite de verdad
 * (`facturarVenta`, `reintentarComprobante`) sigue llamando a `puertoArca()`
 * y ataja el error con un texto para el mostrador.
 */
export function puertoArcaSiSePuede(): PuertoArca | null {
  try {
    return puertoArca()
  } catch (e) {
    log.error('[facturacion] el entorno de ARCA no arma un cliente: se trata como apagada', {
      error: e instanceof Error ? e.constructor.name : typeof e,
    })
    return null
  }
}
