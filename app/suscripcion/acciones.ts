'use server'

import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import type { ClavePlan } from '@/generated/prisma/enums'
import { exigirDuenioParaSuscripcion, type Sesion } from '@/lib/auth/sesion'
import {
  cambiarPlan,
  darDeBaja as darDeBajaEnMp,
  suscribir as suscribirEnMp,
  type ErrorDeSuscripcion,
} from '@/lib/suscripcion/administrar'
import { configuracionMercadoPago } from '@/lib/suscripcion/configuracion'
import { suscripcionDelLocal } from '@/lib/suscripcion/consultar'
import { puertoMercadoPago } from '@/lib/suscripcion/mercadopago'
import type { PuertoMercadoPago } from '@/lib/suscripcion/puerto'

export type EstadoDeSuscripcion = { error: string | null; aviso: string | null }

// El valor inicial NO vive acá: este archivo es 'use server' y sólo puede
// exportar funciones async (test/use-server.test.ts). Vive en formularios.tsx.

const CLAVES: readonly ClavePlan[] = ['BASICO', 'NEGOCIO', 'PROFESIONAL']

const MENSAJES: Record<ErrorDeSuscripcion, string> = {
  MP_NO_CONFIGURADO: 'El cobro todavía no está disponible.',
  MP_FALLO: 'Mercado Pago no respondió. Probá de nuevo en unos minutos.',
  SIN_SUSCRIPCION: 'Este local no tiene una suscripción activa.',
  MAIL_INVALIDO: 'Revisá el mail: tiene que ser el de tu cuenta de Mercado Pago.',
}

const error = (mensaje: string): EstadoDeSuscripcion => ({ error: mensaje, aviso: null })

/** La clave del formulario, si es un plan; `null` si no. Nunca se confía en el form. */
function claveDe(datos: FormData): ClavePlan | null {
  const clave = String(datos.get('clave') ?? '')
  return (CLAVES as readonly string[]).includes(clave) ? (clave as ClavePlan) : null
}

/**
 * Las puertas de toda action de esta pantalla, en este orden:
 *
 * 1. **El dueño** (`exigirDuenioParaSuscripcion`, que deja pasar a un local
 *    suspendido por falta de pago: es justamente quien tiene que pagar).
 * 2. **Un local con cobro.** Un exento no tiene nada que contratar.
 * 3. **Mercado Pago configurado.** Las funciones de Task 7 reciben el puerto
 *    ya armado, así que `MP_NO_CONFIGURADO` lo decide quien lo arma: acá.
 *
 * El tenant sale SIEMPRE de la sesión: ningún dato del formulario decide a qué
 * local se le cobra.
 */
async function comoDuenio<T = EstadoDeSuscripcion>(
  fn: (sesion: Sesion, puerto: PuertoMercadoPago) => Promise<T | EstadoDeSuscripcion>,
): Promise<T | EstadoDeSuscripcion> {
  const sesion = await exigirDuenioParaSuscripcion()
  if (sesion.tenant.accesoHasta === null) return error('Este local no tiene cobro.')
  const configuracion = configuracionMercadoPago()
  if (!configuracion) return error(MENSAJES.MP_NO_CONFIGURADO)
  return fn(sesion, puertoMercadoPago(configuracion.accessToken))
}

export async function suscribir(_e: EstadoDeSuscripcion, datos: FormData): Promise<EstadoDeSuscripcion> {
  const r = await comoDuenio<{ initPoint: string }>(async (sesion, puerto) => {
    const clave = claveDe(datos)
    if (!clave) return error('Elegí un plan.')
    // Decisión 6 del controller: con una `authorized` viva, suscribirse de
    // nuevo cancelaría la que paga para crear otra igual. Lo que el dueño
    // quiere ahí es un cambio de plan, y la pantalla se lo ofrece.
    const viva = await suscripcionDelLocal(sesion.tenant.id)
    if (viva?.estadoMp === 'authorized') {
      return error('Este local ya tiene una suscripción activa: cambiá de plan desde esta misma pantalla.')
    }
    const hecho = await suscribirEnMp(
      {
        tenantId: sesion.tenant.id,
        subdominio: sesion.subdominio,
        clave,
        payerEmail: String(datos.get('payerEmail') ?? ''),
        ahora: new Date(),
      },
      puerto,
    )
    return hecho.ok ? { initPoint: hecho.valor.initPoint } : error(MENSAJES[hecho.error])
  })
  // Afuera del callback: `redirect` funciona tirando una excepción que Next
  // tiene que ver pasar, y acá no hay nada que la pueda tragar.
  if ('initPoint' in r) redirect(r.initPoint)
  return r
}

export async function cambiarDePlan(_e: EstadoDeSuscripcion, datos: FormData): Promise<EstadoDeSuscripcion> {
  return comoDuenio(async (sesion, puerto) => {
    const clave = claveDe(datos)
    if (!clave) return error('Elegí un plan.')
    const r = await cambiarPlan({ tenantId: sesion.tenant.id, clave, ahora: new Date() }, puerto)
    if (!r.ok) return error(MENSAJES[r.error])
    revalidatePath('/suscripcion')
    return { error: null, aviso: 'Listo, cambiaste de plan. El próximo débito ya sale con el precio nuevo.' }
  })
}

export async function darDeBaja(): Promise<EstadoDeSuscripcion> {
  return comoDuenio(async (sesion, puerto) => {
    const r = await darDeBajaEnMp({ tenantId: sesion.tenant.id }, puerto)
    if (!r.ok) return error(MENSAJES[r.error])
    revalidatePath('/suscripcion')
    return { error: null, aviso: 'Diste de baja la suscripción. No se te va a volver a cobrar.' }
  })
}
