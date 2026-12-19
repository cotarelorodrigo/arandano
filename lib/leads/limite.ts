import { claveDeIp, crearFreno } from '@/lib/freno/ventana'

/**
 * El freno del formulario de la landing: 5 envíos exitosos por hora por IP.
 *
 * El mecanismo (contador en memoria, por qué se reserva antes y se revierte
 * después, de dónde sale la IP) vive en `lib/freno/ventana.ts`, compartido con
 * el freno del registro público, que tiene su propio cubo. Este archivo
 * conserva la API que ya usaba `app/sitio/acciones.ts`.
 */
export const MAXIMO_POR_VENTANA = 5

const freno = crearFreno({ maximo: MAXIMO_POR_VENTANA, ventanaMs: 60 * 60 * 1000 })

export function claveDeEnvio(cabeceras: Headers): string {
  return claveDeIp(cabeceras)
}

export function envioBloqueado(clave: string, ahora: number = Date.now()): boolean {
  return freno.bloqueado(clave, ahora)
}

/** Toma el cupo ANTES de guardar. Ver `Freno.registrar`. */
export function registrarEnvio(clave: string, ahora: number = Date.now()): void {
  freno.registrar(clave, ahora)
}

/** Devuelve el cupo cuando el alta no llegó a existir. Ver `Freno.revertir`. */
export function revertirEnvio(clave: string, ahora: number = Date.now()): void {
  freno.revertir(clave, ahora)
}
