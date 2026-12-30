import { pool } from '@/lib/db'
import { DIAS_DE_TRIAL } from '@/lib/suscripcion/acceso'
import { validarSubdominio } from '@/lib/tenant/subdominio'
import { hashDelToken } from './token'

/**
 * Lo que pasa con el link del mail (spec, *Al confirmar*). Dos funciones
 * porque la página son dos pasos: el GET muestra (`estadoDelToken`, que no
 * toca nada — los escáneres de links del correo abren el GET antes que la
 * persona) y el POST confirma (`confirmar`).
 *
 * Los casos esperados son resultados, no excepciones (spec, *Errores*). Un
 * token vacío no llega a la base: las funciones lo rechazan con excepción
 * —es un bug de quien llama—, pero acá viene de una URL que cualquiera puede
 * escribir, así que es un caso esperado: `inexistente`.
 */

export type ResultadoConfirmacion =
  /** Negocio creado. `email` y `planId` son para el redirect al login. */
  | { resultado: 'ok'; subdominio: string; email: string; planId: string | null }
  /** Segundo click: al login del local igual. El mail ya se borró de la fila. */
  | { resultado: 'ya_confirmado'; subdominio: string; planId: string | null }
  /** Otro local confirmó antes con ese subdominio. El pendiente queda intacto:
   *  se reintenta con `confirmar(token, otro)` y confirma en el acto. */
  | { resultado: 'subdominio_tomado'; subdominio: string }
  /** El subdominio nuevo no cumple el formato o está reservado. `motivo` sólo
   *  cuando lo detectó `validarSubdominio` (siempre, salvo que la lista de la
   *  base y la de la app diverjan). */
  | { resultado: 'subdominio_invalido'; motivo?: string }
  | { resultado: 'vencido' }
  | { resultado: 'inexistente' }

/**
 * Crea el negocio. `subdominioNuevo` sólo para el caso "alguien tomó *x*
 * mientras tanto"; sin él, el que se eligió en el formulario. Los días de
 * prueba salen de `DIAS_DE_TRIAL`: una sola fuente, igual que crear-tenant.mts.
 */
export async function confirmar(token: string, subdominioNuevo?: string | null): Promise<ResultadoConfirmacion> {
  if (!token.trim()) return { resultado: 'inexistente' }

  // Se valida también acá —la base lo vuelve a validar, y es la que manda—
  // para devolverle a la pantalla un motivo legible.
  if (subdominioNuevo != null) {
    const v = validarSubdominio(subdominioNuevo)
    if (!v.ok) return { resultado: 'subdominio_invalido', motivo: v.motivo }
  }

  const { rows } = await pool.query<{
    resultado: ResultadoConfirmacion['resultado']
    subdominio: string | null
    email: string | null
    plan_id: string | null
  }>('SELECT resultado, subdominio, email, plan_id FROM confirmar_registro($1, $2, $3)', [
    hashDelToken(token),
    subdominioNuevo ?? null,
    DIAS_DE_TRIAL,
  ])
  const f = rows[0]

  switch (f.resultado) {
    case 'ok':
      return { resultado: 'ok', subdominio: f.subdominio!, email: f.email!, planId: f.plan_id }
    case 'ya_confirmado':
      return { resultado: 'ya_confirmado', subdominio: f.subdominio!, planId: f.plan_id }
    case 'subdominio_tomado':
      return { resultado: 'subdominio_tomado', subdominio: f.subdominio! }
    case 'subdominio_invalido':
      return { resultado: 'subdominio_invalido' }
    case 'vencido':
      return { resultado: 'vencido' }
    case 'inexistente':
      return { resultado: 'inexistente' }
    default:
      // Un resultado que este archivo no conoce es una función y una app
      // desincronizadas: un 500 de verdad, no un caso que adivinar.
      throw new Error(`confirmar_registro devolvió un resultado desconocido: ${String(f.resultado)}`)
  }
}

export type EstadoDelToken =
  | { estado: 'pendiente'; nombreNegocio: string; subdominio: string }
  | { estado: 'confirmado'; subdominio: string }
  | { estado: 'vencido' }
  | { estado: 'inexistente' }

/** Qué hay detrás del token, sin tocar nada: para el GET de la página. */
export async function estadoDelToken(token: string): Promise<EstadoDelToken> {
  if (!token.trim()) return { estado: 'inexistente' }
  const { rows } = await pool.query<{ estado: EstadoDelToken['estado']; nombre_negocio: string | null; subdominio: string | null }>(
    'SELECT estado, nombre_negocio, subdominio FROM registro_por_token($1)',
    [hashDelToken(token)],
  )
  const f = rows[0]
  switch (f.estado) {
    case 'pendiente':
      return { estado: 'pendiente', nombreNegocio: f.nombre_negocio!, subdominio: f.subdominio! }
    case 'confirmado':
      return { estado: 'confirmado', subdominio: f.subdominio! }
    case 'vencido':
      return { estado: 'vencido' }
    case 'inexistente':
      return { estado: 'inexistente' }
    default:
      throw new Error(`registro_por_token devolvió un estado desconocido: ${String(f.estado)}`)
  }
}
