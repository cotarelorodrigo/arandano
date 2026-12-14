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
  // ARCA no contestó. No dice nada sobre la configuración del local.
  | 'ARCA_NO_RESPONDE'
  // La venta no tiene pesos cobrados que facturar (todo en 0, o sin pagos).
  | 'SIN_IMPORTE'
  // El receptor no se puede identificar así: DNI que no tiene 7 u 8 números, o
  // una condición distinta de consumidor final sin CUIT.
  | 'RECEPTOR_INVALIDO'
  // Lo que la librería mandaría no suma lo que se armó desde la venta. No se
  // emite: sería declarar otro importe que el cobrado.
  | 'IMPORTE_NO_CIERRA'
  // No hay comprobante con ese id en este local (o es de otro: RLS no lo deja
  // ver, y desde acá las dos cosas son la misma).
  | 'COMPROBANTE_INEXISTENTE'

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
