/**
 * La guarda de tema: el bot habla del local y de nada más.
 *
 * El prompt fija el alcance (productos, servicios, precios, disponibilidad,
 * información del local) y manda a contestar `NO_PUEDO_RESPONDER` ante
 * cualquier otra cosa. Esto es la red para la falla que más cuesta y que un
 * prompt no garantiza: que el bot del local termine escribiendo código —un
 * asistente gratis pagado por el dueño, y la primera captura que alguien
 * comparte—. Una respuesta que parece código no sale; sale la negativa.
 *
 * Se mira la RESPUESTA y no la pregunta, a propósito: un local de electrónica
 * vende "Arduino para programar", y frenar por palabras en el mensaje del
 * cliente le cortaría una venta. Lo que no puede pasar nunca es que el bot
 * conteste con código, y eso sí se ve en la salida.
 *
 * Las señales son sintaxis, no palabras sueltas: "print" o "class" pueden ser
 * parte de un nombre de artículo; `print(` o `class Foo {` no. Una respuesta
 * de negocio no lleva backticks —el prompt prohíbe el markdown— ni termina
 * renglones en `;` o `{`. Los ejemplos que la definen, en las dos direcciones,
 * están en `tema.test.ts`.
 */

/** La respuesta a todo lo que no es del local. Exacta: la pidió el dueño así,
 *  y el prompt la cita textual desde esta constante. */
export const NO_PUEDO_RESPONDER = 'No puedo responder esto.'

const SEÑALES_DE_CODIGO: RegExp[] = [
  /`/, // bloque o código en línea
  /\b(def|function|class|fn|func)\s+\w+\s*[(:{<]/, // definición
  /\b(const|let|var)\s+\w+\s*=/, // declaración
  /\w+\.\w+\s*\([^)]*\)/, // llamada a método: console.log(x), pd.read_csv(…)
  /\bprint(ln|f)?\s*\(/,
  /^\s*(import|from)\s+[\w.{*]+/m,
  /^\s*#include\b/m,
  /\bSELECT\b[\s\S]+\bFROM\b/,
  /=>/,
  /<\/?[a-z][a-z0-9]*(\s+[a-z-]+="[^"]*")*\s*\/?>/, // etiqueta HTML
  /[;{}]\s*$/m, // renglón que termina como código
  /\b(public|private|static)\s+\w+/,
]

export function pareceCodigo(texto: string): boolean {
  return SEÑALES_DE_CODIGO.some((s) => s.test(texto))
}
