/**
 * El puerto de ARCA: lo único que el resto de la app sabe sobre cómo se habla
 * con ARCA.
 *
 * **Este archivo no importa `facturas`** (ni nada). La librería vive detrás, en
 * `arca.ts`, que es su único importador (test/limite-de-facturas.test.ts).
 * Reemplazarla —CLAUDE.md pide poder hacerlo— es reescribir ese archivo contra
 * este tipo, sin tocar a nadie más. Y los tests de todo lo demás usan un doble
 * de ESTE tipo, no de la librería: así ningún test del gate habla con ARCA.
 *
 * **La emisión, cuando exista, pregunta `tiene('arca')` antes de llamar a este
 * puerto** (`funcionesDelRequest`, lib/planes/del-request.ts; spec
 * docs/superpowers/specs/2026-12-03-funciones-por-plan-design.md, decisión
 * 11). ARCA es una función del plan: sin ella el local no emite comprobantes
 * nuevos, aunque su delegación siga verificada. Hoy lo único que habla con
 * ARCA es la verificación de /facturacion, que ya lo pregunta en sus actions.
 * La pregunta va en quien emite y no acá: el puerto no sabe de locales ni de
 * planes, y no tiene por qué empezar a saber.
 */

/**
 * Por qué falló una llamada a ARCA, en los tres casos que cambian lo que se le
 * dice al dueño del local:
 *
 * - `NO_AUTORIZADO`: ARCA contestó que no podemos operar por ese CUIT. Falta la
 *   delegación del local, o la parte de Arándano.
 * - `NO_RESPONDE`: no hubo respuesta útil (red, timeout, una página de error en
 *   vez de SOAP). No dice NADA sobre la configuración del local.
 * - `OTRA`: ARCA contestó otra cosa. No se sabe clasificar, así que no se puede
 *   dar por verificado.
 */
export type FallaDeArca = 'NO_AUTORIZADO' | 'NO_RESPONDE' | 'OTRA'

export class ErrorDeArca extends Error {
  constructor(
    readonly falla: FallaDeArca,
    mensaje: string,
  ) {
    super(mensaje)
    this.name = 'ErrorDeArca'
  }
}

export type PuertoArca = {
  /**
   * El número del último comprobante que ARCA autorizó para ese CUIT, punto de
   * venta y tipo; 0 si nunca autorizó ninguno. **Sólo lee**: no reserva número
   * ni emite nada. Lanza `ErrorDeArca`.
   *
   * `cuitRepresentado` es el CUIT del LOCAL, no el de Arándano.
   */
  ultimoAutorizado(e: {
    cuitRepresentado: string
    puntoDeVenta: number
    tipoDeComprobante: number
  }): Promise<number>

  /**
   * Comprueba, **sin I/O**, que `facturas` aceptaría el pedido tal cual. Se
   * llama al crear la fila del comprobante, antes de guardar el pedido: un
   * dato que ARCA nunca aceptaría se le dice al usuario ahí, y no queda una
   * fila esperando un reintento que va a fallar igual.
   *
   * Lanza `ErrorDeDatosFiscales` si la librería rechaza el input, o si el
   * total que mandaría difiere de `pedido.totalCentavos` (`IMPORTE_DISTINTO`):
   * lo que se factura tiene que ser exactamente lo cobrado, y un ajuste de IVA
   * silencioso de la librería lo movería.
   */
  validar(e: { cuitRepresentado: string; pedido: PedidoDeFactura }): void

  /**
   * Emite el comprobante. `clave` es la clave de idempotencia (el id del
   * comprobante): reintentar con la misma clave nunca emite un segundo
   * comprobante, devuelve lo que pasó con el primero.
   *
   * Lo que ARCA contestó vuelve como `ResultadoDeEmision`, también un rechazo.
   * Lanza `ErrorDeDatosFiscales` cuando la librería rechazó el input antes de
   * mandar nada. Lanza `ErrorDeArca` cuando no se sabe qué pasó o no se mandó
   * nada (red, autenticación, el store, una reserva previa con otro pedido):
   * puede haber un comprobante autorizado detrás, así que se reintenta con la
   * MISMA clave o se llama a `recuperar`. Nunca se descarta la clave.
   */
  emitir(e: { cuitRepresentado: string; pedido: PedidoDeFactura; clave: string }): Promise<ResultadoDeEmision>

  /**
   * Qué pasó con la emisión de esa clave. **Nunca emite**: sólo consulta la
   * reserva y a ARCA. `SIN_RESERVA` quiere decir que esa clave nunca llegó a
   * reservar número —el intento murió antes—, así que emitir de nuevo con ella
   * es seguro. Lanza `ErrorDeArca`.
   */
  recuperar(e: { cuitRepresentado: string; clave: string }): Promise<ResultadoDeEmision | { tipo: 'SIN_RESERVA' }>
}

/**
 * Lo que se sabe de una emisión que ARCA no resolvió (`INDETERMINADO`):
 *
 * - `NO_ENCONTRADO`: ARCA no tiene ese número. Un reintento con la misma clave
 *   puede escribirlo.
 * - `INCOMPLETO`: ARCA lo tiene pero sin CAE o sin aprobación.
 * - `FALLO`: no se pudo consultar a ARCA.
 * - `CORTADO`: se acabó nuestro tope de tiempo; la reserva queda para recuperar.
 * - `BLOQUEADO`: otra emisión sin resolver ocupa la secuencia.
 * - `SUPERADO`: la secuencia pasó de largo esta clave: con ella ya no se puede
 *   emitir nunca, hace falta otra.
 */
export type ConsultaPendiente =
  | 'NO_ENCONTRADO'
  | 'INCOMPLETO'
  | 'FALLO'
  | 'CORTADO'
  | 'BLOQUEADO'
  | 'SUPERADO'

/**
 * Lo que contestó ARCA a una emisión. Fechas `YYYY-MM-DD`. `EN_CONFLICTO`: el
 * número reservado existe en ARCA pero con otro contenido que el pedido.
 */
export type ResultadoDeEmision =
  | {
      tipo: 'AUTORIZADO'
      tipoDeComprobante: number
      clase: 'A' | 'B' | 'C'
      numero: number
      cae: string
      caeVence: string
      fecha: string
      // null sólo si ARCA dio un CAE que la especificación del QR no codifica.
      qrUrl: string | null
    }
  | { tipo: 'RECHAZADO'; motivos: { codigo: string | null; mensaje: string }[] }
  | { tipo: 'INDETERMINADO'; consulta: ConsultaPendiente }
  | { tipo: 'EN_CONFLICTO'; numero: number }

/**
 * Por qué un pedido no se puede mandar, en los casos que cambian lo que se le
 * dice al usuario:
 *
 * - `FUERA_DE_FECHA`: la fecha cae fuera de la ventana que ARCA acepta hoy.
 * - `FALTA_IDENTIFICAR`: consumidor final sin documento desde el umbral de la
 *   RG 5866 (ARS 10.000.000).
 * - `IMPORTE_DISTINTO`: lo que se mandaría no es lo cobrado.
 * - `OTRA`: cualquier otro rechazo del input.
 */
export type FallaDeDatos = 'FUERA_DE_FECHA' | 'FALTA_IDENTIFICAR' | 'IMPORTE_DISTINTO' | 'OTRA'

/** El pedido no llegó a ARCA porque sus datos no pasan: nada se emitió. */
export class ErrorDeDatosFiscales extends Error {
  constructor(
    readonly falla: FallaDeDatos,
    mensaje: string,
  ) {
    super(mensaje)
    this.name = 'ErrorDeDatosFiscales'
  }
}

/**
 * Lo que ARCA necesita saber de quien recibe la factura. Tipos propios, sin
 * nada de `facturas`: `arca.ts` los traduce.
 */
export type Receptor = {
  condicion: 'CONSUMIDOR_FINAL' | 'MONOTRIBUTO' | 'RESPONSABLE_INSCRIPTO' | 'EXENTO' | 'NO_ALCANZADO'
  // Obligatorio salvo para CONSUMIDOR_FINAL.
  documento: { tipo: 'CUIT' | 'DNI'; numero: string } | null
}

/** Una línea del comprobante. `alicuota` es texto ('21', '10.5'); null = sin IVA (clase C). */
export type ItemFiscal = { descripcion: string; centavos: number; alicuota: string | null }

/** Todo lo que se le pide a ARCA para una factura, en enteros (centavos). */
export type PedidoDeFactura = {
  emisor: 'MONOTRIBUTO' | 'RESPONSABLE_INSCRIPTO' | 'EXENTO' | 'NO_ALCANZADO'
  puntoDeVenta: number
  // YYYY-MM-DD, hora de Argentina.
  fecha: string
  concepto: 'PRODUCTOS' | 'SERVICIOS' | 'PRODUCTOS_Y_SERVICIOS'
  receptor: Receptor
  items: ItemFiscal[]
  totalCentavos: number
}
