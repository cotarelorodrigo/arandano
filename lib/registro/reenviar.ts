import { piezasDeOrigen } from '@/lib/auth/origen'
import { avisos as avisosPorDefecto } from '@/lib/avisos'
import { pool } from '@/lib/db'
import { mandarConfirmacion, mandarYaTenesNegocio } from './mails'
import {
  emailValido,
  normalizarEmail,
  type DependenciasRegistro,
  type ResultadoRegistro,
} from './registrar'
import { generarToken } from './token'

/**
 * "¿No te llegó? Reenviar" (spec, *Después de mandar*), y también el "Probá de
 * nuevo" cuando Knock falló en el alta. Recibe SÓLO el mail.
 *
 * Mismo contrato que `registrar`: la respuesta es idéntica para un mail con
 * pendiente vivo, uno que ya es dueño y uno que no existe — `{ ok: true }` en
 * los tres, aunque en el último no salga nada —, y el subdominio de un local
 * existente va sólo al mail. Cuenta contra el mismo freno que el alta
 * (`conFreno` en la server action).
 *
 * **Una falla de Knock también responde `{ ok: true }`**, a diferencia del
 * alta. En el alta las dos ramas mandan exactamente un mail, así que un
 * `ok: false` no distingue nada; acá el mail desconocido no manda ninguno y por
 * lo tanto nunca puede fallar, de modo que un `ok: false` delataría que el mail
 * es conocido. La falla igual queda en el log (con el id del pendiente), y la
 * pantalla ya dice que se reintente si el mail no llega.
 *
 * **Riesgo residual aceptado: el tiempo de respuesta.** Con un mail
 * desconocido no hay ida y vuelta a Knock, así que responde más rápido. No se
 * disimula (un sleep es adivinar la latencia de un tercero): sondear un mail
 * conocido le manda un mail real a su dueño, así que la sonda no es silenciosa,
 * y el freno de 5 por hora la acota. Ver el spec, *Freno y abuso*.
 */
export async function reenviar(email: string, deps: DependenciasRegistro = {}): Promise<ResultadoRegistro> {
  const normalizado = normalizarEmail(email)
  if (!emailValido(normalizado)) {
    return { ok: false, motivo: 'validacion', campo: 'email', error: 'Revisá el mail: no parece una dirección válida.' }
  }

  const avisos = deps.avisos ?? avisosPorDefecto()
  const piezas = deps.origen ?? (await piezasDeOrigen())

  // El token se genera siempre, aunque después no haya nada que rotar: la
  // función decide, y generarlo sólo en un caso sería trabajo distinto según
  // si el mail existe.
  const { token, tokenHash } = generarToken()
  const { rows } = await pool.query<{ accion: 'rotado' | 'ya_tiene_negocio' | 'nada'; id: string | null; subdominio: string | null }>(
    'SELECT accion, id, subdominio FROM reenviar_confirmacion($1, $2)',
    [normalizado, tokenHash],
  )
  const fila = rows[0]

  if (fila.accion === 'ya_tiene_negocio') {
    await mandarYaTenesNegocio(avisos, piezas, { email: normalizado, subdominio: fila.subdominio! })
  } else if (fila.accion === 'rotado') {
    // reenviar_confirmacion no devuelve el nombre del negocio, y el mail lo
    // lleva: se lee por el token recién rotado, con la misma función que usa
    // la página de confirmar. Si entre medio alguien confirmó, la fila ya no
    // tiene nombre; el link igual lleva al login, así que el mail sale con la
    // dirección en su lugar.
    const { rows: porToken } = await pool.query<{ nombre_negocio: string | null }>(
      'SELECT nombre_negocio FROM registro_por_token($1)',
      [tokenHash],
    )
    await mandarConfirmacion(avisos, piezas, {
      pendienteId: fila.id!,
      email: normalizado,
      nombreNegocio: porToken[0]?.nombre_negocio ?? fila.subdominio!,
      subdominio: fila.subdominio!,
      token,
    })
  }

  // Siempre ok, haya salido o no el mail: ver el comentario de arriba.
  return { ok: true }
}
