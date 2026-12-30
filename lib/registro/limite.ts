import { claveDeIp, crearFreno } from '@/lib/freno/ventana'

/**
 * El freno del registro público (spec 2026-12-19, *Freno y abuso*): 5 por
 * hora por IP, en un cubo propio —no el de la landing—, con el mecanismo de
 * `lib/freno/ventana.ts`. Registrarse y reenviar cuentan contra el MISMO cubo:
 * reenviar también manda un mail, que es lo que se está frenando.
 *
 * **Por qué el freno vive acá y no adentro de `registrar()`**: la IP sale de
 * los headers del request, y `registrar`/`reenviar` no leen el request — así
 * se testean contra la base sin armar uno. La server action hace
 * `conFreno(claveDeRegistro(await headers()), () => registrar(...))`, y
 * `conFreno` es el único lugar que sabe cuándo se toma y cuándo se devuelve
 * el cupo.
 */
export const MAXIMO_REGISTROS_POR_HORA = 5

const freno = crearFreno({ maximo: MAXIMO_REGISTROS_POR_HORA, ventanaMs: 60 * 60 * 1000 })

export type ResultadoFrenado = { ok: false; motivo: 'freno'; error: string }

export const MENSAJE_FRENO =
  'Recibimos varios intentos desde tu conexión. Probá de nuevo en un rato, o escribinos por WhatsApp.'

export function claveDeRegistro(cabeceras: Headers): string {
  return claveDeIp(cabeceras)
}

export function registroBloqueado(clave: string, ahora: number = Date.now()): boolean {
  return freno.bloqueado(clave, ahora)
}

/**
 * Corre `operacion` si la IP tiene cupo. El cupo se toma ANTES (ver
 * `Freno.registrar`) y se devuelve si la operación no terminó bien: un
 * resultado `ok: false` —validación o mail que no salió (spec, *Errores*: "se
 * revierte el freno")— o una excepción, que se relanza. Así el freno cuenta
 * mails que salieron, no intentos: una persona con un typo en la clave o con
 * Knock caído no se queda sin registro.
 *
 * Que una validación no gaste cupo deja que un bot mande formularios inválidos
 * sin freno; cuesta poco, porque un formulario inválido no escribe nada, no
 * llega a scrypt ni a Knock, y a la base va como mucho con dos lecturas
 * baratas: `subdominio_disponible` (lo mismo que el chequeo en vivo, que
 * tampoco tiene freno) y el plan elegido en `planes_comerciales`.
 */
export async function conFreno<T extends { ok: boolean }>(
  clave: string,
  operacion: () => Promise<T>,
  ahora: number = Date.now(),
): Promise<T | ResultadoFrenado> {
  if (freno.bloqueado(clave, ahora)) return { ok: false, motivo: 'freno', error: MENSAJE_FRENO }
  freno.registrar(clave, ahora)
  let resultado: T
  try {
    resultado = await operacion()
  } catch (error) {
    freno.revertir(clave, ahora)
    throw error
  }
  if (!resultado.ok) freno.revertir(clave, ahora)
  return resultado
}
