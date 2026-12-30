/**
 * La guarda de idioma: el bot contesta en castellano o no contesta con lo que
 * escribió el modelo.
 *
 * El prompt ya lo pide (`lib/bot/prompt.ts`), y esto existe porque un prompt
 * es un pedido, no una garantía. Dos fallas concretas que el prompt no ataja:
 *
 * - **Otro alfabeto.** Los modelos de DeepSeek mezclan idiomas: a mitad de una
 *   respuesta en castellano se les cuela una frase en chino. Cualquier letra
 *   que no sea del alfabeto latino frena la respuesta. Los emojis, los
 *   números y los signos no son letras, así que pasan.
 * - **Otro idioma con alfabeto latino.** El cliente escribe en inglés o en
 *   portugués y el modelo lo sigue. Se cuentan palabras funcionales —las que
 *   no aparecen en un nombre de artículo—: con dos o más de otro idioma, y
 *   más que de castellano, la respuesta se frena. Es a propósito un criterio
 *   tolerante: un catálogo de celulares está lleno de nombres en inglés
 *   ("Cable USB-C to Lightning", "Silicone Case with MagSafe"), y una
 *   respuesta buena frenada por error cuesta lo mismo que una mala enviada.
 *
 * Pura, sin red ni modelo: se afirma en `idioma.test.ts` contra ejemplos
 * escritos, que es lo único que dice algo de una heurística.
 */

/** Lo que se manda en lugar de una respuesta frenada. El mismo traspaso que el
 *  prompt le enseña al bot: con coexistencia, la conversación ya está en el
 *  WhatsApp del local, así que "sigue una persona" es verdad y no una excusa. */
export const TRASPASO_POR_IDIOMA = 'Gracias por escribir. Sigue una persona del local para ayudarte.'

const LETRA_NO_LATINA = /(?=\p{L})\P{Script=Latin}/u

// Sólo palabras que NO existen en castellano: "a", "me", "no", "he", "son" o
// "solo" sumarían en los dos lados y el conteo dejaría de significar algo.
const AJENAS = new Set([
  // inglés
  'the', 'and', 'you', 'your', 'is', 'are', 'we', 'our', 'have', 'has', 'it',
  'this', 'that', 'with', 'for', 'of', 'to', 'in', 'can', 'will', 'please',
  'thanks', 'thank', 'hello', 'hi', 'yes', 'available', 'not', 'do', 'be',
  // portugués
  'você', 'voce', 'não', 'nao', 'sim', 'obrigado', 'obrigada', 'também',
  'muito', 'nós', 'isso', 'então', 'temos', 'esse', 'essa', 'mas', 'loja',
])

const CASTELLANAS = new Set([
  'el', 'la', 'los', 'las', 'de', 'del', 'que', 'y', 'en', 'un', 'una', 'por',
  'para', 'con', 'es', 'está', 'hay', 'sí', 'no', 'se', 'lo', 'al', 'te', 'tu',
  'vos', 'tenemos', 'sale', 'salen', 'pero', 'también', 'gracias', 'hola',
  'local', 'precio', 'tenés', 'podés', 'sigue', 'persona',
])

export function esCastellano(texto: string): boolean {
  if (LETRA_NO_LATINA.test(texto)) return false

  let ajenas = 0
  let castellanas = 0
  for (const palabra of texto.toLowerCase().match(/\p{L}+/gu) ?? []) {
    if (AJENAS.has(palabra)) ajenas++
    if (CASTELLANAS.has(palabra)) castellanas++
  }
  return !(ajenas >= 2 && ajenas > castellanas)
}
