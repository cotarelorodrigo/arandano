/**
 * Qué pantallas de la plataforma se usan y cuánto tiempo están a la vista.
 *
 * Una vista puede salir en varios `tramo`: al ocultar la pestaña, y cada
 * `MAX_TRAMO_MS`, para que apagar la PC al cerrar el local no pierda el día
 * entero de `/vender`. Para contar visitas se filtra `tramo = 1`; para el
 * tiempo se suman los `segundos` de todos.
 *
 * "A la vista" no es "en uso": una pantalla abierta sin nadie delante suma igual.
 */
import { patronDeRuta } from './filtro'
import { registrarEvento } from './navegador'

export const MAX_TRAMO_MS = 10 * 60_000

/** Empieza a contar la pantalla; lo que devuelve la cierra. */
export function seguirPantalla(ruta: string): () => void {
  const pantalla = patronDeRuta(ruta)
  let tramo = 0
  let desde: number | null = document.visibilityState === 'visible' ? Date.now() : null

  const cortar = (alSalir: boolean) => {
    if (desde === null) return
    // Con la máquina suspendida el reloj sigue y el intervalo no: sin este tope,
    // una noche con la notebook cerrada contaría como horas de uso.
    const segundos = Math.round(Math.min(Date.now() - desde, MAX_TRAMO_MS) / 1000)
    desde = null
    // Un tramo siguiente sin tiempo no dice nada; el primero es la visita.
    if (tramo > 0 && segundos === 0) return
    registrarEvento('pantalla_vista', { pantalla, segundos, tramo: ++tramo }, { alSalir })
  }
  const alCambiarVisibilidad = () => {
    if (document.visibilityState === 'hidden') cortar(true)
    else desde ??= Date.now()
  }
  const intervalo = setInterval(() => {
    if (desde === null) return
    cortar(false)
    desde = Date.now()
  }, MAX_TRAMO_MS)
  // Al cerrar la pestaña. Límite conocido (probado en Chrome): si la persona
  // recarga o se va a otro sitio en la MISMA pestaña, la página queda congelada
  // para el botón Atrás y el envío, que pasa por el service worker, se pierde.
  const alIrse = () => cortar(true)
  // Volver con el botón Atrás restaura la página sin montarla de nuevo.
  const alVolver = () => {
    if (document.visibilityState === 'visible') desde ??= Date.now()
  }
  document.addEventListener('visibilitychange', alCambiarVisibilidad)
  window.addEventListener('pagehide', alIrse)
  window.addEventListener('pageshow', alVolver)

  return () => {
    clearInterval(intervalo)
    document.removeEventListener('visibilitychange', alCambiarVisibilidad)
    window.removeEventListener('pagehide', alIrse)
    window.removeEventListener('pageshow', alVolver)
    cortar(false)
  }
}
