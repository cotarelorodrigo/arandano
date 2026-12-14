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
} from 'facturas'
import { pool } from '@/lib/db'
import { entornoArca } from './entorno'
import {
  ErrorDeArca,
  ErrorDeInputFiscal,
  type ConsultaAbierta,
  type EntradaFiscal,
  type FallaDeArca,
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

const CONCEPTO = {
  PRODUCTOS: 'products',
  SERVICIOS: 'services',
  PRODUCTOS_Y_SERVICIOS: 'products_and_services',
} as const satisfies Record<EntradaFiscal['concepto'], string>

/**
 * El comprobante de `PuertoArca` en el idioma de `facturas`. Exportada sólo
 * para test/facturacion-resultados.test.ts.
 *
 * - Importes en centavos enteros, tal cual: la librería los toma en unidades
 *   menores y rechaza los que tienen decimales.
 * - Responsable inscripto manda cada renglón como `gross` (precio final con
 *   IVA incluido) más su alícuota; las demás condiciones, como `amount` sin IVA
 *   (en clase C la alícuota es null y no se manda).
 * - Con servicios, ARCA exige el período y el vencimiento de pago (spec,
 *   decisión 6): el período es el día de la VENTA —el servicio se prestó y se
 *   cobró ese día, aunque se facture después desde el detalle— y el
 *   vencimiento, el día del comprobante, que la librería exige igual o
 *   posterior a la fecha de la factura. Una entrada congelada sin
 *   `fechaDeLaVenta` usa la del comprobante para los tres, como cuando se
 *   reservó: un reintento manda lo mismo que la reserva.
 */
export function entradaDeFacturas(e: EntradaFiscal): IssueInput {
  const emisor = e.condicionEmisor.toLowerCase()
  const items =
    e.condicionEmisor === 'RESPONSABLE_INSCRIPTO'
      ? e.items.map((i) => {
          // Number(null) es 0: sin este chequeo un ítem sin alícuota saldría
          // facturado con IVA 0% sin que nadie lo note.
          if (i.alicuota === null) {
            throw new ErrorDeInputFiscal('OTRO', 'falta la alícuota de un ítem de responsable inscripto')
          }
          return { gross: i.centavos, vat: Number(i.alicuota) }
        })
      : e.items.map((i) => ({ amount: i.centavos }))
  const entrada = {
    issuer: emisor,
    salesPoint: e.puntoDeVenta,
    to: {
      condition: e.receptor.condicion.toLowerCase(),
      ...(e.receptor.cuit ? { cuit: e.receptor.cuit } : {}),
      ...(e.receptor.dni ? { dni: e.receptor.dni } : {}),
    },
    items,
    total: e.totalCentavos,
    date: e.fecha,
    concept: CONCEPTO[e.concepto],
    ...(e.concepto === 'PRODUCTOS'
      ? {}
      : {
          service: {
            from: e.fechaDeLaVenta ?? e.fecha,
            to: e.fechaDeLaVenta ?? e.fecha,
            dueDate: e.fecha,
          },
        }),
  }
  // La unión de `IssueInput` (emisor × receptor × tipo de renglón) no se puede
  // armar a partir de strings en minúscula sin que TypeScript pierda el hilo.
  return entrada as unknown as IssueInput
}

// Indexada por los `lookup.kind` de la librería: si una versión nueva suma uno,
// `tsc` falla acá en vez de caer en silencio en FALLO.
type KindDeConsulta = Extract<IssueOutcome, { kind: 'indeterminate' }>['lookup']['kind']
const CONSULTA: Record<KindDeConsulta, ConsultaAbierta> = {
  not_found: 'VACIO',
  failed: 'FALLO',
  aborted: 'FALLO',
  incomplete: 'INCOMPLETO',
  blocked: 'BLOQUEADO',
  superseded: 'SUPERADO',
}

/**
 * Lo que contestó `facturas` a una emisión o a una conciliación, en los cuatro
 * casos del puerto. Exportada sólo para test.
 *
 * `INDETERMINADO` no es un error: ARCA puede haber autorizado y no saberse. La
 * reserva queda en el store y `conciliar` la resuelve.
 */
export function resultadoDe(o: IssueOutcome): ResultadoDeEmision {
  switch (o.kind) {
    case 'authorized':
      return {
        tipo: 'AUTORIZADO',
        numero: o.voucher.number,
        cae: o.voucher.cae,
        caeVencimiento: o.voucher.caeExpiry,
        qr: o.voucher.qr ?? null,
      }
    case 'rejected':
      return {
        tipo: 'RECHAZADO',
        numero: o.attempted?.number ?? null,
        motivos: o.issues.map((i) => (i.code ? `${i.code}: ${i.message}` : i.message)),
      }
    case 'indeterminate':
      return {
        tipo: 'INDETERMINADO',
        numero: o.attempted?.number ?? null,
        consulta: CONSULTA[o.lookup.kind],
        // `by` es la clave que hay que resolver primero; las nuestras son ids
        // de `comprobantes_fiscales`. `superseded` también trae uno, pero ahí
        // no hay nada que resolver: esta clave se cierra.
        ...(o.lookup.kind === 'blocked' ? { bloqueadoPor: o.lookup.by } : {}),
      }
    case 'conflict':
      return { tipo: 'CONFLICTO', numero: o.attempted.number }
    default:
      return o satisfies never
  }
}

/**
 * Un error de entrada de `facturas` (la llamada no mandó nada a ARCA) en el
 * del puerto. Exportada sólo para test. Sólo `FALTA_IDENTIFICAR` tiene un texto
 * pensado para la pantalla; el resto va al log.
 */
export function errorDeInput(e: ArcaInputError): ErrorDeInputFiscal {
  if (e.code === 'ARCA_INPUT_MISSING_FIELD' && e.field === 'to') {
    return new ErrorDeInputFiscal(
      'FALTA_IDENTIFICAR',
      'Desde $ 10.000.000 ARCA pide identificar al consumidor final: cargá su DNI o CUIT.',
    )
  }
  if (e.code === 'ARCA_INPUT_DATE_OUTSIDE_WINDOW') {
    return new ErrorDeInputFiscal('FECHA_FUERA_DE_VENTANA', e.message)
  }
  if (e.code === 'ARCA_INPUT_RESERVATION_NOT_FOUND') {
    return new ErrorDeInputFiscal('SIN_RESERVA', e.message)
  }
  return new ErrorDeInputFiscal('OTRO', e.message)
}

/** Lo que se lanza hacia afuera: input mal armado o falla de ARCA, nunca el error crudo. */
function traducida(e: unknown): ErrorDeArca | ErrorDeInputFiscal {
  // Un input que ya armamos nosotros (entradaDeFacturas) pasa tal cual: si
  // cayera en ErrorDeArca, quien emite lo tomaría por "ARCA no respondió".
  if (e instanceof ErrorDeInputFiscal) return e
  if (e instanceof ArcaInputError) return errorDeInput(e)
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
  return new ErrorDeArca(falla, e instanceof Error ? e.message : String(e))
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
        throw traducida(e)
      }
    },

    previsualizar({ entrada, cuitRepresentado }) {
      try {
        const p = arca.preview(entradaDeFacturas(entrada), { representedTaxId: cuitRepresentado })
        return {
          clase: p.voucherClass,
          tipoComprobante: p.voucherType,
          fecha: p.date,
          // `computedTotal`, no `sentTotal`: `sentTotal` es el `total` que le
          // pasamos (docs/reference/client.md de la librería), así que
          // compararlo con lo cobrado no probaría nada. `computedTotal` es la
          // suma que la librería hace de los renglones; con responsable
          // inscripto puede diferir de `total` en un centavo por alícuota
          // (lo absorbe en el IVA, `vatAdjustment`), y más que eso ya lo
          // rechaza ella con ARCA_INPUT_AMOUNT_MISMATCH.
          totalCentavos: p.amounts.computedTotal,
        }
      } catch (e) {
        throw traducida(e)
      }
    },
    async emitir({ clave, entrada, cuitRepresentado }) {
      try {
        return resultadoDe(
          await arca.issue(entradaDeFacturas(entrada), {
            idempotencyKey: clave,
            representedTaxId: cuitRepresentado,
            abortSignal: AbortSignal.timeout(TOPE_MS),
          }),
        )
      } catch (e) {
        throw traducida(e)
      }
    },
    async conciliar({ clave, cuitRepresentado }) {
      try {
        const o = await arca.recover(clave, {
          representedTaxId: cuitRepresentado,
          abortSignal: AbortSignal.timeout(TOPE_MS),
        })
        // `recover` también puede devolver una exportación (WSFEX). Arándano
        // no emite facturas E: si apareciera una, no hay cómo leerla acá.
        if ('service' in o) throw new Error('la reserva es de una exportación')
        // El cast es necesario: la firma de `recover` tipa la evidencia con todos
        // los servicios (incluido wsfex) aunque arriba ya se descartó la exportación.
        return resultadoDe(o as IssueOutcome)
      } catch (e) {
        throw traducida(e)
      }
    },
  }
}
