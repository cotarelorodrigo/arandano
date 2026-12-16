import type { ArticuloParaElBot } from '@/lib/bot/catalogo'

/**
 * La guarda de datos: el bot no dice un precio ni una disponibilidad que no
 * haya leído.
 *
 * `lib/bot/catalogo.ts` acota lo que el bot puede LEER; esto acota lo que
 * puede DECIR. Hasta acá, que no inventara un precio dependía de la
 * temperatura en 0 y de una regla del prompt. Ahora la respuesta se coteja con
 * lo que la herramienta devolvió en ESA corrida (`responder` lo junta), y si
 * afirma algo que no está ahí no sale: sale un traspaso a una persona del
 * local. Un precio inventado por WhatsApp es un precio que el cliente va a
 * reclamar en el mostrador con la captura en la mano.
 *
 * **Precios.** Cada monto de la respuesta tiene que coincidir, en valor y en
 * moneda, con uno de estos tres lugares:
 * - un precio que trajo la herramienta;
 * - un monto que el dueño escribió en la información del local (un envío);
 * - un monto que el bot ya dijo antes en la conversación, que pasó por esta
 *   misma guarda al salir.
 * Lo que escribió el CLIENTE no cuenta, a propósito: "¿me lo dejás en
 * $10.000?" → "Dale, a $10.000" es exactamente el precio inventado que esto
 * frena. Tampoco pasa una cuota ni un descuento: no son precios del catálogo,
 * y el prompt ya los prohíbe.
 *
 * La moneda importa: "$ 1.200" por un artículo de "US$ 1.200" es la misma
 * cifra y mil veces menos plata. Un número suelto con puntos de miles
 * ("1.800.000"), sin símbolo, se acepta contra cualquier moneda: es ambiguo, y
 * la cifra igual tiene que existir.
 *
 * **Disponibilidad.** Afirmar que algo está ("hay stock", "lo tenemos",
 * "disponible") exige que la herramienta haya devuelto al menos un producto
 * con stock o un servicio. Decir que NO hay nunca se frena: callar una venta
 * es un error, prometer una que no existe es un problema.
 *
 * El límite, escrito: el chequeo de disponibilidad es por respuesta y no por
 * artículo. Si la búsqueda trajo una funda con stock y un cargador agotado,
 * "tenemos el cargador" pasa. Atar cada afirmación a un nombre pediría
 * entender la oración, o sea otra llamada al modelo.
 */

/** Lo que sale en lugar de una respuesta frenada. */
export const TRASPASO_POR_DATO = 'Eso te lo confirma una persona del local, que sigue en un momento.'

export type Monto = { moneda: 'ARS' | 'USD' | null; centavos: number }

const NUM = String.raw`\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?`
const CON_SIMBOLO = new RegExp(String.raw`(US\$|U\$S|U\$D|USD|\$)\s*(${NUM})`, 'gi')
const CON_PALABRA = new RegExp(String.raw`(${NUM})\s*(pesos|d[oó]lares|usd)\b`, 'gi')
// Sólo con puntos de miles: "15", "256" o "1234" sueltos son modelos, gigas o
// alturas de una calle, no plata.
const SUELTO = /(?<![\d.,])\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?(?![\d])/g

function centavos(num: string): number {
  return Math.round(Number(num.replaceAll('.', '').replace(',', '.')) * 100)
}

function monedaDe(marca: string): 'ARS' | 'USD' {
  const m = marca.toLowerCase()
  return m === '$' || m === 'pesos' ? 'ARS' : 'USD'
}

/** Los montos de un texto. Cada patrón tapa lo que reconoció para que el
 *  siguiente no lo cuente dos veces. */
export function montosEn(texto: string): Monto[] {
  // El espacio duro de Intl ("$ 15.000,00") es un espacio como cualquier otro.
  let resto = texto.replaceAll(' ', ' ')
  const montos: { pos: number; monto: Monto }[] = []
  const tapar = (m: RegExpMatchArray) => {
    resto = resto.slice(0, m.index) + ' '.repeat(m[0].length) + resto.slice(m.index! + m[0].length)
  }

  for (const m of [...resto.matchAll(CON_SIMBOLO)]) {
    montos.push({ pos: m.index!, monto: { moneda: monedaDe(m[1]), centavos: centavos(m[2]) } })
    tapar(m)
  }
  for (const m of [...resto.matchAll(CON_PALABRA)]) {
    montos.push({ pos: m.index!, monto: { moneda: monedaDe(m[2]), centavos: centavos(m[1]) } })
    tapar(m)
  }
  for (const m of [...resto.matchAll(SUELTO)]) {
    montos.push({ pos: m.index!, monto: { moneda: null, centavos: centavos(m[0]) } })
  }
  return montos.sort((a, b) => a.pos - b.pos).map((m) => m.monto)
}

const AFIRMA_DISPONIBILIDAD =
  /(hay stock|en stock|tenemos stock|hay disponibilidad|disponibles?\b|\b(?:lo|la|los|las) tenemos\b|\bs[ií],? tenemos\b|quedan poc[oa]s)/g

/** "no", "sin" o "ni" justo antes, con a lo sumo una palabra en el medio:
 *  "no hay stock", "no lo tenemos", "no está disponible". */
const NEGADO = /(?:^|[^\p{L}])(?:no|sin|ni)\s+(?:\p{L}+\s+)?$/u

function afirmaDisponibilidad(texto: string): boolean {
  const t = texto.toLowerCase()
  for (const m of t.matchAll(AFIRMA_DISPONIBILIDAD)) {
    if (!NEGADO.test(t.slice(0, m.index))) return true
  }
  return false
}

function coincide(dicho: Monto, permitido: Monto): boolean {
  if (dicho.centavos !== permitido.centavos) return false
  return dicho.moneda === null || permitido.moneda === null || dicho.moneda === permitido.moneda
}

export function datoInventado(entrada: {
  respuesta: string
  /** Lo que devolvió `buscar_articulos` en esta corrida, todas las búsquedas. */
  articulos: ArticuloParaElBot[]
  /** La información del local que escribió el dueño. */
  instrucciones: string
  /** Lo que el bot dijo antes en la conversación. Sólo el bot, nunca el cliente. */
  dichosAntes: string[]
}): 'PRECIO' | 'DISPONIBILIDAD' | null {
  const permitidos = [
    ...entrada.articulos.flatMap((a) => montosEn(a.precio)),
    // Lo que el dueño escribió en la descripción vale igual que su información
    // del local: es suyo, y el bot sólo lo ve si la búsqueda trajo el artículo.
    // Pero SÓLO los montos con moneda: una descripción está llena de números
    // técnicos ("batería de 10.000 mAh") que, tomados como montos sueltos,
    // habilitarían un "$10.000" inventado para cualquier artículo.
    ...entrada.articulos.flatMap((a) => montosEn(a.descripcion ?? '').filter((m) => m.moneda !== null)),
    ...montosEn(entrada.instrucciones),
    ...entrada.dichosAntes.flatMap(montosEn),
  ]
  for (const dicho of montosEn(entrada.respuesta)) {
    if (!permitidos.some((p) => coincide(dicho, p))) return 'PRECIO'
  }

  if (afirmaDisponibilidad(entrada.respuesta)) {
    // Sin `disponibilidad` es un servicio: no tiene stock que inventar.
    const algoDisponible = entrada.articulos.some((a) => a.disponibilidad !== 'no hay')
    if (!algoDisponible) return 'DISPONIBILIDAD'
  }

  return null
}
