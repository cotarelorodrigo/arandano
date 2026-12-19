import type { RolUsuario } from './sesion'

/**
 * Dónde aterriza una sesión recién abierta.
 *
 * **Una sola función para los TRES lugares que redirigen** —el `/` de un
 * tenant con sesión, el final del server action de login, y `/login` cuando
 * quien lo abre YA tiene sesión (favorito, botón Atrás, "Entrar a mi local"
 * del ápex)—, y no un literal repetido en cada uno. Este repo ya pagó el
 * peaje de una regla escrita más de una vez, más de una vez: el merge del
 * ciclo móvil dejó una de las dos copias de "Anular orden" atada al permiso
 * equivocado, el ciclo del dashboard tuvo que rulear el mismo fallback de
 * moneda en /ventas y otra vez, ocho tasks después, en /dashboard — y el
 * primer borrador de ESTE archivo contaba "dos lugares" y se olvidó del
 * tercero (`app/login/page.tsx`), en un ciclo cuyo tema es exactamente ése.
 * Redirects que pueden discrepar son ese mismo defecto esperando, sin
 * importar cuántos haya.
 *
 * El dueño abre en el tablero y quien atiende el mostrador en el punto de
 * venta: cada uno donde trabaja. Un empleado sigue llegando a /dashboard por
 * el sidebar —no es una restricción de acceso, es dónde aterriza—, y esa es la
 * diferencia con `exigirDuenio()` (lib/auth/sesion.ts), que sí cierra una
 * pantalla.
 *
 * Salvo que el plan del local no tenga `reportes`: ahí el tablero es una
 * pantalla con candado, y abrir ahí sería recibir al dueño con un "no tenés
 * esto" cada mañana. Lo bloqueado se ve —sigue en el sidebar, con su
 * candado— pero no es la puerta de entrada (spec 2026-12-03 de funciones por
 * plan, decisión 4). Por eso el segundo argumento: `tiene('reportes')` de
 * `funcionesDelRequest`, que para un exento es siempre `true` y no consulta.
 */
export function destinoAlEntrar(rol: RolUsuario, tieneReportes: boolean): string {
  return rol === 'DUENO' && tieneReportes ? '/dashboard' : '/vender'
}

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
const SIGUIENTE_VALIDO = // Sin flag `i`: las rutas de Next distinguen mayúsculas (/SUSCRIPCION es 404).
new RegExp(`^/suscripcion(\\?plan=${UUID})?$`)

/**
 * El `siguiente` de `/login?siguiente=…`, o `null` si no es uno de los dos
 * únicos valores que el registro público genera: exactamente `/suscripcion` o
 * `/suscripcion?plan=<uuid>`.
 *
 * **Una lista cerrada y no "un path que empiece con /"**: `siguiente` llega por
 * la URL, o sea que lo controla quien arma el link, y un redirect a un valor
 * libre es un open redirect (`//evil.com`, `https://…`, `/\evil.com`) o un
 * salto a una pantalla que el flujo nunca previó (`/suscripcion/../x`). Con
 * una expresión anclada que sólo deja pasar los dos literales, no hay nada que
 * normalizar ni escapar: lo que no calza se ignora y manda `destinoAlEntrar`.
 *
 * Se aplica en el servidor (page y server action), no sólo al armar el form:
 * el campo oculto lo puede escribir cualquiera.
 */
export function siguienteSeguro(valor: unknown): string | null {
  return typeof valor === 'string' && SIGUIENTE_VALIDO.test(valor) ? valor : null
}

/**
 * Adónde va una sesión recién abierta cuando además puede traer un
 * `siguiente`. Una sola función para los dos lugares que lo honran (el server
 * action de login y `/login` con sesión), por la misma razón que
 * `destinoAlEntrar`.
 *
 * **`siguiente` sólo vale para el dueño.** `/suscripcion` es del dueño
 * (`exigirDuenioParaSuscripcion`): a un empleado lo rebotaría, así que
 * mandarlo ahí sería dejarlo en una pantalla de error por un link ajeno. Para
 * él manda el destino de siempre. El dueño, en cambio, sí pasa por encima de
 * `reportes`: va a suscribirse, que es justo a lo que venía. La suspensión
 * manual no entra en la cuenta —corta el login antes de llegar acá— y la
 * suspensión por falta de pago tampoco discrepa: /suscripcion es la única
 * pantalla que ese dueño puede abrir.
 */
export function destinoConSiguiente(
  rol: RolUsuario,
  tieneReportes: boolean,
  siguiente: unknown,
): string {
  const seguro = rol === 'DUENO' ? siguienteSeguro(siguiente) : null
  return seguro ?? destinoAlEntrar(rol, tieneReportes)
}
