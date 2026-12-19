/**
 * Los errores de la facturación electrónica.
 *
 * **Este archivo no importa nada**, igual que `lib/cotizacion/errores.ts`: la
 * pantalla de `/facturacion` tiene un formulario `'use client'`, y el día que
 * necesite distinguir un código no puede arrastrar `pg` al bundle del navegador.
 */
export type CodigoErrorFiscal =
  // No son 11 dígitos, o el dígito verificador no corresponde.
  | 'CUIT_INVALIDO'
  // Otro local de Arándano ya tiene ese CUIT. El mensaje NO dice cuál.
  | 'CUIT_EN_USO'
  // No es un entero entre 1 y 99999.
  | 'PUNTO_DE_VENTA_INVALIDO'
  // Un responsable inscripto sin alícuota por defecto, o con una que ARCA no
  // tiene.
  | 'ALICUOTA_INVALIDA'
  // Responsable inscripto que emite Factura M o A con leyenda: todavía no se
  // soporta, y dejarlo configurar terminaría en cada Factura A rechazada.
  | 'FAMILIA_NO_SOPORTADA'
  // El local todavía no cargó sus datos fiscales.
  | 'SIN_CONFIGURAR'
  // Faltan las variables ARCA_* de Arándano, o piden producción fuera del
  // stack de producción.
  | 'FACTURACION_APAGADA'
  // ARCA no nos deja operar por ese CUIT: falta la delegación, o la parte de
  // Arándano.
  | 'DELEGACION_FALTA'
  // ARCA contesta, pero Arándano todavía no confirmó que el CUIT es del local.
  | 'CONFIRMACION_FALTA'
  // ARCA no contestó. No dice nada sobre la configuración del local.
  | 'ARCA_NO_RESPONDE'
  // La venta no se puede traducir a un comprobante: nada cobrado, o lo
  // cobrado no tiene ítems entre los que repartirse.
  | 'IMPORTE_INVALIDO'
  // ARCA no está en el plan del local.
  | 'SIN_PLAN'
  // El local no tiene la facturación verificada y confirmada (`puedeFacturar`).
  | 'SIN_VERIFICAR'
  // La venta está anulada: no se le emite factura.
  | 'VENTA_ANULADA'
  // La venta (o el comprobante) no existe, o es de otro local: RLS no deja
  // distinguir los dos casos, y el mensaje tampoco tiene por qué.
  | 'VENTA_INEXISTENTE'
  // El comprobante ya está resuelto (autorizado, rechazado, cerrado o en
  // conflicto): no hay nada que reintentar.
  | 'NO_REINTENTABLE'
  // `validar` rechazó el pedido antes de crear la fila: nada se emitió.
  | 'DATOS_DE_FACTURA'

/** Con código y no sólo con mensaje, por lo mismo que `ErrorDeCotizacion`: la
 *  action tiene que distinguir los casos sin parsear el texto. El mensaje es el
 *  que lee el dueño del local, así que va en su idioma y sin jerga. */
export class ErrorFiscal extends Error {
  constructor(
    readonly codigo: CodigoErrorFiscal,
    mensaje: string,
  ) {
    super(mensaje)
    this.name = 'ErrorFiscal'
  }
}
