import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createHmac } from 'node:crypto'

const SECRETO = 'secreto-del-local'
const PHONE_ID = '123456789012345'

const tenantDelRequest = vi.fn()
const buscarBot = vi.fn()
const registrarEntrante = vi.fn()
const respuestasDelMes = vi.fn()
const respuestasDeLaUltimaHora = vi.fn()
const procesarMensaje = vi.fn()
const agendado = vi.fn()
const buscarNumeros = vi.fn()

// Qué funciones tiene el local. El tenant de arriba es exento (acceso_hasta
// NULL), que no consulta nada; los casos de funciones por plan lo pisan con
// uno que no tiene `bot`.
const tieneBot = vi.fn<() => boolean>()
const funcionesDelRequest = vi.fn()
vi.mock('@/lib/planes/del-request', () => ({
  funcionesDelRequest: (...a: unknown[]) => funcionesDelRequest(...a),
}))
vi.mock('@/lib/tenant/desde-request', () => ({ tenantDelRequest: () => tenantDelRequest() }))
vi.mock('@/lib/tenant/prisma', () => ({
  prismaParaTenant: () => ({
    botDeWhatsapp: { findUnique: () => buscarBot() },
    numeroDePruebaBot: { findMany: () => buscarNumeros() },
  }),
}))
vi.mock('@/lib/bot/conversaciones', () => ({
  registrarEntrante: (...a: unknown[]) => registrarEntrante(...a),
}))
vi.mock('@/lib/bot/limites', async (original) => ({
  ...(await original<typeof import('@/lib/bot/limites')>()),
  respuestasDelMes: () => respuestasDelMes(),
  respuestasDeLaUltimaHora: () => respuestasDeLaUltimaHora(),
}))
vi.mock('@/lib/bot/procesar', () => ({
  procesarMensaje: (...a: unknown[]) => procesarMensaje(...a),
}))
// `after` se espía en vez de ejecutarse: lo que este archivo tiene que afirmar
// es QUÉ se agenda y cuándo, no lo que hace el trabajo agendado (eso es
// lib/bot/procesar.ts). Ejecutarlo acá metería el modelo y la red en un test.
vi.mock('next/server', () => ({ after: (fn: () => unknown) => agendado(fn) }))

const { POST } = await import('./route')

const CUERPO = JSON.stringify({
  phone_number_id: PHONE_ID,
  message: {
    id: 'wamid.ABC',
    type: 'text',
    text: { body: '¿tenés fundas?' },
    kapso: { direction: 'inbound', content: '¿tenés fundas?' },
  },
  conversation: { id: 'conv_1', phone_number: '+5491155550000', kapso: { contact_name: 'Ana' } },
})

function pedido(cuerpo = CUERPO, firma?: string | null) {
  const cabeceras = new Headers()
  const valor =
    firma === undefined ? createHmac('sha256', SECRETO).update(cuerpo, 'utf8').digest('hex') : firma
  if (valor !== null) cabeceras.set('x-webhook-signature', valor)
  return new Request('https://flor.arandano.app/api/whatsapp/webhook', {
    method: 'POST',
    body: cuerpo,
    headers: cabeceras,
  })
}

const BOT_CONECTADO = {
  phoneNumberId: PHONE_ID,
  numeroVisible: '+5491166660000',
  webhookSecreto: SECRETO,
  modo: 'TODOS',
  aQueSeDedica: 'una waflería',
  instrucciones: 'Abrimos de 9 a 18.',
  topeMensual: 1000,
}

beforeEach(() => {
  vi.clearAllMocks()
  delete process.env.BOT_HABILITADO_EN
  process.env.OPENROUTER_API_KEY = 'sk-test'
  tenantDelRequest.mockResolvedValue({
    tipo: 'tenant',
    subdominio: 'flor',
    tenant: {
      id: 'tenant-1',
      nombre: 'Celulares Flor',
      estado: 'ACTIVO',
      accesoHasta: null,
      planId: null,
      acceso: 'normal',
    },
  })
  buscarBot.mockResolvedValue(BOT_CONECTADO)
  registrarEntrante.mockResolvedValue({ conversacionId: 'conv-fila-1', esNuevo: true })
  respuestasDelMes.mockResolvedValue(0)
  respuestasDeLaUltimaHora.mockResolvedValue(0)
  buscarNumeros.mockResolvedValue([])
  tieneBot.mockReturnValue(true)
  funcionesDelRequest.mockImplementation(async () => ({ tiene: (f: string) => f !== 'bot' || tieneBot() }))
})

describe('el webhook de WhatsApp', () => {
  it('con todo en orden: 200, guarda el entrante y agenda la respuesta', async () => {
    const r = await POST(pedido())
    expect(r.status).toBe(200)
    expect(registrarEntrante).toHaveBeenCalledTimes(1)
    expect(agendado).toHaveBeenCalledTimes(1)
  })

  /**
   * El campo tiene que atravesar el circuito entero, y el modo de falla de que
   * no lo haga es silencioso: el bot contestaría igual, sin ningún error, sólo
   * que sin saber a qué se dedica el local — que es exactamente el defecto que
   * el ciclo del 2026-09-05 vino a arreglar.
   */
  it('le pasa al agente a qué se dedica el local', async () => {
    await POST(pedido())
    // `after` está espiado y no ejecutado (ver el mock de arriba), así que el
    // trabajo agendado se corre a mano: es la única forma de mirar CON QUÉ se
    // llamó al agente sin meter el modelo adentro del test.
    await (agendado.mock.calls[0]![0] as () => unknown)()
    expect(procesarMensaje).toHaveBeenCalledWith(
      expect.objectContaining({ aQueSeDedica: 'una waflería' }),
    )
  })

  /**
   * Todo rechazo se ve igual desde afuera: 404 genérico y ninguna escritura.
   * Un 401 confirmaría que existe un modo autenticado y que vale insistir.
   */
  it.each([
    ['la firma es de otro secreto', () => pedido(CUERPO, createHmac('sha256', 'otro').update(CUERPO).digest('hex'))],
    ['no viene firma', () => pedido(CUERPO, null)],
    ['el cuerpo fue alterado después de firmar', () => pedido(CUERPO.replace('Ana', 'Eva'), createHmac('sha256', SECRETO).update(CUERPO).digest('hex'))],
  ])('rechaza con 404 y sin escribir cuando %s', async (_caso, armar) => {
    const r = await POST(armar())
    expect(r.status).toBe(404)
    expect(registrarEntrante, 'se escribió una fila con la firma inválida').not.toHaveBeenCalled()
    expect(agendado).not.toHaveBeenCalled()
  })

  it('404 si el Host no es de ningún tenant', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'inexistente', subdominio: 'nadie' })
    expect((await POST(pedido())).status).toBe(404)
    expect(registrarEntrante).not.toHaveBeenCalled()
  })

  it('404 si el tenant está suspendido', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      subdominio: 'flor',
      tenant: {
        id: 'tenant-1',
        nombre: 'Flor',
        estado: 'SUSPENDIDO',
        accesoHasta: null,
        planId: null,
        acceso: 'suspendido',
      },
    })
    expect((await POST(pedido())).status).toBe(404)
  })

  // El estado sigue en ACTIVO: el corte tiene que mirar el acceso efectivo.
  it('404 si el tenant está suspendido por falta de pago', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      subdominio: 'flor',
      tenant: {
        id: 'tenant-1',
        nombre: 'Flor',
        estado: 'ACTIVO',
        accesoHasta: new Date('2026-01-01T00:00:00Z'),
        planId: null,
        acceso: 'suspendido_por_pago',
      },
    })
    expect((await POST(pedido())).status).toBe(404)
    expect(registrarEntrante).not.toHaveBeenCalled()
  })

  it('404 si el local no tiene número conectado', async () => {
    buscarBot.mockResolvedValue(null)
    expect((await POST(pedido())).status).toBe(404)
  })

  /**
   * El gate del rollout, cerrando el círculo por la última puerta.
   *
   * Hoy es redundante —un local fuera de la lista nunca pudo conectar un número,
   * así que Kapso no le manda nada— y va igual: es la misma línea que las otras
   * cuatro puertas, y deja el bot apagado de punta a punta en vez de apoyado en
   * que nadie haya conectado nada. Si mañana se saca un local de la lista sin
   * desconectarlo, el bot deja de contestar en el acto.
   */
  it('404 y sin escribir si el local no tiene el bot habilitado', async () => {
    process.env.BOT_HABILITADO_EN = 'wafflespro' // el Host del pedido es flor
    const r = await POST(pedido())
    expect(r.status).toBe(404)
    expect(registrarEntrante, 'se guardó un mensaje de un local sin bot').not.toHaveBeenCalled()
    expect(agendado).not.toHaveBeenCalled()
  })

  it('contesta normalmente en el local que sí está en la lista', async () => {
    process.env.BOT_HABILITADO_EN = 'flor'
    expect((await POST(pedido())).status).toBe(200)
    expect(agendado).toHaveBeenCalledTimes(1)
  })

  /**
   * El segundo factor. La firma dice "lo mandó Kapso"; esto dice "y es de ESTE
   * local". Sin el cruce, el secreto de un tenant serviría para meterle
   * mensajes al bot de otro.
   */
  it('404 si el phone_number_id del payload no es el del local', async () => {
    const ajeno = CUERPO.replace(PHONE_ID, '999999999999999')
    const r = await POST(pedido(ajeno))
    expect(r.status).toBe(404)
    expect(registrarEntrante).not.toHaveBeenCalled()
  })

  /**
   * El reintento de Kapso (10 s, 40 s, 90 s) trae el mismo wamid. La segunda vez
   * `registrarEntrante` avisa que la fila ya estaba, y no se contesta de nuevo.
   * Es el mismo mecanismo que Venta.claveIdempotencia.
   */
  it('un reintento con el mismo wamid no vuelve a contestar', async () => {
    registrarEntrante.mockResolvedValue({ conversacionId: 'conv-fila-1', esNuevo: false })
    const r = await POST(pedido())
    expect(r.status).toBe(200)
    expect(agendado, 'se contestó dos veces el mismo mensaje').not.toHaveBeenCalled()
  })

  describe('los cortes: guarda siempre, contesta según', () => {
    const noContesta = async (motivoEsperado: string) => {
      const r = await POST(pedido())
      expect(r.status).toBe(200)
      expect(registrarEntrante, 'el mensaje no quedó registrado').toHaveBeenCalledTimes(1)
      expect(registrarEntrante.mock.calls[0][1]).toMatchObject({ motivo: motivoEsperado })
      expect(agendado).not.toHaveBeenCalled()
    }

    /**
     * Funciones por plan (Task 5): sin `bot` en el plan, el entrante se guarda
     * igual —el local no pierde lo que le escribieron si vuelve a prenderlo—
     * y no se agenda respuesta, así que ni el modelo ni Kapso se enteran.
     * Con `BOT_APAGADO`, que es lo que le pasa para el dueño: el bot está
     * apagado, por plan y no por el switch (spec 2026-12-03, decisión 10).
     * El circuito entero, con procesar.ts de verdad, en plan.test.ts.
     */
    it('sin el bot en el plan guarda y calla', async () => {
      tieneBot.mockReturnValue(false)
      await noContesta('BOT_APAGADO')
      expect(funcionesDelRequest).toHaveBeenCalledWith(expect.objectContaining({ id: 'tenant-1' }))
    })

    /**
     * Si no se puede saber el plan (la consulta tira para un local no
     * exento), falla cerrado: el entrante se guarda igual y no se contesta.
     * Tirar acá perdería el mensaje —antes de registrarlo— y le compraría a
     * Kapso el ciclo de reintentos.
     */
    it('si no se puede leer el plan, guarda, calla y lo deja en el log', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      funcionesDelRequest.mockRejectedValue(new Error('se cayó la base'))
      await noContesta('BOT_APAGADO')
      expect(error).toHaveBeenCalled()
      error.mockRestore()
    })

    it('sin el bot en el plan no lee la lista de prueba', async () => {
      tieneBot.mockReturnValue(false)
      await POST(pedido())
      expect(buscarNumeros).not.toHaveBeenCalled()
    })

    it('con el bot apagado guarda y calla', async () => {
      buscarBot.mockResolvedValue({ ...BOT_CONECTADO, modo: 'APAGADO' })
      await noContesta('BOT_APAGADO')
    })

    /** La lista se lee sólo cuando hace falta (spec, decisión 5). */
    it('con el bot apagado no lee la lista de prueba', async () => {
      buscarBot.mockResolvedValue({ ...BOT_CONECTADO, modo: 'APAGADO' })
      await POST(pedido())
      expect(buscarNumeros).not.toHaveBeenCalled()
    })

    it('con el tope mensual alcanzado guarda y calla', async () => {
      respuestasDelMes.mockResolvedValue(1000)
      await noContesta('TOPE_MENSUAL')
    })

    it('con demasiadas respuestas en la última hora guarda y calla', async () => {
      respuestasDeLaUltimaHora.mockResolvedValue(12)
      await noContesta('TOPE_CONVERSACION')
    })

    it('sin OPENROUTER_API_KEY guarda y calla', async () => {
      delete process.env.OPENROUTER_API_KEY
      await noContesta('SIN_MODELO')
    })

    it('un mensaje sin texto (un sticker) se guarda y no se contesta', async () => {
      const sticker = JSON.stringify({
        phone_number_id: PHONE_ID,
        message: { id: 'wamid.S', type: 'sticker', kapso: { direction: 'inbound', has_media: true } },
        conversation: { id: 'conv_1', phone_number: '+5491155550000' },
      })
      const r = await POST(pedido(sticker))
      expect(r.status).toBe(200)
      expect(registrarEntrante.mock.calls[0][1]).toMatchObject({ motivo: 'SIN_TEXTO' })
      expect(agendado).not.toHaveBeenCalled()
    })
  })

  /**
   * En coexistencia el dueño sigue contestando desde su celular y ese mensaje
   * también entra. Sin este guard, el bot podría responderse a sí mismo.
   */
  it('ignora por completo un mensaje que viene del propio número del local', async () => {
    const propio = CUERPO.replace('+5491155550000', '+5491166660000')
    const r = await POST(pedido(propio))
    expect(r.status).toBe(200)
    expect(registrarEntrante).not.toHaveBeenCalled()
    expect(agendado).not.toHaveBeenCalled()
  })

  it('con firma válida y JSON ilegible devuelve 200: reintentar no lo arregla', async () => {
    const roto = '{ esto no es json'
    const r = await POST(pedido(roto))
    expect(r.status).toBe(200)
    expect(registrarEntrante).not.toHaveBeenCalled()
  })

  it('un lote agrupado registra los dos mensajes', async () => {
    const lote = JSON.stringify({
      phone_number_id: PHONE_ID,
      conversation: { id: 'conv_1', phone_number: '+5491155550000' },
      messages: [
        { id: 'wamid.1', type: 'text', kapso: { direction: 'inbound', content: 'hola' } },
        { id: 'wamid.2', type: 'text', kapso: { direction: 'inbound', content: 'tenés fundas?' } },
      ],
    })
    const r = await POST(pedido(lote))
    expect(r.status).toBe(200)
    expect(registrarEntrante).toHaveBeenCalledTimes(2)
  })

  /** Nada de red antes del 200: el agente sólo se agenda, nunca se espera. */
  it('no espera al agente: el trabajo queda agendado, no ejecutado', async () => {
    await POST(pedido())
    expect(procesarMensaje, 'el handler ejecutó el agente en línea').not.toHaveBeenCalled()
    expect(agendado).toHaveBeenCalledTimes(1)
  })

  /**
   * El modo prueba, en las dos direcciones: un caso que sólo afirmara que el
   * cliente real no recibe respuesta pasaría igual con el bot apagado para
   * todos.
   */
  describe('el modo prueba', () => {
    // El waId del CUERPO es +5491155550000.
    const EL_QUE_ESCRIBE = { digitos: '1155550000' }
    const OTRO = { digitos: '1199998888' }

    it('le contesta a un número de la lista', async () => {
      buscarBot.mockResolvedValue({ ...BOT_CONECTADO, modo: 'PRUEBA' })
      buscarNumeros.mockResolvedValue([OTRO, EL_QUE_ESCRIBE])
      const r = await POST(pedido())
      expect(r.status).toBe(200)
      expect(registrarEntrante.mock.calls[0][1]).toMatchObject({ motivo: null })
      expect(agendado).toHaveBeenCalledTimes(1)
    })

    it('a quien no está en la lista lo guarda con MODO_PRUEBA y no le contesta', async () => {
      buscarBot.mockResolvedValue({ ...BOT_CONECTADO, modo: 'PRUEBA' })
      buscarNumeros.mockResolvedValue([OTRO])
      const r = await POST(pedido())
      expect(r.status).toBe(200)
      expect(registrarEntrante, 'el mensaje del cliente real no quedó guardado').toHaveBeenCalledTimes(1)
      expect(registrarEntrante.mock.calls[0][1]).toMatchObject({ motivo: 'MODO_PRUEBA' })
      expect(agendado, 'el bot en prueba le contestó a un cliente real').not.toHaveBeenCalled()
    })

    it('con la lista vacía no le contesta a nadie', async () => {
      buscarBot.mockResolvedValue({ ...BOT_CONECTADO, modo: 'PRUEBA' })
      buscarNumeros.mockResolvedValue([])
      await POST(pedido())
      expect(registrarEntrante.mock.calls[0][1]).toMatchObject({ motivo: 'MODO_PRUEBA' })
      expect(agendado).not.toHaveBeenCalled()
    })

    it('el número tipeado con 0 y 15 no habilita al que escribe', async () => {
      buscarBot.mockResolvedValue({ ...BOT_CONECTADO, modo: 'PRUEBA' })
      // '011 15 5555-0000' tipeado: 13 dígitos cuyos últimos 10 son otros.
      buscarNumeros.mockResolvedValue([{ digitos: '0111555550000' }])
      await POST(pedido())
      expect(agendado).not.toHaveBeenCalled()
    })

    it('en todos, quien no está en la lista recibe respuesta igual', async () => {
      buscarNumeros.mockResolvedValue([OTRO])
      await POST(pedido())
      expect(agendado).toHaveBeenCalledTimes(1)
    })

    /**
     * El tope por hora defiende del ping-pong entre dos automatizaciones, y
     * quien usa un número de prueba es una persona que llega a 12 preguntas en
     * diez minutos (spec, decisión 5). Las dos direcciones: el de prueba pasa,
     * el que no es de prueba queda frenado.
     */
    it('un número de prueba no tiene el tope por hora, en prueba', async () => {
      buscarBot.mockResolvedValue({ ...BOT_CONECTADO, modo: 'PRUEBA' })
      buscarNumeros.mockResolvedValue([EL_QUE_ESCRIBE])
      respuestasDeLaUltimaHora.mockResolvedValue(12)
      await POST(pedido())
      expect(agendado).toHaveBeenCalledTimes(1)
    })

    it('un número de prueba no tiene el tope por hora, en todos', async () => {
      buscarNumeros.mockResolvedValue([EL_QUE_ESCRIBE])
      respuestasDeLaUltimaHora.mockResolvedValue(12)
      await POST(pedido())
      expect(agendado).toHaveBeenCalledTimes(1)
    })

    it('uno que no es de prueba sigue frenado por el tope por hora', async () => {
      buscarNumeros.mockResolvedValue([OTRO])
      respuestasDeLaUltimaHora.mockResolvedValue(12)
      await POST(pedido())
      expect(registrarEntrante.mock.calls[0][1]).toMatchObject({ motivo: 'TOPE_CONVERSACION' })
      expect(agendado).not.toHaveBeenCalled()
    })

    /** Cuestan plata igual: cada respuesta de prueba es una llamada al modelo. */
    it('un número de prueba sí queda frenado por el tope mensual', async () => {
      buscarBot.mockResolvedValue({ ...BOT_CONECTADO, modo: 'PRUEBA' })
      buscarNumeros.mockResolvedValue([EL_QUE_ESCRIBE])
      respuestasDelMes.mockResolvedValue(1000)
      await POST(pedido())
      expect(registrarEntrante.mock.calls[0][1]).toMatchObject({ motivo: 'TOPE_MENSUAL' })
      expect(agendado).not.toHaveBeenCalled()
    })
  })
})
