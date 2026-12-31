import { HOST_POR_DEFECTO } from '@/lib/observabilidad/host'
import type { Contexto } from '@/lib/observabilidad/navegador'
import { SeguimientoCliente, type Medir } from './seguimiento-cliente'

/**
 * Error Tracking en el navegador y, con `medir`, la analítica: `sitio` para el
 * público (lib/observabilidad/sitio.ts) y `pantallas` para la plataforma
 * (lib/observabilidad/pantallas.ts). No dibuja nada.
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
  medir,
}: {
  contexto?: Omit<Contexto, 'version'>
  medir?: Medir
}) {
  const clave = process.env.POSTHOG_PROJECT_KEY?.trim()
  if (!clave) return null
  return (
    <SeguimientoCliente
      clave={clave}
      host={process.env.POSTHOG_HOST?.trim() || HOST_POR_DEFECTO}
      contexto={{ ...contexto, version: process.env.GIT_SHA }}
      medir={medir}
    />
  )
}
