import { ImageResponse } from 'next/og'
import { notFound } from 'next/navigation'
import { tenantDelRequest } from '@/lib/tenant/desde-request'
import { inicialDe } from '@/lib/marca/inicial'
import { tamanoDeIconoValido } from '@/lib/marca/tamanos-de-icono'

/**
 * El ícono que el dueño ve en la pantalla de inicio de su celular: la inicial
 * de su local sobre el arándano.
 *
 * Generado y no un PNG en public/, por la misma razón que
 * app/opengraph-image.tsx: un binario a mano se desincroniza del color de
 * marca sin que nadie se entere.
 */
export const dynamic = 'force-dynamic'

// Los valores de color están copiados a mano de app/globals.css: Satori no
// resuelve var(--marca). test/icono.test.ts los compara contra los tokens reales.

export async function GET(
  _pedido: Request,
  { params }: { params: Promise<{ tamano: string }> },
) {
  const { tamano } = await params
  const lado = tamanoDeIconoValido(tamano)
  if (lado === null) notFound()

  const resolucion = await tenantDelRequest()
  if (resolucion.tipo !== 'tenant') notFound()

  // Un local suspendido tampoco tiene ícono: si no, el nombre del local queda
  // legible sin sesión (Satori dibuja su inicial) y el local queda
  // instalable, para caer en un 403 sin barra de direcciones que lo explique.
  // notFound() y no forbidden(), mismo motivo que en app/manifest.ts. Y lo
  // mismo que ahí: suspendido a mano o por falta de pago, con lista positiva.
  const { acceso } = resolucion.tenant
  if (acceso !== 'normal' && acceso !== 'gracia') notFound()

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#2a1760',
          color: '#ffffff',
          // La mitad del lado deja la altura de mayúscula en ~35 % del ícono,
          // bien adentro del círculo del 80 % con el que Android recorta la
          // variante maskable. Por eso la misma imagen sirve para las dos.
          fontSize: lado * 0.5,
        }}
      >
        {inicialDe(resolucion.tenant.nombre)}
      </div>
    ),
    { width: lado, height: lado },
  )
}
