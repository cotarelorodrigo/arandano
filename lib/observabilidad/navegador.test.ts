import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const posthog = { init: vi.fn(), captureException: vi.fn(), capture: vi.fn() }
vi.mock('posthog-js/dist/module.slim.no-external', () => ({ default: posthog }))
vi.mock('posthog-js/dist/extension-bundles', () => ({ ErrorTrackingExtensions: {} }))

const CONFIG = { clave: 'phc_x', host: 'https://ph.test', contexto: { tenant_id: 't1', rol: 'DUENO', version: 'abc' } }

let ventana: EventTarget & { location: { pathname: string }; requestIdleCallback?: (f: () => void) => void }
let cuandoPueda: () => void

async function modulo() {
  vi.resetModules()
  return import('./navegador')
}
const tirar = (tipo: string, datos: object) => ventana.dispatchEvent(Object.assign(new Event(tipo), datos))

beforeEach(() => {
  posthog.init.mockReset()
  posthog.captureException.mockReset()
  posthog.capture.mockReset()
  ventana = Object.assign(new EventTarget(), {
    location: { pathname: '/clientes/0198c1' },
    requestIdleCallback: (f: () => void) => { cuandoPueda = f },
  })
  vi.stubGlobal('window', ventana)
})
afterEach(() => vi.unstubAllGlobals())

describe('errores del navegador', () => {
  it('guarda los que pasan antes de que cargue el SDK, con la pantalla en la que pasaron', async () => {
    const { iniciarEnNavegador } = await modulo()
    iniciarEnNavegador(CONFIG)
    const error = new Error('temprano')
    tirar('error', { error })
    ventana.location.pathname = '/vender'
    expect(posthog.captureException).not.toHaveBeenCalled()

    cuandoPueda()
    await vi.waitFor(() => expect(posthog.captureException).toHaveBeenCalledTimes(1))
    expect(posthog.captureException).toHaveBeenCalledWith(error, {
      tenant_id: 't1', rol: 'DUENO', version: 'abc', pantalla: '/clientes/[id]', origen: 'navegador',
    })
  })

  it('arranca una sola vez aunque se monte de nuevo', async () => {
    const { iniciarEnNavegador } = await modulo()
    iniciarEnNavegador(CONFIG)
    iniciarEnNavegador(CONFIG)
    cuandoPueda()
    await vi.waitFor(() => expect(posthog.init).toHaveBeenCalled())
    tirar('unhandledrejection', { reason: new Error('una vez') })
    expect(posthog.captureException).toHaveBeenCalledTimes(1)
  })

  it('no repite los del servidor ni manda ruido, y tiene tope por carga', async () => {
    const { iniciarEnNavegador, reportarError, MAX_POR_CARGA } = await modulo()
    iniciarEnNavegador(CONFIG)
    cuandoPueda()
    await vi.waitFor(() => expect(posthog.init).toHaveBeenCalled())
    reportarError(Object.assign(new Error('del servidor'), { digest: '123' }))
    reportarError(new Error('ResizeObserver loop limit exceeded'))
    reportarError('Script error.')
    expect(posthog.captureException).not.toHaveBeenCalled()
    for (let i = 0; i < MAX_POR_CARGA + 5; i++) reportarError(new Error(`e${i}`))
    expect(posthog.captureException).toHaveBeenCalledTimes(MAX_POR_CARGA)
  })

  it('el usuario va como propiedad y el identificado sigue siendo el local', async () => {
    const { iniciarEnNavegador, opcionesDePosthog, registrarEvento } = await modulo()
    const config = { ...CONFIG, contexto: { ...CONFIG.contexto, usuario_id: 'u1' } }
    expect(opcionesDePosthog(config)).toMatchObject({ bootstrap: { distinctID: 't1' }, person_profiles: 'never' })
    iniciarEnNavegador(config)
    cuandoPueda()
    await vi.waitFor(() => expect(posthog.init).toHaveBeenCalled())
    registrarEvento('pantalla_vista')
    expect(posthog.capture.mock.calls[0][1]).toMatchObject({ tenant_id: 't1', usuario_id: 'u1' })
  })

  it('no captura nada solo ni guarda nada en el navegador', async () => {
    const { opcionesDePosthog } = await modulo()
    expect(opcionesDePosthog(CONFIG)).toMatchObject({
      persistence: 'memory',
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      disable_session_recording: true,
      disable_external_dependency_loading: true,
      advanced_disable_flags: true,
      bootstrap: { distinctID: 't1' },
    })
  })
})

describe('eventos', () => {
  it('sin iniciar no hace nada: es lo que pasa en dev y en stage, que no tienen la clave', async () => {
    const { iniciarEnNavegador, registrarEvento } = await modulo()
    registrarEvento('lead_enviado')
    iniciarEnNavegador(CONFIG)
    cuandoPueda()
    await vi.waitFor(() => expect(posthog.init).toHaveBeenCalled())
    expect(posthog.capture).not.toHaveBeenCalled()
  })

  it('guarda los que pasan antes de que cargue el SDK y tiene tope por minuto', async () => {
    const reloj = vi.spyOn(Date, 'now').mockReturnValue(60_000_000)
    const { iniciarEnNavegador, registrarEvento, MAX_EVENTOS_POR_MINUTO } = await modulo()
    iniciarEnNavegador(CONFIG)
    registrarEvento('$pageview', { utm_source: 'ig' })
    expect(posthog.capture).not.toHaveBeenCalled()
    cuandoPueda()
    await vi.waitFor(() => expect(posthog.capture).toHaveBeenCalledTimes(1))
    expect(posthog.capture).toHaveBeenCalledWith(
      '$pageview',
      { tenant_id: 't1', rol: 'DUENO', version: 'abc', pantalla: '/clientes/[id]', utm_source: 'ig' },
      undefined,
    )
    for (let i = 0; i < MAX_EVENTOS_POR_MINUTO + 5; i++) registrarEvento('clic_sitio')
    expect(posthog.capture).toHaveBeenCalledTimes(MAX_EVENTOS_POR_MINUTO)
    reloj.mockReturnValue(60_060_000)
    registrarEvento('clic_sitio')
    expect(posthog.capture).toHaveBeenCalledTimes(MAX_EVENTOS_POR_MINUTO + 1)
    reloj.mockRestore()
  })

  it('el de un clic que se va de la página sale en el momento', async () => {
    const { iniciarEnNavegador, registrarEvento } = await modulo()
    iniciarEnNavegador(CONFIG)
    cuandoPueda()
    await vi.waitFor(() => expect(posthog.init).toHaveBeenCalled())
    registrarEvento('clic_sitio', { clic: 'probar' }, { alSalir: true })
    expect(posthog.capture.mock.calls[0][2]).toEqual({ transport: 'sendBeacon', send_instantly: true })
  })
})
