import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { tenantDelRequest } from '@/lib/tenant/desde-request'
import { piezasDeOrigen } from '@/lib/auth/origen'
import { estadoDelToken } from '@/lib/registro/confirmar'
import { direccionDelNegocio, linkDeLogin } from '@/lib/registro/enlaces'
import { Seguimiento } from '@/components/observabilidad/seguimiento'
import { MarcoDeRegistro } from '../marco'
import { Confirmacion } from './confirmacion'
import { LinkVencido } from './tarjetas'

// Lee el host y el token en cada request: nada de esto se hornea en el build
// (y lo exige test/prerender.test.ts para toda página).
export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Confirmá tu negocio — Arándano',
  // El token está en la URL de esta página: que no viaje en el Referer de
  // nada de lo que la página pida o enlace, y que ningún buscador la guarde.
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

/**
 * `/registro/confirmar?token=…`: el link del mail de confirmación (spec
 * 2026-12-19-registro-publico, *Al confirmar*).
 *
 * **El GET no confirma nunca.** Los escáneres de links del correo (Outlook
 * Safe Links, gateways corporativos) abren el link antes que la persona; si
 * abrirlo creara el negocio, la persona llegaría a un link ya usado. Esta
 * página sólo lee el estado (`estadoDelToken`, que no toca nada) y muestra
 * qué se va a crear; crear es el POST del botón (`confirmarRegistro`).
 *
 * Según el estado del token:
 * - pendiente: "Vas a crear X en Y" y el botón.
 * - confirmado (segundo click en el link): al login del local, sin mail —la
 *   fila ya se vació—, igual que el POST de un `ya_confirmado`.
 * - vencido o inexistente: "El link venció" con el camino a /registro. La
 *   misma pantalla para los dos, ver `EstadoConfirmacion`.
 *
 * **Sólo en el ápex**, como /registro y por lo mismo: en el host de un local
 * es un 404. El token no se mira fuera del ápex.
 *
 * Sin guard de sesión: quien llega todavía no tiene cuenta (declarada en
 * test/rutas-con-guard.test.ts).
 */
export default async function Confirmar({
  searchParams,
}: {
  searchParams?: Promise<{ token?: string | string[] }>
} = {}) {
  const resolucion = await tenantDelRequest()
  if (resolucion.tipo !== 'apex') notFound()

  const params = (await searchParams) ?? {}
  // Un `?token=a&token=b` no es un link que hayamos mandado: inexistente.
  const token = typeof params.token === 'string' ? params.token : ''
  const [piezas, estado] = await Promise.all([piezasDeOrigen(), estadoDelToken(token)])

  if (estado.estado === 'confirmado') redirect(linkDeLogin(estado.subdominio, piezas))

  return (
    <MarcoDeRegistro dominio={piezas.dominioBase}>
      {estado.estado === 'pendiente' ? (
        <Confirmacion
          token={token}
          nombreNegocio={estado.nombreNegocio}
          direccion={direccionDelNegocio(estado.subdominio, piezas)}
          dominio={piezas.dominioBase}
        />
      ) : (
        <LinkVencido />
      )}
      <Seguimiento medir="sitio" />
    </MarcoDeRegistro>
  )
}
