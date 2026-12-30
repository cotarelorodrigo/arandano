'use server'

import { redirect } from 'next/navigation'
import { confirmar } from '@/lib/registro/confirmar'
import { linkDeEntrada, linkDeLogin } from '@/lib/registro/enlaces'
import { piezasDeOrigen } from '@/lib/auth/origen'

/**
 * Lo que muestra /registro/confirmar después del POST. Los dos casos buenos
 * (`ok` y `ya_confirmado`) no son un estado: redirigen al login del local.
 *
 * - `confirmar`: el estado inicial (la tarjeta "Todo listo para empezar").
 * - `vencido`: token vencido O inexistente. Una sola pantalla para los dos
 *   (spec, tabla de *Al confirmar*): para la persona son lo mismo —"este link
 *   no sirve, registrate de nuevo"— y distinguirlos sólo le contaría a quien
 *   prueba tokens cuáles existieron.
 * - `tomado`: otro local confirmó antes con `subdominio`; se pide otro.
 *   `error` es el motivo de un reintento inválido ("www" reservado, muy corto).
 */
export type EstadoConfirmacion =
  | { fase: 'confirmar' }
  | { fase: 'vencido' }
  | { fase: 'tomado'; subdominio: string; error: string | null }

/** Mismo texto genérico que nunca debería verse: la base dijo inválido y la app no
 *  supo por qué (las dos listas de reservados divergieron). */
const SUBDOMINIO_INVALIDO = 'Esa dirección no se puede usar. Probá con otra.'

/**
 * El botón "Confirmar y crear mi negocio", y el reintento con otra dirección.
 *
 * **Por POST y nunca desde el GET**: los escáneres de links del correo
 * (Outlook Safe Links, gateways corporativos) abren el link antes que la
 * persona; si abrir confirmara, la persona llegaría a un link ya usado (spec,
 * *Al confirmar*). Por eso la página sólo muestra y esto es una action.
 *
 * **Sin freno**, a diferencia de `registrarse`: el token son 32 bytes al azar
 * (256 bits), así que probar tokens a ciegas no llega nunca a uno válido, y
 * esto no manda mails ni corre scrypt (la clave se hasheó al registrarse).
 * Un freno acá sólo podría trabar a la persona que hace doble click.
 *
 * El token viaja en un campo oculto del formulario —no en la URL de la
 * action— y no se loguea nunca: es la credencial que prueba que el mail es
 * suyo hasta que confirma.
 *
 * Tampoco mira el host: el token alcanza para decir qué negocio se crea, y
 * el redirect es absoluto, así que llamada desde el host de un local hace
 * exactamente lo mismo que desde el ápex. El 404 fuera del ápex es de la
 * página (que no tenga una URL de más en cada local), no una defensa.
 *
 * **El redirect cruza de host** (ápex → `sub.arandano.app`), y así funciona
 * en Next 16 (medido en node_modules/next/dist, action-handler y
 * server-action-reducer): para un destino de OTRO host, el server no hace el
 * `fetch()` contra sí mismo que hace con un redirect interno (el que obliga a
 * leer `x-forwarded-host` en lib/tenant/desde-request.ts) —
 * `getAppRelativeRedirectUrl` da null y responde vacío con
 * `x-action-redirect`—, y el router del cliente, al ver un origen distinto
 * (`isExternalURL`), hace una navegación completa. Sin JS (el form se manda
 * nativo), es un 303 con `Location`. En los dos casos el login del local
 * carga con un GET normal, con su propio Host.
 */
export async function confirmarRegistro(estado: EstadoConfirmacion, datos: FormData): Promise<EstadoConfirmacion> {
  const token = datos.get('token')
  // Lo manda el form de otra dirección, no el botón de la primera tarjeta. Pero
  // se acepta también en un primer POST, a propósito: no hay estado de
  // servidor que recuerde que hubo un "tomado", y no hace falta — el token ya
  // prueba que el mail es suyo, así que elegir la dirección con él no le da a
  // nadie algo que no tenga. `confirmar` la valida igual.
  const nuevo = datos.get('subdominio')
  const r = await confirmar(typeof token === 'string' ? token : '', typeof nuevo === 'string' ? nuevo : null)

  switch (r.resultado) {
    case 'ok':
      // `redirect` tira: tiene que quedar fuera de cualquier try/catch.
      redirect(linkDeEntrada(r.subdominio, await piezasDeOrigen(), { email: r.email, planId: r.planId }))
    case 'ya_confirmado':
      // Sin mail (la fila se vació al confirmar) y sin `siguiente`: el mismo
      // destino que el GET de un link confirmado, que no tiene el plan. El
      // plan sigue a un click, en /suscripcion.
      redirect(linkDeLogin(r.subdominio, await piezasDeOrigen()))
    case 'vencido':
    case 'inexistente':
      return { fase: 'vencido' }
    case 'subdominio_tomado':
      return { fase: 'tomado', subdominio: r.subdominio, error: null }
    case 'subdominio_invalido':
      return {
        fase: 'tomado',
        // El que se tomó sigue siendo el que nombra el título: el inválido no es
        // "de nadie". `estado` lo manda el cliente, pero es sólo texto en pantalla.
        subdominio: estado.fase === 'tomado' ? estado.subdominio : '',
        error: r.motivo ? r.motivo.charAt(0).toUpperCase() + r.motivo.slice(1) : SUBDOMINIO_INVALIDO,
      }
  }
}
