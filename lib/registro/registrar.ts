import { piezasDeOrigen, type PiezasDeOrigen } from '@/lib/auth/origen'
import { avisos as avisosPorDefecto, type PuertoAvisos } from '@/lib/avisos'
import { pool, prisma } from '@/lib/db'
import { validarSubdominio } from '@/lib/tenant/subdominio'
import { hashearClave, largosDeClave } from './clave'
import { disponibilidadDeSubdominio } from './disponibilidad'
import { MENSAJE_ENVIO, mandarConfirmacion, mandarYaTenesNegocio } from './mails'
import { RUBROS, esRubro } from './rubros'
import { generarToken } from './token'

/**
 * El alta pendiente (spec 2026-12-19, *El flujo* y *Después de mandar*):
 * valida el formulario, guarda el pendiente por `registrar_pendiente` y manda
 * el mail. El negocio NO existe hasta que la persona confirma (`confirmar.ts`).
 *
 * **Anti-enumeración — la regla que manda en este archivo.** La respuesta es
 * `{ ok: true }` tanto para un mail nuevo como para uno que ya es dueño de un
 * local, y una falla de Knock da el mismo error en los dos casos. El
 * subdominio del local existente que devuelve la función va SÓLO a los datos
 * del mail de "ya tenés un negocio": nunca al valor de retorno, a un log ni a
 * un mensaje de error. `lib/registro/registro.test.ts` compara las dos
 * respuestas con `toEqual` y busca el subdominio en lo que se loguea.
 *
 * El freno por IP no está acá: va por fuera, con `conFreno` (`limite.ts`), para
 * que esto no lea el request y se pueda testear contra la base sin armar uno.
 */

export type EntradaRegistro = {
  nombreNegocio: string
  subdominio: string
  /** Clave de `RUBROS`. Llega como string porque viene de un formulario. */
  rubro: string
  duenioNombre: string
  email: string
  clave: string
  /** null = probar gratis. */
  planId: string | null
}

export type CampoRegistro = keyof EntradaRegistro

export type ResultadoRegistro =
  | { ok: true }
  | { ok: false; motivo: 'validacion'; campo: CampoRegistro; error: string }
  | { ok: false; motivo: 'envio'; error: string }

export type DependenciasRegistro = {
  /** El puerto de avisos; por defecto, Knock. Los tests pasan `avisosFalso()`. */
  avisos?: PuertoAvisos
  /** Con qué piezas se arman los links; por defecto las del request
   *  (`piezasDeOrigen`), que sólo existen adentro de uno. */
  origen?: PiezasDeOrigen
}

/** Un nombre de negocio o de persona; el techo es para que el formulario no
 *  sirva para guardar un texto arbitrario. Cien alcanza para cualquier razón
 *  social. */
export const LARGO_MAXIMO_NOMBRE = 100

/** El largo máximo de una dirección de mail (RFC 5321). */
const LARGO_MAXIMO_EMAIL = 254

/**
 * "Mail con arroba": algo, arroba, algo, sin espacios. No más que eso a
 * propósito — la única validación real de un mail es que llegue el link, que
 * es justo lo que hace este flujo.
 */
const FORMA_DE_EMAIL = /^[^\s@]+@[^\s@]+$/

const FORMA_DE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Mail normalizado como se guarda: sin espacios alrededor y en minúsculas
 *  (ver el comentario de `scripts/crear-tenant.mts`). */
export function normalizarEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function emailValido(email: string): boolean {
  return email.length <= LARGO_MAXIMO_EMAIL && FORMA_DE_EMAIL.test(email)
}

type Valido = {
  nombreNegocio: string
  subdominio: string
  modulos: readonly string[]
  duenioNombre: string
  email: string
  clave: string
  planId: string | null
}

function invalido(campo: CampoRegistro, error: string): ResultadoRegistro {
  return { ok: false, motivo: 'validacion', campo, error }
}

async function validar(e: EntradaRegistro): Promise<{ ok: true; valido: Valido } | ResultadoRegistro> {
  const nombreNegocio = e.nombreNegocio.trim()
  if (!nombreNegocio) return invalido('nombreNegocio', 'Poné el nombre de tu negocio.')
  if (nombreNegocio.length > LARGO_MAXIMO_NOMBRE) {
    return invalido('nombreNegocio', `El nombre puede tener hasta ${LARGO_MAXIMO_NOMBRE} caracteres.`)
  }

  // Sin normalizar: lo que se valida es lo que se va a crear. La sugerencia
  // (`sugerirSubdominio`) ya llega normalizada al formulario.
  const sub = validarSubdominio(e.subdominio)
  if (!sub.ok) return invalido('subdominio', `La dirección ${sub.motivo}.`)
  // Una dirección que ya es de un local se rechaza acá, con el campo marcado,
  // y no al confirmar: si no, la persona se enteraría recién después de ir al
  // mail y volver ("Alguien tomó x mientras tanto", que es para la carrera
  // real entre dos pendientes). No delata nada: es lo mismo que visitar la URL
  // o que el chequeo en vivo del formulario, y no depende del mail tipeado,
  // así que no toca la regla de anti-enumeración de arriba.
  if ((await disponibilidadDeSubdominio(e.subdominio)).estado === 'tomado') {
    return invalido('subdominio', 'Esa dirección ya está tomada. Elegí otra.')
  }

  if (!esRubro(e.rubro)) return invalido('rubro', 'Elegí el rubro de tu negocio.')

  const duenioNombre = e.duenioNombre.trim()
  if (!duenioNombre) return invalido('duenioNombre', 'Poné tu nombre.')
  if (duenioNombre.length > LARGO_MAXIMO_NOMBRE) {
    return invalido('duenioNombre', `Tu nombre puede tener hasta ${LARGO_MAXIMO_NOMBRE} caracteres.`)
  }

  const email = normalizarEmail(e.email)
  if (!emailValido(email)) return invalido('email', 'Revisá el mail: no parece una dirección válida.')

  // La clave NO se recorta: un espacio al final es parte de la clave que la
  // persona eligió, y el login tampoco lo recorta.
  const { minimo, maximo } = await largosDeClave()
  if (e.clave.length < minimo) return invalido('clave', `La contraseña necesita al menos ${minimo} caracteres.`)
  if (e.clave.length > maximo) return invalido('clave', `La contraseña puede tener hasta ${maximo} caracteres.`)

  let planId: string | null = null
  if (e.planId !== null) {
    // La forma se mira antes de ir a la base: un id que no es uuid haría
    // tirar a Postgres, y eso es un 500 por un campo de formulario.
    const existe =
      FORMA_DE_UUID.test(e.planId) &&
      (await prisma.planComercial.findFirst({ where: { id: e.planId, activo: true }, select: { id: true } }))
    if (!existe) return invalido('planId', 'Ese plan no está disponible. Elegí otro.')
    planId = e.planId
  }

  return {
    ok: true,
    valido: {
      nombreNegocio,
      subdominio: e.subdominio,
      modulos: RUBROS[e.rubro].modulos,
      duenioNombre,
      email,
      clave: e.clave,
      planId,
    },
  }
}

export async function registrar(
  entrada: EntradaRegistro,
  deps: DependenciasRegistro = {},
): Promise<ResultadoRegistro> {
  const validacion = await validar(entrada)
  if (!('valido' in validacion)) return validacion
  const v = validacion.valido

  const avisos = deps.avisos ?? avisosPorDefecto()
  const piezas = deps.origen ?? (await piezasDeOrigen())

  const { token, tokenHash } = generarToken()
  const passwordHash = await hashearClave(v.clave)

  const { rows } = await pool.query<{ id: string | null; ya_tiene_negocio: boolean; subdominio_existente: string | null }>(
    'SELECT id, ya_tiene_negocio, subdominio_existente FROM registrar_pendiente($1, $2, $3, $4::modulo[], $5, $6, $7, $8)',
    [tokenHash, v.nombreNegocio, v.subdominio, v.modulos, v.duenioNombre, v.email, passwordHash, v.planId],
  )
  const fila = rows[0]

  // Los `!` son el contrato de la función: con ya_tiene_negocio viene el
  // subdominio y no el id; sin él, el id y no el subdominio.
  const salio = fila.ya_tiene_negocio
    ? await mandarYaTenesNegocio(avisos, piezas, { email: v.email, subdominio: fila.subdominio_existente! })
      : await mandarConfirmacion(avisos, piezas, {
          pendienteId: fila.id!,
          email: v.email,
          nombreNegocio: v.nombreNegocio,
          subdominio: v.subdominio,
          token,
        })

  // Si el mail no salió, el pendiente queda guardado a propósito: el
  // "Probá de nuevo" de la pantalla pasa por `reenviar`, que rota el token y
  // manda el mail con los datos que ya están (spec, *Errores*).
  return salio ? { ok: true } : { ok: false, motivo: 'envio', error: MENSAJE_ENVIO }
}
