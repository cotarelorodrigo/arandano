import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

/**
 * Lo que dibuja /suscripcion en cada estado. Mismo criterio que
 * app/(app)/layout.test.tsx: la guarda, la base y Mercado Pago son frontera
 * (cada una con su test), y acá importa qué se ve con cada combinación.
 */

const DIA = 24 * 60 * 60 * 1000

const estado = vi.hoisted(() => ({
  sesion: null as unknown,
  configurado: true,
  viva: null as unknown,
  leida: null as unknown,
  leer: vi.fn(),
}))

vi.mock('@/lib/auth/sesion', () => ({ exigirDuenioParaSuscripcion: async () => estado.sesion }))
vi.mock('@/lib/suscripcion/configuracion', () => ({
  configuracionMercadoPago: () => (estado.configurado ? { accessToken: 't', webhookSecret: 's' } : null),
}))
vi.mock('@/lib/suscripcion/consultar', () => ({ suscripcionDelLocal: async () => estado.viva }))
vi.mock('@/lib/suscripcion/mercadopago', () => ({
  puertoMercadoPago: () => ({ leerSuscripcion: estado.leer }),
}))
vi.mock('@/lib/suscripcion/precios', () => ({
  preciosDePlanes: async () => [
    { planId: 'p-b', clave: 'BASICO', nombre: 'Básico', vigente: 24900, proximo: null },
    { planId: 'p-n', clave: 'NEGOCIO', nombre: 'Negocio', vigente: 44900, proximo: null },
    {
      planId: 'p-p',
      clave: 'PROFESIONAL',
      nombre: 'Profesional',
      vigente: 79900,
      proximo: { monto: 89900, desde: new Date('2027-01-05T15:00:00.000Z') },
    },
  ],
}))
// Las server actions no se ejercitan acá (acciones.test.ts).
vi.mock('./acciones', () => ({ suscribir: vi.fn(), cambiarDePlan: vi.fn(), darDeBaja: vi.fn() }))
vi.mock('@/app/(app)/acciones', () => ({ salir: vi.fn() }))

function sesion(t: Record<string, unknown> = {}) {
  return {
    tenant: {
      id: 't1',
      nombre: 'Flor Celulares',
      estado: 'TRIAL',
      accesoHasta: new Date(Date.now() + 3 * DIA),
      planId: null,
      acceso: 'normal',
      ...t,
    },
    subdominio: 'flor',
    usuario: { id: 'u1', nombre: 'Flor', email: 'flor@ejemplo.test', rol: 'DUENO' },
  }
}

const viva = (estadoMp: string) => ({
  id: 's1',
  planId: 'p-n',
  mpPreapprovalId: 'pre-1',
  estadoMp,
  montoEnMp: 44900,
  payerEmail: 'pagos@ejemplo.test',
})

async function render(plan?: string | string[]) {
  const { default: Pagina } = await import('./page')
  return renderToStaticMarkup(await Pagina({ searchParams: Promise.resolve(plan ? { plan } : {}) }))
}

beforeEach(() => {
  estado.sesion = sesion()
  estado.configurado = true
  estado.viva = null
  estado.leer.mockReset()
})

describe('/suscripcion', () => {
  it('un local exento ve una línea y nada más', async () => {
    estado.sesion = sesion({ accesoHasta: null, estado: 'ACTIVO' })
    const html = await render()
    expect(html).toContain('Este local no tiene cobro.')
    expect(html).not.toContain('Estado del local')
    expect(html).not.toContain('Elegí tu plan')
  })

  it('sin credenciales de Mercado Pago dice que el cobro no está disponible, sin planes', async () => {
    estado.configurado = false
    const html = await render()
    expect(html).toContain('El cobro todavía no está disponible.')
    expect(html).not.toContain('Elegí tu plan')
  })

  it('en trial, sin suscripción: estado, los tres planes y el mail precargado con su aclaración', async () => {
    const html = await render()
    expect(html).toContain('En prueba hasta el')
    for (const nombre of ['Básico', 'Negocio', 'Profesional']) expect(html).toContain(`Elegir ${nombre}`)
    expect(html).toContain('Mail de tu cuenta de Mercado Pago')
    expect(html).toContain('value="flor@ejemplo.test"')
    expect(html).toContain('Tiene que ser el mail de la cuenta con la que vas a pagar.')
    expect(estado.leer).not.toHaveBeenCalled()
  })

  it('la suba anunciada se ve en su plan', async () => {
    const html = await render()
    expect(html).toContain('Desde el 05/01/2027:')
    expect(html).toMatch(/89\.900,00/)
  })

  it('al volver de Mercado Pago con la base en pending, pregunta y muestra "Listo" si autorizó', async () => {
    estado.viva = viva('pending')
    estado.leer.mockResolvedValue({ estado: 'authorized' })
    const html = await render()
    expect(estado.leer).toHaveBeenCalledWith('pre-1')
    expect(html).toContain('Listo. El primer cobro entra en unos minutos.')
    expect(html).toContain('Cambiar de plan')
    expect(html).not.toContain('Elegir Básico')
  })

  it('con una pending que Mercado Pago tampoco autorizó, vuelve a ofrecer los planes con el mail que usó', async () => {
    estado.viva = viva('pending')
    estado.leer.mockResolvedValue({ estado: 'pending' })
    const html = await render()
    expect(html).not.toContain('Listo.')
    expect(html).toContain('Elegir Básico')
    expect(html).toContain('value="pagos@ejemplo.test"')
  })

  it('con una authorized: cambiar de plan (a los otros dos) y dar de baja, sin ir a Mercado Pago', async () => {
    estado.sesion = sesion({ estado: 'ACTIVO', planId: 'p-n', accesoHasta: new Date(Date.now() + 20 * DIA) })
    estado.viva = viva('authorized')
    const html = await render()
    expect(estado.leer).not.toHaveBeenCalled()
    expect(html).toContain('Activo. Próximo débito:')
    expect(html).toContain('Plan Negocio:')
    expect(html).toContain('Pasar a Básico')
    expect(html).toContain('Pasar a Profesional')
    expect(html).not.toContain('Pasar a Negocio')
    expect(html).toContain('Dar de baja')
    expect(html).not.toContain('Pagar con otro medio')
  })

  // Ruling 14 (revisión final, I1): Mercado Pago no cancela hasta el tercer
  // débito rechazado. Un local atrasado con una authorized viva tiene que
  // poder pagar desde acá, no sólo cambiar el monto de lo que no paga.
  it('suspendido por pago con una authorized viva: puede pagar con otro medio', async () => {
    estado.sesion = sesion({
      estado: 'ACTIVO',
      planId: 'p-n',
      accesoHasta: new Date(Date.now() - 12 * DIA),
      acceso: 'suspendido_por_pago',
    })
    estado.viva = viva('authorized')
    const html = await render()
    expect(html).toContain('Pagar con otro medio')
    expect(html).toContain('Elegir Negocio')
    expect(html).toContain('value="pagos@ejemplo.test"')
    expect(html).not.toContain('Elegí un plan para volver a usarlo')
    expect(html).not.toContain('sigue andando hasta')
    expect(html).toContain('Dar de baja')
  })

  it('en gracia (pasado el silencio) con una authorized viva: puede pagar con otro medio', async () => {
    estado.sesion = sesion({ estado: 'ACTIVO', planId: 'p-n', accesoHasta: new Date(Date.now() - 4 * DIA), acceso: 'gracia' })
    estado.viva = viva('authorized')
    const html = await render()
    expect(html).toContain('Pagar con otro medio')
    expect(html).toContain('Elegir Negocio')
  })

  // Durante el silencio del Ruling 12 el débito puede estar por acreditarse:
  // ofrecer otro medio ahí invita a pagar dos veces el mismo mes.
  it('en los días de gracia silenciosa con una authorized viva: no ofrece otro medio', async () => {
    estado.sesion = sesion({ estado: 'ACTIVO', planId: 'p-n', accesoHasta: new Date(Date.now() - DIA), acceso: 'gracia' })
    estado.viva = viva('authorized')
    const html = await render()
    expect(html).not.toContain('Pagar con otro medio')
  })

  // Ruling 12 (revisión final, I3): los primeros días de gracia de un local
  // que paga son, casi siempre, el webhook del cobro que todavía no llegó.
  it('ACTIVO en los primeros días de gracia: no dice que el pago no entró', async () => {
    estado.sesion = sesion({ estado: 'ACTIVO', planId: 'p-n', accesoHasta: new Date(Date.now() - DIA), acceso: 'gracia' })
    estado.viva = viva('authorized')
    const html = await render()
    expect(html).not.toContain('El pago no entró')
    expect(html).toContain('se está procesando')
    expect(html).toContain('Cambiar de plan')
  })

  it('ACTIVO pasados los días de silencio: "El pago no entró"', async () => {
    estado.sesion = sesion({ estado: 'ACTIVO', planId: 'p-n', accesoHasta: new Date(Date.now() - 4 * DIA), acceso: 'gracia' })
    estado.viva = viva('authorized')
    const html = await render()
    expect(html).toContain('El pago no entró')
  })

  it('suspendido por pago: lo dice, y no ofrece "Volver" a pantallas que lo traen de vuelta', async () => {
    estado.sesion = sesion({ estado: 'ACTIVO', accesoHasta: new Date(Date.now() - 12 * DIA), acceso: 'suspendido_por_pago' })
    const html = await render()
    expect(html).toContain('suspendido por falta de pago')
    expect(html).not.toContain('aria-label="Volver"')
    expect(html).toContain('aria-label="Salir"')
    expect(html).toContain('Elegir Negocio')
  })

  // Ruling 7 del coordinador: a un trial vencido no se le dice que un pago
  // falló — nunca pagó. El aviso "Elegir plan" lo trae justo a esta línea.
  it('trial vencido en gracia: "Tu prueba terminó", no "El pago no entró"', async () => {
    estado.sesion = sesion({ estado: 'TRIAL', accesoHasta: new Date(Date.now() - 2 * DIA), acceso: 'gracia' })
    const html = await render()
    expect(html).toContain('Tu prueba terminó. El local sigue andando hasta el')
    expect(html).not.toContain('El pago no entró')
    expect(html).toContain('Elegir Negocio')
  })

  it('trial vencido y suspendido: "Tu prueba terminó y el local está suspendido"', async () => {
    estado.sesion = sesion({ estado: 'TRIAL', accesoHasta: new Date(Date.now() - 12 * DIA), acceso: 'suspendido_por_pago' })
    const html = await render()
    expect(html).toContain('Tu prueba terminó y el local está suspendido. Elegí un plan para volver a usarlo.')
    expect(html).not.toContain('falta de pago')
  })
})

describe('/suscripcion?plan=', () => {
  it('resalta el plan pedido, y sólo ése', async () => {
    const html = await render('p-n')
    expect(html.match(/data-preseleccionado="true"/g)).toHaveLength(1)
    const li = html.slice(html.indexOf('data-preseleccionado'))
    expect(li.slice(0, li.indexOf('</li>'))).toContain('Negocio')
    expect(html).toContain('El plan que elegiste al registrarte')
  })

  it.each(['no-existe', 'p-n&x', ''])('un plan que no existe (%j) deja la pantalla como siempre', async (plan) => {
    const html = await render(plan)
    expect(html).not.toContain('data-preseleccionado')
  })

  it('un parámetro repetido se ignora', async () => {
    expect(await render(['p-n', 'p-b'])).not.toContain('data-preseleccionado')
  })
})
