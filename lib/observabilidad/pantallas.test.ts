import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const registrarEvento = vi.hoisted(() => vi.fn())
vi.mock('./navegador', () => ({ registrarEvento }))
import { MAX_TRAMO_MS, seguirPantalla } from './pantallas'

let documento: EventTarget & { visibilityState: string }
const visibilidad = (estado: 'visible' | 'hidden') => {
  documento.visibilityState = estado
  documento.dispatchEvent(new Event('visibilitychange'))
}
const enviados = () => registrarEvento.mock.calls.map(([, p, o]) => ({ ...p, ...o }))

beforeEach(() => {
  vi.useFakeTimers()
  registrarEvento.mockReset()
  documento = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('document', documento)
  vi.stubGlobal('window', new EventTarget())
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('seguirPantalla', () => {
  it('al cambiar de pantalla manda el patrón y los segundos, nunca el id', () => {
    const cerrar = seguirPantalla('/clientes/0198c1')
    vi.advanceTimersByTime(12_000)
    cerrar()
    expect(registrarEvento.mock.calls[0][0]).toBe('pantalla_vista')
    expect(enviados()).toEqual([{ pantalla: '/clientes/[id]', segundos: 12, tramo: 1, alSalir: false }])
  })

  it('no cuenta el tiempo con la pestaña oculta, y volver no es otra visita', () => {
    const cerrar = seguirPantalla('/vender')
    vi.advanceTimersByTime(5_000)
    visibilidad('hidden')
    vi.advanceTimersByTime(3_600_000)
    visibilidad('visible')
    vi.advanceTimersByTime(7_000)
    cerrar()
    expect(enviados()).toEqual([
      { pantalla: '/vender', segundos: 5, tramo: 1, alSalir: true },
      { pantalla: '/vender', segundos: 7, tramo: 2, alSalir: false },
    ])
  })

  it('al cerrar la página sale una sola vez, y volver con Atrás sigue contando', () => {
    const cerrar = seguirPantalla('/ventas')
    vi.advanceTimersByTime(4_000)
    window.dispatchEvent(new Event('pagehide'))
    visibilidad('hidden')
    expect(enviados()).toEqual([{ pantalla: '/ventas', segundos: 4, tramo: 1, alSalir: true }])
    documento.visibilityState = 'visible'
    window.dispatchEvent(new Event('pageshow'))
    vi.advanceTimersByTime(2_000)
    cerrar()
    expect(enviados()[1]).toMatchObject({ segundos: 2, tramo: 2 })
  })

  it('una pantalla abierta todo el día va saliendo de a tramos', () => {
    const cerrar = seguirPantalla('/vender')
    vi.advanceTimersByTime(2 * MAX_TRAMO_MS + 30_000)
    cerrar()
    expect(enviados().map((e) => [e.tramo, e.segundos])).toEqual([[1, 600], [2, 600], [3, 30]])
  })

  it('la máquina suspendida no suma horas', () => {
    const cerrar = seguirPantalla('/vender')
    vi.setSystemTime(Date.now() + 10 * 3_600_000)
    cerrar()
    expect(enviados()[0].segundos).toBe(MAX_TRAMO_MS / 1000)
  })

  it('cerrada con la pestaña oculta no manda nada más, y deja de escuchar', () => {
    const cerrar = seguirPantalla('/caja')
    visibilidad('hidden')
    cerrar()
    visibilidad('visible')
    visibilidad('hidden')
    vi.advanceTimersByTime(3 * MAX_TRAMO_MS)
    expect(registrarEvento).toHaveBeenCalledTimes(1)
  })
})
