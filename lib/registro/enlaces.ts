import type { PiezasDeOrigen } from '@/lib/auth/origen'

/**
 * Las direcciones que aparecen en los mails y redirects del registro, armadas
 * con las MISMAS piezas que el resto de la app (`piezasDeOrigen`,
 * lib/auth/origen.ts): protocolo por lista blanca, dominio base y puerto de la
 * configuración. Así un link del mail funciona en dev (http, :3000) igual que
 * en producción (https, sin puerto), que es lo que el spec escribía como
 * `https://arandano.app/...` pensando en producción.
 *
 * Funciones puras sobre las piezas, y no `piezasDeOrigen()` adentro: esa lee
 * `next/headers`, y estas se usan desde código que se testea sin request.
 */

/** La dirección del negocio tal como se le muestra a una persona: `flor.arandano.app`. */
export function direccionDelNegocio(subdominio: string, piezas: PiezasDeOrigen): string {
  return `${subdominio}.${piezas.dominioBase}`
}

/** El link del mail: una página del ÁPEX, que muestra el negocio y confirma por POST. */
export function linkDeConfirmacion(token: string, piezas: PiezasDeOrigen): string {
  const { protocolo, dominioBase, puerto } = piezas
  return `${protocolo}://${dominioBase}${puerto}/registro/confirmar?token=${encodeURIComponent(token)}`
}

/** El login del local. La precarga del mail y el `siguiente` los agrega quien redirige. */
export function linkDeLogin(subdominio: string, piezas: PiezasDeOrigen): string {
  const { protocolo, dominioBase, puerto } = piezas
  return `${protocolo}://${subdominio}.${dominioBase}${puerto}/login`
}

/**
 * Adónde manda la confirmación: el login del local con el mail precargado y,
 * si eligió plan, `siguiente=/suscripcion?plan=<id>` (spec, *Al confirmar*;
 * `/login` sólo acepta ese valor, ver `siguienteSeguro` en lib/auth/destino.ts).
 *
 * `URLSearchParams` y no concatenar: el `siguiente` lleva su propio `?` y `=`,
 * y un mail puede traer `+`, que sin codificar el login leería como espacio.
 */
export function linkDeEntrada(
  subdominio: string,
  piezas: PiezasDeOrigen,
  precarga: { email?: string; planId?: string | null },
): string {
  const params = new URLSearchParams()
  if (precarga.email) params.set('email', precarga.email)
  if (precarga.planId) params.set('siguiente', `/suscripcion?plan=${precarga.planId}`)
  const query = params.toString()
  return query ? `${linkDeLogin(subdominio, piezas)}?${query}` : linkDeLogin(subdominio, piezas)
}
