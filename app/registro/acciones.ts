'use server'

import { headers } from 'next/headers'
import { registrar, type CampoRegistro } from '@/lib/registro/registrar'
import { reenviar } from '@/lib/registro/reenviar'
import { claveDeRegistro, conFreno } from '@/lib/registro/limite'
import { disponibilidadDeSubdominio, type Disponibilidad } from '@/lib/registro/disponibilidad'

/**
 * Lo que la pantalla muestra después de cada envío del formulario.
 *
 * - `formulario`: se queda en el formulario, con el error (y el campo, si es
 *   de uno) o sin nada.
 * - `enviado`: "Revisá tu mail". IGUAL para un mail nuevo, uno que ya es dueño
 *   de un local y un bot que completó el honeypot (spec 2026-12-19, *Después
 *   de mandar*): lleva sólo el mail que la persona tipeó, nunca nada que haya
 *   salido de la base.
 * - `sin-envio`: el pendiente quedó guardado pero Knock no mandó el mail. La
 *   pantalla ofrece "Probá de nuevo", que pasa por `reenviarConfirmacion`
 *   (spec, *Errores*). No delata nada: `registrar` devuelve este mismo error
 *   para un mail nuevo y para uno con negocio, porque los dos casos mandan un
 *   mail y los dos pueden fallar.
 */
export type EstadoRegistro =
  | { fase: 'formulario'; error: string | null; campo: CampoRegistro | null }
  | { fase: 'enviado'; email: string }
  | { fase: 'sin-envio'; email: string; error: string }

export type ResultadoReenvio = { ok: true } | { ok: false; error: string }

/** El campo que un bot completa y una persona no ve. Mismo nombre que el de la
 *  landing (app/sitio/acciones.ts): parece de un formulario real a propósito. */
const HONEYPOT = 'sitio-web'

/** Sin recortar: la clave no se recorta nunca (ver `registrar`). El resto sí lo
 *  recorta `registrar`, salvo el subdominio, que se valida tal cual llega. */
function campo(datos: FormData, nombre: string): string {
  const v = datos.get(nombre)
  return typeof v === 'string' ? v : ''
}

/**
 * El alta desde el formulario de /registro.
 *
 * Orden: honeypot, después el alta adentro del freno. El honeypot va antes que
 * todo para que un bot no gaste cupo de la IP ni llegue a la base; su
 * respuesta es la del alta buena, porque un bot que recibe un error aprende a
 * esquivarlo (mismo criterio que `enviarLead`).
 *
 * El freno lo maneja `conFreno` (lib/registro/limite.ts): toma el cupo antes y
 * lo devuelve si el alta no terminó bien, así una validación o un mail que no
 * salió no le cuestan un intento a la persona.
 */
export async function registrarse(_estado: EstadoRegistro, datos: FormData): Promise<EstadoRegistro> {
  // El mail que se muestra es el tipeado, sin los espacios de alrededor (que no
  // se ven) pero con sus mayúsculas: es "el que escribiste", no el normalizado.
  const email = campo(datos, 'email').trim()

  if (campo(datos, HONEYPOT).trim()) return { fase: 'enviado', email }

  const planId = campo(datos, 'planId')
  const resultado = await conFreno(claveDeRegistro(await headers()), () =>
    registrar({
      nombreNegocio: campo(datos, 'nombreNegocio'),
      subdominio: campo(datos, 'subdominio'),
      rubro: campo(datos, 'rubro'),
      duenioNombre: campo(datos, 'duenioNombre'),
      email,
      clave: campo(datos, 'clave'),
      // Vacío = "Probar 7 días gratis". Cualquier otra cosa la valida
      // `registrar` contra los planes activos.
      planId: planId === '' ? null : planId,
    }),
  )

  if (resultado.ok) return { fase: 'enviado', email }
  if (resultado.motivo === 'envio') return { fase: 'sin-envio', email, error: resultado.error }
  if (resultado.motivo === 'validacion') return { fase: 'formulario', error: resultado.error, campo: resultado.campo }
  return { fase: 'formulario', error: resultado.error, campo: null }
}

/**
 * "¿No te llegó? Reenviar", y el "Probá de nuevo" de cuando el mail no salió.
 *
 * Recibe SÓLO el mail y responde `{ ok: true }` para cualquier mail válido
 * —con pendiente, con negocio o desconocido—, que es lo que garantiza
 * `reenviar`. Lo único que puede dar otra cosa es el freno (que depende de la
 * IP, no del mail) y un mail mal formado (que no depende de la base).
 * Cuenta contra el mismo cupo que el alta: también manda un mail.
 */
export async function reenviarConfirmacion(email: string): Promise<ResultadoReenvio> {
  // Una server action es un endpoint público: el tipo del parámetro no lo
  // garantiza nadie del otro lado.
  const texto = typeof email === 'string' ? email : ''
  const resultado = await conFreno(claveDeRegistro(await headers()), () => reenviar(texto))
  return resultado.ok ? { ok: true } : { ok: false, error: resultado.error }
}

/**
 * El chequeo en vivo de la dirección (con debounce desde el formulario).
 *
 * Sin freno a propósito: contesta sólo "¿existe un local con esta dirección?",
 * que es público —es visitar la URL—, y no toca scrypt ni Knock (ver
 * `disponibilidadDeSubdominio`). El alta igual vuelve a validar todo: esto es
 * una ayuda para elegir, no una garantía.
 */
export async function comprobarSubdominio(subdominio: string): Promise<Disponibilidad> {
  return disponibilidadDeSubdominio(typeof subdominio === 'string' ? subdominio : '')
}
