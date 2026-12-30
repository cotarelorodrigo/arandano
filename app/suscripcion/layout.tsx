import type { Metadata } from 'next'
import { Seguimiento } from '@/components/observabilidad/seguimiento'

/**
 * El marco de /suscripcion, FUERA del grupo (app) a propósito: aquel layout
 * llama a `exigirSesion`, que manda a un dueño suspendido por falta de pago
 * justamente acá — adentro del grupo sería un bucle de redirects. Por eso
 * tampoco hay sidebar: para un local suspendido, cada pestaña rebotaría a esta
 * misma pantalla.
 *
 * La guarda NO vive acá sino en la página y en cada action
 * (`exigirDuenioParaSuscripcion`): un layout no corre antes de una server
 * action, así que no protegería nada que importe.
 */

// No cuelga de (app), así que no hereda su noindex: lleva el propio.
export const metadata: Metadata = { robots: { index: false, follow: false } }

export const dynamic = 'force-dynamic'

export default function LayoutSuscripcion({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-svh flex-col bg-background">
      {children}
      <Seguimiento />
    </main>
  )
}
