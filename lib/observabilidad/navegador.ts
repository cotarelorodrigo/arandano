/**
 * Error Tracking del navegador. Sólo lo importan componentes de cliente.
 *
 * Los errores se escuchan con código propio y no con la captura automática del
 * SDK por dos motivos: el SDK se carga DESPUÉS de la pantalla (74 KB que la de
 * venta no tiene que esperar) y un error de esos primeros segundos se perdería;
 * y su captura automática baja un script externo que acá está apagado.
 */
import type { PostHog } from 'posthog-js'
import { filtrarEvento, patronDeRuta } from './filtro'

export type Contexto = { tenant_id?: string; rol?: string; version?: string }
export type Configuracion = { clave: string; host: string; contexto: Contexto }

/** Por carga de página: un error dentro de un intervalo no puede vaciar la cuota. */
export const MAX_POR_CARGA = 20

type Pendiente = { error: unknown; pantalla: string }

let cliente: PostHog | null = null
let contexto: Contexto = {}
let iniciado = false
let reportados = 0
let pendientes: Pendiente[] = []

/** Ruido conocido, sin nada que arreglar de nuestro lado. */
const RUIDO = [/^ResizeObserver loop/, /^Script error\.?$/]

function enviar({ error, pantalla }: Pendiente): void {
  cliente?.captureException(error, { ...contexto, pantalla, origen: 'navegador' })
}

export function reportarError(error: unknown): void {
  try {
    // `digest` lo pone Next a los errores que vinieron del servidor: ya se
    // reportaron allá (onRequestError), con el stack de verdad.
    if (typeof (error as { digest?: unknown } | null)?.digest === 'string') return
    const mensaje = error instanceof Error ? error.message : String(error)
    if (RUIDO.some((r) => r.test(mensaje))) return
    if (++reportados > MAX_POR_CARGA) return
    // La pantalla se anota ahora: cuando el SDK termine de cargar, el usuario
    // puede estar en otra.
    const pendiente = { error, pantalla: patronDeRuta(window.location.pathname) }
    if (cliente) enviar(pendiente)
    else pendientes.push(pendiente)
  } catch {
    // Reportar un error nunca puede generar otro.
  }
}

/** Las opciones del SDK. Todo lo que captura solo, apagado. */
export function opcionesDePosthog({ host, contexto }: Configuracion) {
  return {
    api_host: host,
    // En memoria: ni cookies ni localStorage.
    persistence: 'memory' as const,
    person_profiles: 'never' as const,
    ...(contexto.tenant_id ? { bootstrap: { distinctID: contexto.tenant_id } } : {}),
    before_send: filtrarEvento,
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_performance: false,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    rageclick: false,
    save_referrer: false,
    save_campaign_params: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
  }
}

async function cargar(configuracion: Configuracion): Promise<void> {
  try {
    const [{ default: posthog }, { ErrorTrackingExtensions }] = await Promise.all([
      import('posthog-js/dist/module.slim.no-external'),
      import('posthog-js/dist/extension-bundles'),
    ])
    posthog.init(configuracion.clave, {
      ...opcionesDePosthog(configuracion),
      __extensionClasses: ErrorTrackingExtensions,
    } as unknown as Parameters<typeof posthog.init>[1])
    cliente = posthog as unknown as PostHog
    pendientes.forEach(enviar)
    pendientes = []
  } catch {
    // Un bloqueador de anuncios o la red caída. La pantalla no se entera.
  }
}

/** Se llama una vez por carga; las siguientes sólo actualizan el contexto. */
export function iniciarEnNavegador(configuracion: Configuracion): void {
  contexto = configuracion.contexto
  if (iniciado) return
  iniciado = true
  window.addEventListener('error', (e) => reportarError(e.error ?? e.message))
  window.addEventListener('unhandledrejection', (e) => reportarError(e.reason))
  const cuandoPueda = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 2000))
  cuandoPueda(() => void cargar(configuracion))
}
