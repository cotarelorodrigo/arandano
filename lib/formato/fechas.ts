/**
 * Las primitivas de fecha del producto, ancladas a Buenos Aires.
 *
 * Vivían como funciones privadas de app/(app)/ventas/page.tsx. Salieron acá
 * cuando el dashboard se volvió su segundo consumidor: el huso es la clase de
 * detalle que, copiado, se arregla en un archivo y se queda roto en el otro —
 * el servidor está en Ashburn, así que un `new Date()` a las 22:00 de Buenos
 * Aires ya es el día siguiente en UTC.
 */

/**
 * El día de hoy en Buenos Aires, como `YYYY-MM-DD`.
 *
 * El servidor está en Ashburn: `new Date()` a las 22:00 de Buenos Aires ya es
 * el día siguiente en UTC, así que "las ventas de hoy" mostraría las de mañana
 * y ninguna de las de la tarde. El huso va declarado, igual que en
 * `formatearFecha`.
 */
export function hoyEnArgentina(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
  }).format(new Date())
}

/**
 * El día CALENDARIO de Buenos Aires en que cae un instante, como `YYYY-MM-DD`.
 *
 * Es `hoyEnArgentina` para cualquier instante y no sólo para `new Date()`: la
 * pregunta "¿esto es de hoy?" compara dos de éstos, y los dos tienen que salir
 * del mismo huso declarado.
 */
export function diaEnArgentina(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
  }).format(d)
}

/**
 * Si `fecha` cae el mismo día de Buenos Aires que `ahora`.
 *
 * Es la regla que decide si la cotización del dólar del local se puede usar
 * sola (docs/superpowers/specs/2026-10-18-cotizacion-del-dolar-design.md): una
 * de hoy precarga el cobro; una de ayer se muestra con su fecha y nada más.
 *
 * **Por día calendario y no "las últimas 24 horas"**: el dueño piensa el dólar
 * como "el de hoy", y una carga de las 9 de la mañana de ayer tiene que dejar
 * de valer a la medianoche, no a las 9 de hoy. Y **en hora argentina**, no la
 * del servidor: Ashburn ya es mañana desde las 21 de Buenos Aires (UTC-3 contra
 * UTC-5/-4), así que comparar en el huso del servidor daría por vieja la
 * cotización que el dueño cargó a las 22.
 *
 * `ahora` es parámetro y no `new Date()` adentro, por lo mismo que
 * `actualizadoHace`: el borde de medianoche se prueba sin mockear el reloj.
 * No importa nada: la usan componentes `'use client'` (el cobro decide en el
 * navegador, en el momento del cambio, si precarga).
 */
export function esDeHoy(fecha: Date, ahora: Date): boolean {
  return diaEnArgentina(fecha) === diaEnArgentina(ahora)
}

/** `YYYY-MM-DD` al instante en que ese día empieza en Buenos Aires (UTC-3). */
export function inicioDelDia(fecha: string): Date {
  return new Date(`${fecha}T00:00:00-03:00`)
}

export const ES_FECHA = /^\d{4}-\d{2}-\d{2}$/

/**
 * La fecha del query string, o hoy.
 *
 * Chequea el `Date` construido y no sólo la forma de los dígitos: `2026-13-45`
 * pasa cualquier regex de `\d{4}-\d{2}-\d{2}` y después da un `Invalid Date`
 * que Prisma rechaza sin que nadie lo atrape — un 500 servido desde algo que
 * alguien tipeó en la barra de direcciones. Es el mismo criterio que el clamp
 * de `?p`: lo malformado cae al default, no explota.
 */
export function fechaOhoy(valor: string | undefined, hoy: string): string {
  if (!valor || !ES_FECHA.test(valor)) return hoy
  return Number.isNaN(inicioDelDia(valor).getTime()) ? hoy : valor
}

/**
 * `YYYY-MM-DD` → "13 de agosto de 2026".
 *
 * Con el huso declarado, por lo mismo que `hoyEnArgentina`: sin él, el
 * `Date` de medianoche argentina se formatea en UTC y muestra el día anterior.
 */
export function fechaLarga(iso: string): string {
  return new Intl.DateTimeFormat('es-AR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'America/Argentina/Buenos_Aires',
  }).format(inicioDelDia(iso))
}

/**
 * `YYYY-MM-DD` más/menos `dias` días de calendario.
 *
 * A medianoche UTC y no con `inicioDelDia` (que ancla a Buenos Aires): acá lo
 * único que importa son los componentes de la fecha, no el instante, así que
 * cualquier huso fijo sirve con tal de no cruzar un cambio de horario de
 * verano que Argentina no tiene. Usar un huso real metería esa complejidad de
 * vuelta sin necesidad.
 */
export function sumarDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + dias)
  return d.toISOString().slice(0, 10)
}

/** El primer día del mes de `iso`, mismo criterio que sumarDias. */
export function primerDiaDelMes(iso: string): string {
  return `${iso.slice(0, 7)}-01`
}

/** El primer día del año de `iso`, mismo criterio que primerDiaDelMes. */
export function primerDiaDelAnio(iso: string): string {
  return `${iso.slice(0, 4)}-01-01`
}

/**
 * `YYYY-MM-DD` → "viernes 25/12": el día de la semana y `DD/MM`, para el
 * asunto del resumen diario.
 *
 * El día de la semana sale de `Intl` con el huso declarado (por lo mismo que
 * `fechaLarga`: sin él, la medianoche argentina cae en el día anterior en UTC).
 * El `DD/MM` se corta del propio ISO y no del `Date`, así no depende del huso
 * ni del locale para el cero a la izquierda.
 */
export function diaDeLaSemanaYFecha(iso: string): string {
  const diaSemana = new Intl.DateTimeFormat('es-AR', {
    weekday: 'long',
    timeZone: 'America/Argentina/Buenos_Aires',
  }).format(inicioDelDia(iso))
  return `${diaSemana} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`
}

/**
 * El día de Buenos Aires que `ahora` deja cerrado, o `null` si todavía no hay
 * ninguno para resumir.
 *
 * El resumen sale a las 21:00 con un timer `Persistent=true`: si el servidor
 * estaba apagado a esa hora, systemd corre la tarea apenas vuelve, que puede
 * ser de madrugada. Por eso no alcanza con "hoy": entre las 21:00 y las 05:59
 * el día que cerró es el que empezó antes de ese tramo, y de 06:00 a 20:59 no
 * cerró ninguno — una corrida en ese rango no tiene nada que mandar (ver spec
 * "El script y el timer").
 *
 * Restar 6 horas alcanza para las dos ramas: 21:00 → 15:00 del mismo día, y
 * 05:59 → 23:59 del día anterior. Argentina no tiene horario de verano, así
 * que 6 horas fijas son siempre 6 horas de reloj.
 *
 * `ahora` es parámetro, por lo mismo que `esDeHoy`: los bordes se prueban sin
 * mockear el reloj.
 */
export function diaCerrado(ahora: Date): string | null {
  const hora = Number(
    new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      hourCycle: 'h23',
      timeZone: 'America/Argentina/Buenos_Aires',
    }).format(ahora),
  )
  if (hora >= 6 && hora < 21) return null
  return diaEnArgentina(new Date(ahora.getTime() - 6 * 60 * 60 * 1000))
}
