export type CodigoErrorDeBot =
  | 'SIN_INTEGRACION'
  | 'DEDICACION_LARGA'
  | 'INSTRUCCIONES_LARGAS'
  | 'NUMERO_AJENO'
  | 'SIN_NUMERO'
  | 'YA_CONECTADO'
  | 'MODO_INVALIDO'
  | 'NUMERO_CORTO'
  | 'NUMERO_LARGO'
  | 'NUMERO_REPETIDO'
  | 'TOPE_NUMEROS'
  // El bot no está en el plan del local (funciones por plan, Task 5).
  | 'FUERA_DEL_PLAN'

/** Con código y no sólo con mensaje, por lo mismo que `ErrorDePlan`: la
 *  pantalla tiene que poder distinguir "ese número no es de este local" de
 *  "todavía no hay integración configurada", y parsear el texto es la forma de
 *  que eso se rompa la primera vez que alguien mejore la redacción. */
export class ErrorDeBot extends Error {
  constructor(
    readonly codigo: CodigoErrorDeBot,
    mensaje: string,
  ) {
    super(mensaje)
    this.name = 'ErrorDeBot'
  }
}
