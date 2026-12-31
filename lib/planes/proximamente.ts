import type { Interruptor } from './funciones'

/**
 * Las funciones que un plan ya incluye pero que todavía no se pueden usar para
 * lo que prometen: se anuncian con "Próximamente" en todos los planes que las
 * tienen (decisión del dueño, 2026-12-30, ARA-4).
 *
 * ES SÓLO CÓMO SE ANUNCIA. El acceso sigue saliendo de `funciones_de_plan`
 * (`./funciones`): Negocio y Profesional tienen `arca`, y con ella la carga de
 * los datos fiscales, la delegación y la verificación. Lo que falta es emitir.
 *
 * PARA SACAR LA MARCA el día que se pueda emitir: borrar `'arca'` de esta
 * lista, y nada más. La portada, /registro, /facturacion y el bloqueo de plan
 * la leen de acá; `proximamente.test.ts` fija qué hay en la lista.
 */
const PROXIMAS: readonly Interruptor[] = ['arca']

/** El texto de la marca. Va siempre escrito, nunca sólo como color o ícono:
 *  es lo que lee un lector de pantalla. */
export const PROXIMAMENTE = 'Próximamente'

/** `string` y no `Interruptor`: el catálogo de la base trae la clave suelta. */
export function esProxima(funcion: string): boolean {
  return (PROXIMAS as readonly string[]).includes(funcion)
}

/** Un renglón de lo que da un plan, como lo arma `incluyeDePlanes`. */
export type LineaDePlan = { texto: string; proximamente: boolean }

/**
 * La oración de una función que no está en el plan del local. `que` es el
 * sujeto ("El bot de WhatsApp", "Facturar con ARCA"); `plan`, el activo más
 * barato que la incluye, o null si ninguno. La comparten el bloqueo de la
 * pantalla y el error de la action, para que digan lo mismo.
 */
export function dondeEstaDisponible(funcion: Interruptor, que: string, plan: string | null): string {
  if (!plan) return `${que} no está incluido en tu plan.`
  if (esProxima(funcion)) return `${que} va a estar disponible próximamente en el plan ${plan}.`
  return `${que} está disponible en el plan ${plan}.`
}
