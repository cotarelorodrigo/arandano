import { pool } from '@/lib/db'
import { validarSubdominio } from '@/lib/tenant/subdominio'

/**
 * ¿Se puede usar esta dirección? Lo que la pantalla de registro muestra en
 * vivo mientras se tipea (spec 2026-12-19, *La pantalla de registro*).
 *
 * Primero el formato (`validarSubdominio`, la misma regla que el alta), y sólo
 * si pasa se pregunta a la base por `subdominio_disponible`, que contesta lo
 * mismo que visitar la URL y nada más: si existe un local con esa dirección.
 * No toca scrypt, ni Knock, ni ningún dato de una persona — por eso la action
 * que lo expone no pasa por el freno del registro (gastarle cupo a cada tecla
 * dejaría a la persona sin registro antes de terminar de escribir).
 *
 * "Disponible" es una foto, no una reserva: los pendientes no reservan y el
 * primero que confirma gana (`confirmar_registro` devuelve `subdominio_tomado`
 * si alguien se adelantó).
 */
export type Disponibilidad =
  | { estado: 'disponible' }
  | { estado: 'tomado' }
  | { estado: 'invalido'; motivo: string }

export async function disponibilidadDeSubdominio(subdominio: string): Promise<Disponibilidad> {
  const formato = validarSubdominio(subdominio)
  if (!formato.ok) return { estado: 'invalido', motivo: formato.motivo }

  const { rows } = await pool.query<{ libre: boolean }>('SELECT subdominio_disponible($1) AS libre', [subdominio])
  return rows[0].libre ? { estado: 'disponible' } : { estado: 'tomado' }
}
