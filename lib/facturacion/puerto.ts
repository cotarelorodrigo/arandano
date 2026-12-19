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
