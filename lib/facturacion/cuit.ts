import { ErrorFiscal } from './errores'

// Los pesos del dígito verificador del CUIT (módulo 11), uno por cada uno de
// los diez primeros dígitos.
const PESOS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]

function digitoVerificador(diez: string): number | null {
  const suma = [...diez].reduce((acc, d, i) => acc + Number(d) * PESOS[i], 0)
  const resto = 11 - (suma % 11)
  if (resto === 11) return 0
  // Con resto 10 no existe dígito válido: ARCA no asigna ese número.
  if (resto === 10) return null
  return resto
}

/**
 * Deja un CUIT tipeado por una persona en sus 11 dígitos, o lanza.
 *
 * Tolera lo que la gente tipea —guiones y espacios— y nada más: una letra en
 * el medio no se descarta en silencio, porque "20a12345678b6" casi seguro es
 * otro dato pegado en el campo equivocado, y de un CUIT mal guardado salen
 * comprobantes fiscales a nombre de otro.
 */
export function normalizarCuit(texto: string): string {
  const limpio = texto.replace(/[\s-]/g, '')
  if (!/^\d{11}$/.test(limpio) || digitoVerificador(limpio.slice(0, 10)) !== Number(limpio[10])) {
    throw new ErrorFiscal(
      'CUIT_INVALIDO',
      'Ese CUIT no es válido. Revisá que tenga los 11 números, tal como figura en ARCA.',
    )
  }
  return limpio
}

/** `20123456786` → `20-12345678-6`. Recibe un CUIT ya normalizado. */
export function mostrarCuit(cuit: string): string {
  return `${cuit.slice(0, 2)}-${cuit.slice(2, 10)}-${cuit.slice(10)}`
}
