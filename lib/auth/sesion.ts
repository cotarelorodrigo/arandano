import { redirect, forbidden, notFound } from 'next/navigation'
import { headers } from 'next/headers'
import { tenantDelRequest } from '@/lib/tenant/desde-request'
import { authParaTenant } from '@/lib/auth/para-tenant'
import { origenDelRequest } from '@/lib/auth/origen'
import type { ResolucionTenant } from '@/lib/tenant/desde-request'
import type { TenantResuelto } from '@/lib/tenant/resolver'

export type RolUsuario = 'DUENO' | 'EMPLEADO'

export type Sesion = {
  tenant: TenantResuelto
  subdominio: string
  usuario: { id: string; nombre: string; email: string; rol: RolUsuario }
}

/**
 * Quién está usando este request, o null.
 *
 * Los tres chequeos no son redundantes entre sí:
 *
 * 1. Que haya sesión — lo obvio.
 * 2. Que el usuario no esté desactivado — Better Auth no sabe nada de eso, y va
 *    en CADA request: si se chequeara sólo al entrar, echar a un empleado no
 *    tendría efecto hasta que se le venciera la sesión.
 * 3. Que el tenant de la sesión sea el del Host. A diferencia de los otros
 *    dos, éste NO es un `if` en el cuerpo de la función — ver el comentario
 *    junto al `return`, más abajo, para el motivo y para dónde vive la
 *    garantía en su lugar.
 *
 * `origenDelRequest` recibe el subdominio YA resuelto (no el Host crudo): ver
 * el porqué en `lib/auth/origen.ts`, que es el mismo motivo por el que este
 * archivo no lee `headers().get('host')` en ningún lado.
 *
 * Frente al cobro (decisión 11 del spec de suscripción): la suspensión MANUAL
 * (`acceso === 'suspendido'`) sigue siendo un bloqueo total y da null, como
 * siempre. La suspensión por falta de pago NO da null: el dueño tiene que poder
 * entrar a pagar, así que la sesión existe y el corte lo hace `exigirSesion`,
 * que sabe a dónde mandar a cada rol.
 */
export async function sesionActual(): Promise<Sesion | null> {
  return sesionDe(await tenantDelRequest())
}

/**
 * El cuerpo de `sesionActual` sobre una resolución ya hecha. Existe para que
 * `exigirDuenioParaSuscripcion` pueda mirar el tenant sin resolverlo dos veces.
 */
async function sesionDe(resolucion: ResolucionTenant): Promise<Sesion | null> {
  if (resolucion.tipo !== 'tenant') return null
  if (resolucion.tenant.acceso === 'suspendido') return null

  const origen = await origenDelRequest(resolucion.subdominio)
  const auth = authParaTenant(resolucion.tenant.id, origen)

  const sesion = await auth.api.getSession({ headers: await headers() })
  if (!sesion?.user) return null

  const usuario = sesion.user as unknown as {
    id: string
    name: string
    email: string
    rol: RolUsuario | null
    desactivadoEn: Date | string | null
  }

  // Chequeo 2: Better Auth no sabe nada de desactivación (ver test/auth.test.ts,
  // "la sesión de un usuario desactivado"), así que el filtro es nuestro.
  if (usuario.desactivadoEn) return null

  // Chequeo 3, tal como queda escrito acá: no es un `if` aparte porque no hay
  // ningún campo de tenant en `sesion.user` contra el cual compararlo — el
  // adapter de Better Auth no expone `tenantId` (no está en `additionalFields`
  // de opciones.ts, y no tendría por qué estarlo). El chequeo existe igual,
  // pero por CONSTRUCCIÓN: `auth` sale de `authParaTenant(resolucion.tenant.id,
  // …)`, que arma un cliente de Prisma atado a ESE tenant (prismaParaTenant),
  // y la policy de RLS de `sessions` filtra por ese GUC antes de que
  // `getSession` vea ninguna fila. Una sesión de otro tenant no es una fila
  // que este código descarte: es una fila que Postgres nunca deja llegar. Es
  // la misma garantía que describe el brief, expresada en qué cliente se usa
  // para preguntar, no en un `if` posterior a la respuesta.
  return {
    tenant: resolucion.tenant,
    subdominio: resolucion.subdominio,
    usuario: {
      id: usuario.id,
      nombre: usuario.name,
      email: usuario.email,
      rol: usuario.rol ?? 'EMPLEADO',
    },
  }
}

/**
 * La sesión, o a la pantalla de login. Es lo que usan los layouts y las
 * actions.
 *
 * Con el local suspendido por falta de pago, nadie pasa de acá: el dueño va a
 * `/suscripcion` (lo único que puede usar hasta pagar) y un empleado ve un 403
 * — no es él quien lo puede resolver, y mandarlo a una pantalla de pago que
 * después lo rebota no le explicaría nada. `gracia` pasa como `normal`.
 *
 * `/suscripcion` NO puede colgar de esta guarda (sería un loop de redirects):
 * usa `exigirDuenioParaSuscripcion`.
 */
export async function exigirSesion(): Promise<Sesion> {
  const sesion = await sesionActual()
  if (!sesion) redirect('/login')
  if (sesion.tenant.acceso === 'suspendido_por_pago') {
    if (sesion.usuario.rol === 'DUENO') redirect('/suscripcion')
    forbidden()
  }
  return sesion
}

/**
 * La guarda de `/suscripcion`, la única pantalla que un local suspendido por
 * falta de pago sigue sirviendo: deja pasar al DUENO con el acceso que sea
 * (normal, gracia o suspendido por pago) y le da 403 a todo otro rol.
 *
 * Ante una suspensión MANUAL, `sesionActual` da null igual que con cualquier
 * otra guarda, pero acá eso no puede terminar en `/login`: el login también
 * rebota a un suspendido a mano, así que mandarlo ahí sería mandarlo a otro
 * 403 sin decirle por qué. Por eso esta función mira el tenant ella misma y
 * decide el 403 antes de considerar el login.
 *
 * Fuera de un local (el ápex, un subdominio que no es de nadie) da 404, igual
 * que `/login` en el mismo lugar: mandar a un login que tampoco existe ahí no
 * le explicaría nada a nadie.
 */
export async function exigirDuenioParaSuscripcion(): Promise<Sesion> {
  const resolucion = await tenantDelRequest()
  if (resolucion.tipo !== 'tenant') notFound()
  if (resolucion.tenant.acceso === 'suspendido') forbidden()
  const sesion = await sesionDe(resolucion)
  if (!sesion) redirect('/login')
  if (sesion.usuario.rol !== 'DUENO') forbidden()
  return sesion
}

/** La sesión de un dueño, o 403. */
export async function exigirDuenio(): Promise<Sesion> {
  const sesion = await exigirSesion()
  if (sesion.usuario.rol !== 'DUENO') forbidden()
  return sesion
}
