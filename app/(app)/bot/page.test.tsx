import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { BotDelLocal } from '@/lib/bot/administrar'

const exigirPermiso = vi.fn()
vi.mock('@/lib/permisos/guarda', () => ({
  exigirPermiso: (permiso: string) => exigirPermiso(permiso),
}))

const botDelLocal = vi.fn()
const numerosDisponibles = vi.fn()
const numerosDePruebaDelLocal = vi.fn()
vi.mock('@/lib/bot/administrar', () => ({
  botDelLocal: () => botDelLocal(),
  numerosDisponibles: () => numerosDisponibles(),
  numerosDePruebaDelLocal: () => numerosDePruebaDelLocal(),
}))

const kapsoConfigurado = vi.fn()
vi.mock('@/lib/bot/kapso', () => ({ kapsoConfigurado: () => kapsoConfigurado() }))

const modeloConfigurado = vi.fn()
vi.mock('@/lib/bot/agente', () => ({ modeloConfigurado: () => modeloConfigurado() }))

const respuestasDelMes = vi.fn()
const sinRespuestaEnPruebaDelMes = vi.fn()
vi.mock('@/lib/bot/limites', () => ({
  respuestasDelMes: () => respuestasDelMes(),
  sinRespuestaEnPruebaDelMes: () => sinRespuestaEnPruebaDelMes(),
}))

// Qué funciones tiene el local: por default, todo; los casos de funciones por
// plan lo pisan.
const tiene = vi.fn<(f: string) => boolean>()
vi.mock('@/lib/planes/del-request', () => ({
  funcionesDelRequest: async () => ({
    tiene,
    disponibleEn: (f: string) => (f === 'bot' ? 'Negocio' : null),
  }),
}))

const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})
vi.mock('next/navigation', () => ({ notFound: () => notFound() }))

// Ver el comentario homónimo de formas-de-pago/page.test.tsx: el provider se
// importa DENTRO de la función porque el beforeEach resetea los módulos.
async function render() {
  const { SidebarProvider } = await import('@/components/ui/sidebar')
  const { default: Pantalla } = await import('./page')
  return renderToStaticMarkup(<SidebarProvider>{await Pantalla()}</SidebarProvider>)
}

const SIN_CONECTAR: BotDelLocal = {
  kapsoCustomerId: null,
  phoneNumberId: null,
  numeroVisible: null,
  conectadoEn: null,
  modo: 'APAGADO',
  aQueSeDedica: '',
  instrucciones: '',
  topeMensual: 1000,
}

const CONECTADO: BotDelLocal = {
  ...SIN_CONECTAR,
  kapsoCustomerId: 'cus_1',
  phoneNumberId: 'pn_1',
  numeroVisible: '+54 9 11 5555 0000',
  conectadoEn: new Date('2026-08-29T12:00:00Z'),
  modo: 'TODOS',
  aQueSeDedica: 'una waflería',
  instrucciones: 'Abrimos de 9 a 18.',
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  delete process.env.BOT_HABILITADO_EN
  exigirPermiso.mockResolvedValue({
    tenant: { id: 'tenant-1', nombre: 'Celulares Flor' },
    subdominio: 'flor',
    usuario: { rol: 'DUENO' },
  })
  botDelLocal.mockResolvedValue(SIN_CONECTAR)
  numerosDisponibles.mockResolvedValue([])
  numerosDePruebaDelLocal.mockResolvedValue([])
  kapsoConfigurado.mockReturnValue(true)
  modeloConfigurado.mockReturnValue(true)
  respuestasDelMes.mockResolvedValue(0)
  sinRespuestaEnPruebaDelMes.mockResolvedValue(0)
  tiene.mockReturnValue(true)
})

describe('/bot', () => {
  it('exige el permiso BOT antes de renderizar nada', async () => {
    await render()
    expect(exigirPermiso).toHaveBeenCalledWith('BOT')
  })

  it('sin número conectado invita a conectarlo y no muestra el consumo', async () => {
    const html = await render()
    expect(html).toContain('Sin conectar')
    expect(html).toContain('Conectá el WhatsApp del local')
    expect(html, 'mostró el consumo de un bot que no está conectado').not.toContain('Este mes')
  })

  it('conectado muestra el número, el estado y el consumo del mes', async () => {
    botDelLocal.mockResolvedValue(CONECTADO)
    respuestasDelMes.mockResolvedValue(37)
    const html = await render()
    expect(html).toContain('+54 9 11 5555 0000')
    expect(html).toContain('Contestando')
    expect(html).toContain('Este mes')
    expect(html).toContain('37')
    expect(html).toContain('de 1000')
  })

  /**
   * El caso que protege el gate entero: `scripts/smoke.sh` barre esta ruta
   * contra `arandano-stage`, que no tiene credenciales de Kapso. Si la pantalla
   * tirara sin la variable, TODO deploy haría rollback por una feature que
   * nadie está usando todavía.
   */
  it('lleva a la pantalla a qué se dedica el local, para poder editarlo', async () => {
    botDelLocal.mockResolvedValue(CONECTADO)
    expect(await render()).toContain('una waflería')
  })

  it('sin credenciales de Kapso renderiza igual y lo avisa', async () => {
    kapsoConfigurado.mockReturnValue(false)
    const html = await render()
    expect(html).toContain('todavía no está configurada en este servidor')
    expect(html, 'ofreció conectar sin integración configurada').not.toContain(
      'Conectar mi WhatsApp',
    )
  })

  /**
   * Igual de importante: si Kapso está caído, la pantalla tampoco puede tirar.
   * Sólo se consulta mientras falta conectar, y el error se traga.
   */
  it('si Kapso no responde, la pantalla sigue en pie', async () => {
    botDelLocal.mockResolvedValue({ ...SIN_CONECTAR, kapsoCustomerId: 'cus_1' })
    numerosDisponibles.mockRejectedValue(new Error('ECONNREFUSED'))
    const html = await render()
    expect(html).toContain('Conectá el WhatsApp del local')
  })

  it('ofrece confirmar el número que Kapso reporta', async () => {
    botDelLocal.mockResolvedValue({ ...SIN_CONECTAR, kapsoCustomerId: 'cus_1' })
    numerosDisponibles.mockResolvedValue([
      { phoneNumberId: 'pn_9', numeroVisible: '+54 9 11 4444 0000', wabaId: null },
    ])
    const html = await render()
    expect(html).toContain('Encontramos tu número')
    expect(html).toContain('+54 9 11 4444 0000')
    expect(html).toContain('Es este, conectalo')
  })

  /**
   * Un empleado con BOT ve la pantalla entera —para eso tiene el permiso— pero
   * no puede conectar ni desconectar: eso mueve la identidad de WhatsApp del
   * local y una relación con un tercero.
   */
  it('un empleado con BOT ve la pantalla pero no el botón de conectar', async () => {
    exigirPermiso.mockResolvedValue({
      tenant: { id: 'tenant-1', nombre: 'Celulares Flor' },
      subdominio: 'flor',
      usuario: { rol: 'EMPLEADO' },
    })
    const html = await render()
    expect(html).toContain('Conectá el WhatsApp del local')
    expect(html).toContain('El número lo conecta el dueño del local.')
    expect(html, 'un empleado vio el disparador de conexión').not.toContain(
      'Conectar mi WhatsApp',
    )
  })

  it('un empleado con BOT tampoco ve Desconectar', async () => {
    exigirPermiso.mockResolvedValue({
      tenant: { id: 'tenant-1', nombre: 'Celulares Flor' },
      subdominio: 'flor',
      usuario: { rol: 'EMPLEADO' },
    })
    botDelLocal.mockResolvedValue(CONECTADO)
    const html = await render()
    expect(html).toContain('+54 9 11 5555 0000')
    expect(html).not.toContain('Desconectar')
  })

  it('sin modelo configurado avisa que no puede responder todavía', async () => {
    botDelLocal.mockResolvedValue(CONECTADO)
    modeloConfigurado.mockReturnValue(false)
    expect(await render()).toContain('Falta configurar el modelo')
  })

  it('al llegar al tope lo dice', async () => {
    botDelLocal.mockResolvedValue(CONECTADO)
    respuestasDelMes.mockResolvedValue(1000)
    expect(await render()).toContain('Llegaste al tope del mes')
  })

  /**
   * El gate del rollout, y por qué es 404 y no 403.
   *
   * `BOT_HABILITADO_EN` existe para probar el bot en producción con un solo
   * local real. Que la pestaña no se dibuje no alcanza: un dueño tiene el
   * permiso BOT sin fila en `usuario_permisos`, así que tipear /bot lo dejaría
   * entrar igual.
   *
   * `notFound()` y no `forbidden()`: para ese local la pantalla no existe
   * todavía: un 403 anunciaría que existe algo a lo que vale la pena volver.
   */
  it('en un local fuera de la lista, la pantalla no existe', async () => {
    process.env.BOT_HABILITADO_EN = 'wafflespro'
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(notFound).toHaveBeenCalled()
  })

  it('en el local de la lista, la pantalla abre normalmente', async () => {
    process.env.BOT_HABILITADO_EN = 'flor'
    expect(await render()).toContain('Conectá el WhatsApp del local')
    expect(notFound).not.toHaveBeenCalled()
  })

  /**
   * El caso que protege el gate de deploy: `arandano-stage` no declara la
   * variable, y `scripts/smoke.sh` barre esta ruta exigiendo 200.
   */
  it('sin la variable declarada, la pantalla abre en cualquier local', async () => {
    expect(await render()).toContain('Conectá el WhatsApp del local')
    expect(notFound).not.toHaveBeenCalled()
  })

  describe('el modo del bot', () => {
    it('ofrece los tres modos con el actual marcado', async () => {
      botDelLocal.mockResolvedValue({ ...CONECTADO, modo: 'PRUEBA' })
      const html = await render()
      expect(html).toContain('Apagado')
      expect(html).toContain('Sólo prueba')
      expect(html).toContain('Todos')
      // En modo single, Radix renderiza cada ítem como un <button role="radio">
      // con aria-checked: el elegido es el único en "true".
      expect(html).toMatch(/<button[^>]*aria-checked="true"[^>]*>Sólo prueba<\/button>/)
      expect(html).not.toMatch(/<button[^>]*aria-checked="true"[^>]*>Todos<\/button>/)
    })

    it('en prueba el encabezado dice En prueba', async () => {
      botDelLocal.mockResolvedValue({ ...CONECTADO, modo: 'PRUEBA' })
      expect(await render()).toContain('En prueba')
    })

    it('apagado el encabezado dice Apagado y la leyenda explica que no contesta', async () => {
      botDelLocal.mockResolvedValue({ ...CONECTADO, modo: 'APAGADO' })
      const html = await render()
      expect(html).toContain('+54 9 11 5555 0000 · Apagado')
      expect(html).toContain('No le contesta a nadie. Los mensajes quedan guardados.')
    })

    it('en prueba sin números avisa que no le contesta a nadie', async () => {
      botDelLocal.mockResolvedValue({ ...CONECTADO, modo: 'PRUEBA' })
      numerosDePruebaDelLocal.mockResolvedValue([])
      expect(await render()).toContain(
        'Todavía no cargaste ningún número de prueba: no le contesta a nadie.',
      )
    })

    it('en prueba con números dice a quién contesta', async () => {
      botDelLocal.mockResolvedValue({ ...CONECTADO, modo: 'PRUEBA' })
      numerosDePruebaDelLocal.mockResolvedValue([
        { id: 'n1', digitos: '1122334455', ultimoMensajeEn: null },
      ])
      expect(await render()).toContain('Contesta sólo a los números de prueba.')
    })

    it('sin número conectado no ofrece el modo ni consulta los números de prueba', async () => {
      const html = await render()
      expect(html).not.toContain('Sólo prueba')
      expect(numerosDePruebaDelLocal).not.toHaveBeenCalled()
    })
  })

  describe('los números de prueba', () => {
    it('con número conectado se ve la card aunque el bot esté en todos', async () => {
      botDelLocal.mockResolvedValue(CONECTADO)
      const html = await render()
      expect(html).toContain('Números de prueba')
      expect(html).toContain('Con código de área, sin 0 y sin 15. Ej: 11 2233-4455.')
    })

    it('sin número conectado no se ve', async () => {
      expect(await render()).not.toContain('Números de prueba')
    })

    /**
     * La segunda línea de cada número es la verificación de que está bien
     * cargado (spec, decisión 2): las dos formas tienen que poder aparecer.
     */
    it('cada número dice si ya escribió', async () => {
      botDelLocal.mockResolvedValue({ ...CONECTADO, modo: 'PRUEBA' })
      numerosDePruebaDelLocal.mockResolvedValue([
        { id: 'n1', digitos: '5491122334455', ultimoMensajeEn: new Date('2026-09-15T17:32:00Z') },
        { id: 'n2', digitos: '1199998888', ultimoMensajeEn: null },
      ])
      const html = await render()
      expect(html).toContain('112233-4455')
      expect(html).toContain('119999-8888')
      expect(html).toContain('Último mensaje:')
      expect(html).toContain('Todavía no escribió')
    })

    it('con 20 números avisa el tope y deshabilita el campo', async () => {
      botDelLocal.mockResolvedValue({ ...CONECTADO, modo: 'PRUEBA' })
      numerosDePruebaDelLocal.mockResolvedValue(
        Array.from({ length: 20 }, (_, i) => ({
          id: `n${i}`,
          digitos: `11000000${String(i).padStart(2, '0')}`,
          ultimoMensajeEn: null,
        })),
      )
      const html = await render()
      expect(html).toContain('Llegaste al tope de 20 números de prueba')
      expect(html).toMatch(/<input[^>]*id="bot-numero-prueba"[^>]*disabled=""/)
    })
  })

  describe('los clientes que escribieron durante la prueba', () => {
    it('en prueba, con clientes sin respuesta, lo dice en Este mes', async () => {
      botDelLocal.mockResolvedValue({ ...CONECTADO, modo: 'PRUEBA' })
      sinRespuestaEnPruebaDelMes.mockResolvedValue(6)
      expect(await render()).toContain(
        'Mientras estuvo en prueba te escribieron 6 clientes que no recibieron respuesta.',
      )
    })

    it('en prueba sin clientes sin respuesta no agrega la línea', async () => {
      botDelLocal.mockResolvedValue({ ...CONECTADO, modo: 'PRUEBA' })
      expect(await render()).not.toContain('Mientras estuvo en prueba')
    })

    /** Sólo corre en prueba: en todos o apagado es una consulta que no se muestra. */
    it('fuera de prueba ni siquiera lo cuenta', async () => {
      botDelLocal.mockResolvedValue(CONECTADO)
      const html = await render()
      expect(html).not.toContain('Mientras estuvo en prueba')
      expect(sinRespuestaEnPruebaDelMes).not.toHaveBeenCalled()
    })
  })
})

/**
 * Funciones por plan (Task 5): sin `bot` en el plan, la pantalla abre igual
 * —lo bloqueado se ve— con el bloqueo arriba y todo lo que cambia al bot
 * apagado. Lo hecho se sigue viendo: el número, el consumo, lo que el bot sabe
 * del local. La puerta de verdad son las acciones (acciones.test.ts).
 */
describe('/bot sin bot en el plan', () => {
  beforeEach(() => {
    tiene.mockImplementation((f) => f !== 'bot')
  })

  it('al dueño: el bloqueo con el plan que lo incluye y el link para cambiarlo', async () => {
    const html = await render()
    expect(html).toContain('data-bloqueo-de-plan')
    expect(html).toContain('El bot de WhatsApp está disponible en el plan Negocio.')
    expect(html).toContain('href="/suscripcion"')
  })

  it('a un empleado con BOT: el mismo bloqueo, sin link a una pantalla que le da 403', async () => {
    exigirPermiso.mockResolvedValue({
      tenant: { id: 'tenant-1', nombre: 'Celulares Flor' },
      subdominio: 'flor',
      usuario: { rol: 'EMPLEADO' },
    })
    const html = await render()
    expect(html).toContain('El bot de WhatsApp está disponible en el plan Negocio.')
    expect(html).not.toContain('/suscripcion')
  })

  it('sin número: no ofrece conectar uno', async () => {
    const html = await render()
    expect(html).not.toContain('Conectar mi WhatsApp')
    expect(html).not.toContain('Conectá el WhatsApp del local')
  })

  it('con número: se ve todo, con los controles apagados, y Desconectar sigue', async () => {
    botDelLocal.mockResolvedValue({ ...CONECTADO, modo: 'TODOS' })
    respuestasDelMes.mockResolvedValue(37)
    const html = await render()
    // Lo hecho se sigue viendo.
    expect(html).toContain('+54 9 11 5555 0000')
    expect(html).toContain('una waflería')
    expect(html).toContain('Este mes')
    // El encabezado no dice "Contestando": no contesta.
    expect(html).not.toContain('Contestando')
    expect(html).toContain('No incluido en tu plan')
    // El modo y la información, cada uno adentro de un fieldset apagado.
    const apagados = [...html.matchAll(/<fieldset[^>]*disabled[^>]*>([\s\S]*?)<\/fieldset>/g)].map((m) => m[1])
    expect(apagados.some((f) => f.includes('Sólo prueba'))).toBe(true)
    expect(apagados.some((f) => f.includes('una waflería'))).toBe(true)
    // Sacar algo nunca se bloquea: Desconectar está, y fuera de lo apagado.
    expect(html).toContain('Desconectar')
    expect(apagados.some((f) => f.includes('Desconectar'))).toBe(false)
  })

  // Ruling 10: agregar un número de prueba es empezar algo y se apaga; quitar
  // uno es sacar, y sigue andando.
  it('con números de prueba: agregar apagado, quitar habilitado', async () => {
    botDelLocal.mockResolvedValue(CONECTADO)
    numerosDePruebaDelLocal.mockResolvedValue([
      { id: 'np_1', digitos: '1155550000', ultimoMensajeEn: null },
    ])
    const html = await render()
    const apagados = [...html.matchAll(/<fieldset[^>]*disabled[^>]*>([\s\S]*?)<\/fieldset>/g)].map((m) => m[1])
    expect(apagados.some((f) => f.includes('Agregar'))).toBe(true)
    const quitar = html.match(/<button[^>]*aria-label="Quitar [^"]*"[^>]*>/)?.[0] ?? ''
    expect(quitar, 'no se dibujó el botón de quitar').not.toBe('')
    // El atributo, no las clases `disabled:*` de Tailwind que trae Button.
    expect(quitar).not.toMatch(/\sdisabled(=""|[\s>])/)
    expect(apagados.some((f) => f.includes('aria-label="Quitar'))).toBe(false)
  })

  it('con número y uno por confirmar: no ofrece confirmarlo', async () => {
    botDelLocal.mockResolvedValue({ ...SIN_CONECTAR, kapsoCustomerId: 'cus_1' })
    numerosDisponibles.mockResolvedValue([{ phoneNumberId: 'pn_9', numeroVisible: '+54 9 11 4444 0000' }])
    expect(await render()).not.toContain('Es este, conectalo')
  })

  it('con bot en el plan: ni bloqueo ni controles apagados', async () => {
    tiene.mockReturnValue(true)
    botDelLocal.mockResolvedValue(CONECTADO)
    const html = await render()
    expect(html).not.toContain('data-bloqueo-de-plan')
    expect(html).not.toMatch(/<fieldset[^>]*disabled/)
  })

  // El rollout manda: fuera de BOT_HABILITADO_EN la pantalla no existe, y el
  // plan no la convierte en un cartel.
  it('fuera del rollout sigue siendo notFound', async () => {
    process.env.BOT_HABILITADO_EN = 'otro'
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
  })
})
