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
 * **Quien emite pregunta `tiene('arca')` antes de llamar a este puerto**, y esa
 * pregunta vive en el llamador —`facturacionDisponible`
 * (`lib/facturacion/disponible.ts`), que usan las actions—, no en
 * `comprobantes.ts` (`funcionesDelRequest`, lib/planes/del-request.ts; spec
 * docs/superpowers/specs/2026-12-03-funciones-por-plan-design.md, decisión
 * 11). ARCA es una función del plan: sin ella el local no emite comprobantes
 * nuevos, aunque su delegación siga verificada. La pregunta va en quien llama
 * y no acá: el puerto no sabe de locales ni de planes, y no tiene por qué
 * empezar a saber.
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
   * Qué comprobante saldría, sin red. Sincrónico. Lanza `ErrorDeInputFiscal`.
   */
  previsualizar(e: { entrada: EntradaFiscal; cuitRepresentado: string }): Previa

  /**
   * Emite con `clave` como idempotencia (`comprobantes_fiscales.id`): repetir
   * la llamada con la misma clave no duplica el comprobante. Lanza
   * `ErrorDeInputFiscal` (no se llamó a ARCA) o `ErrorDeArca`.
   */
  emitir(e: {
    clave: string
    entrada: EntradaFiscal
    cuitRepresentado: string
  }): Promise<ResultadoDeEmision>

  /**
   * Consulta una reserva existente por su clave. **Nunca emite.** Lanza
   * `ErrorDeInputFiscal` (`SIN_RESERVA`) o `ErrorDeArca`.
   */
  conciliar(e: { clave: string; cuitRepresentado: string }): Promise<ResultadoDeEmision>
}

/** Cómo está inscripto el emisor ante ARCA. */
export type CondicionEmisor = 'MONOTRIBUTO' | 'RESPONSABLE_INSCRIPTO' | 'EXENTO' | 'NO_ALCANZADO'
export type CondicionDelReceptor = 'CONSUMIDOR_FINAL' | CondicionEmisor

/** Un renglón del comprobante, en centavos enteros. `alicuota` es null en clase C. */
export type ItemFiscal = { centavos: number; alicuota: string | null }

/** Todo lo que ARCA necesita para un comprobante, ya resuelto por quien emite. */
export type EntradaFiscal = {
  condicionEmisor: CondicionEmisor
  puntoDeVenta: number
  /** YYYY-MM-DD, día de Buenos Aires. */
  fecha: string
  /**
   * YYYY-MM-DD, día de Buenos Aires de la VENTA (nunca posterior a `fecha`).
   * Con servicios es el período que se declara (spec, decisión 6): se prestó y
   * se cobró ese día, aunque se facture después desde el detalle. Opcional
   * sólo porque una entrada congelada antes de existir no lo trae, y un
   * reintento tiene que mandar lo mismo que se reservó: sin él, el período es
   * `fecha`, como era entonces.
   */
  fechaDeLaVenta?: string
  concepto: 'PRODUCTOS' | 'SERVICIOS' | 'PRODUCTOS_Y_SERVICIOS'
  receptor: { condicion: CondicionDelReceptor; cuit?: string; dni?: string }
  items: ItemFiscal[]
  totalCentavos: number
}

/** Lo que `emitir` mandaría, sin I/O: clase y tipo se ven antes de cobrar. */
export type Previa = {
  clase: 'A' | 'B' | 'C'
  tipoComprobante: number
  fecha: string
  /**
   * El total que la LIBRERÍA calcula sumando los renglones, no el que se le
   * pasó en `totalCentavos`: compararlo con lo cobrado es lo que prueba que
   * los renglones que viajan suman eso.
   */
  totalCentavos: number
}

/**
 * Por qué una emisión quedó sin resolver:
 * `VACIO` ARCA no tiene el comprobante; `FALLO` la consulta falló o se cortó;
 * `INCOMPLETO` ARCA contestó a medias; `BLOQUEADO` otra operación sin resolver
 * ocupa el número; `SUPERADO` la secuencia siguió de largo y esta clave ya no
 * puede escribir.
 */
export type ConsultaAbierta = 'VACIO' | 'FALLO' | 'INCOMPLETO' | 'BLOQUEADO' | 'SUPERADO'

export type ResultadoDeEmision =
  | { tipo: 'AUTORIZADO'; numero: number; cae: string; caeVencimiento: string; qr: string | null }
  | { tipo: 'RECHAZADO'; numero: number | null; motivos: string[] }
  | {
      tipo: 'INDETERMINADO'
      numero: number | null
      consulta: ConsultaAbierta
      /** Con `BLOQUEADO`: la clave de la operación que ocupa la secuencia, o
       *  sea el id de otra fila de `comprobantes_fiscales` (decisión 9). */
      bloqueadoPor?: string
    }
  | { tipo: 'CONFLICTO'; numero: number }

/**
 * Por qué la librería rechazó la entrada ANTES de hablar con ARCA (no se
 * emitió nada). `OTRO` lleva el mensaje técnico: va al log, no a la pantalla.
 */
export type CodigoInputFiscal = 'FALTA_IDENTIFICAR' | 'FECHA_FUERA_DE_VENTANA' | 'SIN_RESERVA' | 'OTRO'

export class ErrorDeInputFiscal extends Error {
  constructor(
    readonly codigo: CodigoInputFiscal,
    mensaje: string,
  ) {
    super(mensaje)
    this.name = 'ErrorDeInputFiscal'
  }
}
