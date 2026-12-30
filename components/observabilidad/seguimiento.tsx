import { HOST_POR_DEFECTO } from '@/lib/observabilidad/host'
import type { Contexto } from '@/lib/observabilidad/navegador'
import { SeguimientoCliente } from './seguimiento-cliente'

/**
 * Error Tracking en el navegador y, con `sitio`, la analítica del sitio público
 * (visitas y clics, ver lib/observabilidad/sitio.ts). No dibuja nada.
 *
 * Es de servidor para leer la clave en RUNTIME: la misma imagen corre en stage
 * y en prod, y sólo prod declara `POSTHOG_PROJECT_KEY`. Con `NEXT_PUBLIC_*`
 * quedaría horneada en el build y stage reportaría como si fuera prod.
 *
 * Se monta en cada árbol —(app), login, suscripción y el ápex— y no en el
 * layout raíz, que no sabe de qué local es la página.
 */
export function Seguimiento({
  contexto = {},
  sitio = false,
}: {
  contexto?: Omit<Contexto, 'version'>
  sitio?: boolean
}) {
  const clave = process.env.POSTHOG_PROJECT_KEY?.trim()
  if (!clave) return null
  return (
    <SeguimientoCliente
      clave={clave}
      host={process.env.POSTHOG_HOST?.trim() || HOST_POR_DEFECTO}
      contexto={{ ...contexto, version: process.env.GIT_SHA }}
      sitio={sitio}
    />
  )
}
