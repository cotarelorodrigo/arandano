/**
 * Analítica del sitio público (la landing y el registro): visitas con su
 * origen, y clics en lo que importa. Nunca en la plataforma de un local.
 *
 * Los clics se marcan en el HTML con `data-clic` y `data-lugar` en vez de con un
 * `onClick`, porque la landing es de servidor y casi todos sus enlaces no bajan
 * JavaScript. Uno sin marcar no se registra.
 *
 * Sin cookies ni almacenamiento, cada página cargada es un visitante nuevo para
 * PostHog: se cuentan visitas, no personas, y no hay embudo entre la landing y
 * el registro. Por eso el clic en "probar" lleva también el origen.
 */
import { UTM } from './filtro'
import { registrarEvento } from './navegador'

function origenDeLaVisita(): Record<string, string> {
  // `$direct` es el valor con el que PostHog reconoce a quien tipeó la dirección.
  const origen: Record<string, string> = { $referring_domain: '$direct' }
  try {
    if (document.referrer) origen.$referring_domain = new URL(document.referrer).hostname
  } catch {
    // Un referrer que no es una URL se cuenta como directo.
  }
  const params = new URLSearchParams(window.location.search)
  for (const utm of UTM) {
    const valor = params.get(utm)
    if (valor) origen[utm] = valor
  }
  return origen
}

let origen: Record<string, string> = {}

/** Un evento del sitio, con el origen de la visita: es lo que dice qué canal trae gente. */
export function registrarEnSitio(
  nombre: string,
  propiedades: Record<string, string> = {},
  opciones?: { alSalir?: boolean },
): void {
  registrarEvento(nombre, { ...origen, ...propiedades }, opciones)
}

/** Registra la visita y escucha los clics hasta que se llame a lo que devuelve. */
export function seguirSitio(): () => void {
  origen = origenDeLaVisita()
  registrarEnSitio('$pageview')

  const alClic = (evento: Event) => {
    const marcado = (evento.target as Element | null)?.closest?.<HTMLElement>('[data-clic]')
    if (!marcado) return
    const { clic, lugar, plan } = marcado.dataset
    registrarEnSitio(
      'clic_sitio',
      { ...(clic && { clic }), ...(lugar && { lugar }), ...(plan && { plan }) },
      { alSalir: true },
    )
  }
  document.addEventListener('click', alClic)
  return () => document.removeEventListener('click', alClic)
}
