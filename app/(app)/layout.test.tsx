import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'

// Mismo patrón que app/page.test.tsx: exigirSesion depende de headers(), de
// authParaTenant y de Postgres, que son detalle de otro módulo
// (lib/auth/sesion.test.ts). Acá sólo importa qué renderiza el layout con una
// sesión dada.
const exigirSesion = vi.fn()
vi.mock('@/lib/auth/sesion', () => ({
  exigirSesion: () => exigirSesion(),
}))

// Un EMPLEADO hace que el layout consulte sus permisos para decidir qué
// pestañas dibuja, y `permisosDe` toca Postgres — que no es lo que este
// archivo prueba (lo cubre test/permisos.test.ts). El mock lo devuelve vacío
// por default y el caso que necesita otra cosa lo pisa.
const permisosDe = vi.fn<(tenantId: string, usuarioId: string) => Promise<Set<string>>>()
vi.mock('@/lib/permisos/consultar', () => ({
  permisosDe: (tenantId: string, usuarioId: string) => permisosDe(tenantId, usuarioId),
}))

// El layout renderiza <Navegacion>, que desde el ciclo del home llama a
// usePathname(). Sin este mock se cae el archivo entero, y el síntoma no
// nombra a la navegación por ningún lado.
vi.mock('next/navigation', () => ({ usePathname: () => '/vender' }))

// La server action del botón "Salir" no se ejercita acá: es un archivo
// 'use server' y su contrato ya lo fija test/use-server.test.ts.
vi.mock('./acciones', () => ({ salir: vi.fn() }))

// Los precios de los planes, para el aviso de suba. Por default devuelve
// vacío; el caso del ruling 3 lo hace tirar.
const preciosDePlanes = vi.fn<() => Promise<unknown[]>>()
vi.mock('@/lib/suscripcion/precios', () => ({ preciosDePlanes: () => preciosDePlanes() }))

// Qué funciones tiene el local (lib/planes/del-request.ts), para el candado de
// las pestañas. Toca Postgres para un local no exento, así que se mockea: por
// default tiene todo, y los casos de funciones por plan lo pisan.
const tiene = vi.fn<(f: string) => boolean>()
const funcionesDelRequest = vi.fn()
vi.mock('@/lib/planes/del-request', () => ({
  funcionesDelRequest: (...a: unknown[]) => funcionesDelRequest(...a),
}))

async function render() {
  const { default: LayoutApp } = await import('@/app/(app)/layout')
  const elemento = await LayoutApp({ children: <p>contenido</p> })
  return renderToStaticMarkup(elemento)
}

describe('layout de la aplicación', () => {
  beforeEach(() => {
    vi.resetModules()
    delete process.env.BOT_HABILITADO_EN
    exigirSesion.mockReset()
    permisosDe.mockReset()
    permisosDe.mockResolvedValue(new Set())
    preciosDePlanes.mockReset()
    preciosDePlanes.mockResolvedValue([])
    tiene.mockReset()
    tiene.mockReturnValue(true)
    funcionesDelRequest.mockReset()
    funcionesDelRequest.mockImplementation(async () => ({ tiene, recortes: [] }))
    exigirSesion.mockResolvedValue({
      tenant: { id: 'un-id', nombre: 'Local de prueba', estado: 'ACTIVO' },
      usuario: { id: 'otro-id', nombre: 'Quien sea', rol: 'DUENO' },
      subdominio: 'prueba',
    })
  })

  // El marcador que usa el smoke autenticado (scripts/smoke.sh) para
  // distinguir una pantalla de verdad de un 200 cualquiera. Si esto se rompe,
  // TODOS los casos de pantalla del gate fallan a la vez.
  it('marca el nombre del local con data-testid, para el smoke autenticado', async () => {
    const html = await render()
    expect(html).toContain('data-testid="tenant-nombre">Local de prueba')
  })

  // El cartel recorta y guarda el nombre completo en title: un nombre largo en
  // 360 px de ancho no puede empujar el botón Salir fuera de la pantalla.
  it('el cartel guarda el nombre completo en title', async () => {
    const html = await render()
    expect(html).toContain('title="Local de prueba"')
  })

  // Frágil a propósito, y va con su motivo: es lo único que impide que el
  // tratamiento de display desaparezca en un refactor de estilos sin que nada
  // se queje. Vitest resuelve los módulos CSS devolviendo el nombre de la
  // clase, así que `estilos.cartel` llega al HTML como "cartel".
  it('el nombre del local lleva el tratamiento de cartel', async () => {
    const html = await render()
    expect(html).toMatch(/class="[^"]*cartel/)
  })

  // El pie del sidebar (SidebarArandano) es quien marca el nombre ahora. No
  // alcanza con el data-testid solo: si mañana el span queda vacío o muestra
  // otra cosa (el rol, por ejemplo), este caso tiene que notarlo.
  it('marca el nombre del usuario, que scripts/smoke.sh busca tras el login', async () => {
    const html = await render()
    expect(html).toContain('data-testid="usuario-nombre"')
    expect(html).toContain('Quien sea')
  })

  // Se mudaron del footer al pie del sidebar, que es donde la maqueta los pone.
  it('muestra el stack y la imagen desplegada, en el pie del sidebar', async () => {
    const html = await render()
    expect(html).toContain('data-testid="stack"')
    expect(html).toContain('data-testid="sha"')
  })

  it('renderiza la navegación', async () => {
    const html = await render()
    // href="/vender" y no sólo el texto "Inventario": el texto solo pasaría
    // igual si el link se rompiera y la pestaña quedara sin href, o si sólo se
    // renderizara el rótulo suelto sin el <Link>. El href es lo que prueba que
    // la navegación de verdad se montó, no que la palabra apareció en algún lado.
    expect(html).toContain('href="/vender"')
  })

  // Los casos por rol (qué pestañas ve un dueño vs. un empleado) ya están en
  // components/navegacion.test.tsx — acá sólo importa que el layout CABLEE
  // sesion.usuario.rol hacia <Navegacion>, y no un valor fijo. Sin este caso,
  // un <Navegacion rol="DUENO" /> hardcodeado en el layout pasaría el resto de
  // la suite en verde y le mostraría Usuarios a cualquier empleado.
  it('pasa el rol de la sesión a la navegación, no uno fijo', async () => {
    exigirSesion.mockResolvedValue({
      tenant: { id: 'un-id', nombre: 'Local de prueba', estado: 'ACTIVO' },
      usuario: { id: 'otro-id', nombre: 'Quien sea', rol: 'EMPLEADO' },
      subdominio: 'prueba',
    })
    const html = await render()
    expect(html).not.toContain('href="/usuarios"')
  })

  // El dueño no paga la consulta a usuario_permisos, y no es una optimización:
  // es lo que garantiza que en un local recién creado —tabla vacía por
  // definición— el dueño siga viendo sus pestañas delegables.
  it('a un dueño le da el catálogo entero sin consultar la tabla', async () => {
    const html = await render()
    expect(permisosDe).not.toHaveBeenCalled()
    expect(html).toContain('href="/formas-de-pago"')
  })

  // Y la otra dirección: para un empleado, lo que la pestaña muestre tiene que
  // salir de la tabla y no de un valor fijo.
  it('a un empleado le pasa los permisos que la tabla devuelve', async () => {
    exigirSesion.mockResolvedValue({
      tenant: { id: 'un-id', nombre: 'Local de prueba', estado: 'ACTIVO' },
      usuario: { id: 'otro-id', nombre: 'Quien sea', rol: 'EMPLEADO' },
      subdominio: 'prueba',
    })
    permisosDe.mockResolvedValue(new Set<string>())
    expect(await render()).not.toContain('href="/formas-de-pago"')

    permisosDe.mockResolvedValue(new Set(['PLANES_PAGO']))
    expect(await render()).toContain('href="/formas-de-pago"')
    expect(permisosDe).toHaveBeenCalledWith('un-id', 'otro-id')
  })

  /**
   * El gate del rollout apaga la PESTAÑA sacando BOT de los permisos que el
   * layout le pasa al sidebar.
   *
   * Se cuenta en las dos direcciones a propósito, y no por simetría: un
   * `not.toContain` solo pasaría igual si la pestaña desapareciera SIEMPRE —o
   * sea con el bot apagado en todos lados y el gate en verde—, que es
   * exactamente el modo de falla que este par descarta.
   *
   * Ojo con el dueño, que es el caso que hace falta el gate: tiene los ocho
   * permisos sin fila en `usuario_permisos`, así que sin esto la vería
   * cualquiera.
   */
  it('un dueño de un local fuera de la lista no ve la pestaña del bot', async () => {
    process.env.BOT_HABILITADO_EN = 'wafflespro' // la sesión de arriba es 'prueba'
    expect(await render()).not.toContain('href="/bot"')
  })

  it('un dueño del local de la lista sí la ve', async () => {
    process.env.BOT_HABILITADO_EN = 'prueba'
    expect(await render()).toContain('href="/bot"')
  })

  it('sin la variable declarada, la pestaña está', async () => {
    expect(await render()).toContain('href="/bot"')
  })

  /**
   * El gate se aplica DESPUÉS de resolver los permisos, no en lugar de ellos:
   * un empleado sin BOT sigue sin ver la pestaña aunque su local esté en la
   * lista. Son dos preguntas distintas —en qué locales existe el bot, y a quién
   * del local se le delega— y ninguna reemplaza a la otra.
   */
  it('en un local habilitado, un empleado sin BOT sigue sin ver la pestaña', async () => {
    process.env.BOT_HABILITADO_EN = 'prueba'
    exigirSesion.mockResolvedValue({
      tenant: { id: 'un-id', nombre: 'Local de prueba', estado: 'ACTIVO' },
      usuario: { id: 'otro-id', nombre: 'Quien sea', rol: 'EMPLEADO' },
      subdominio: 'prueba',
    })
    permisosDe.mockResolvedValue(new Set<string>())
    expect(await render()).not.toContain('href="/bot"')

    permisosDe.mockResolvedValue(new Set(['BOT']))
    expect(await render()).toContain('href="/bot"')
  })

  /**
   * Funciones por plan (Task 5): el layout le pregunta al plan y le pasa al
   * sidebar qué pestañas van con candado. Lo que dibuja cada combinación lo
   * prueba components/navegacion.test.tsx; acá, que el layout CABLEE la
   * respuesta del plan y no un valor fijo — en las dos direcciones.
   */
  it('sin bot en el plan, la pestaña del bot se dibuja con candado', async () => {
    tiene.mockImplementation((f) => f !== 'bot')
    const html = await render()
    const bot = html.match(/<a[^>]*href="\/bot"[^>]*>/)?.[0] ?? ''
    expect(bot).toContain('data-bloqueada="true"')
    expect(funcionesDelRequest).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'un-id' }),
      expect.any(Date),
    )
  })

  it('con todo en el plan, ninguna pestaña lleva candado', async () => {
    expect(await render()).not.toContain('data-bloqueada')
  })

  // El gate del rollout manda sobre el plan: si BOT_HABILITADO_EN esconde la
  // pestaña, sin bot en el plan sigue escondida (no aparece con candado).
  it('si el rollout esconde el bot, el plan no lo destapa', async () => {
    process.env.BOT_HABILITADO_EN = 'wafflespro'
    tiene.mockImplementation((f) => f !== 'bot')
    expect(await render()).not.toContain('href="/bot"')
  })

  it('renderiza el contenido de adentro', async () => {
    const html = await render()
    expect(html).toContain('contenido')
  })

  it('el sidebar marca la entrada activa con aria-current', async () => {
    const html = await render()
    expect(html).toContain('aria-current="page"')
  })

  // 248 px, que es lo que dibuja design/arandano.pen. El default de shadcn es
  // 16rem (256) y hay que pisarlo: el ancho del sidebar fija dónde arranca toda
  // la aplicación, así que ocho pixeles de más los arrastran las diez pantallas.
  it('el sidebar mide 15.5rem y no el default de shadcn', async () => {
    const html = await render()
    expect(html).toContain('15.5rem')
  })

  // El trigger existía suelto acá (m-2 md:hidden) sólo para que en un
  // teléfono el sidebar se pudiera abrir. Se mudó a la ranura izquierda de
  // <Encabezado> (components/shell/encabezado.tsx), que cada page.tsx ya
  // renderiza dentro de {children} — este caso ahora afirma que el LAYOUT no
  // lo emite más; la intención original ("no se muestra en desktop") vive en
  // components/shell/encabezado.test.tsx, que sí puede ejercitar las dos
  // ramas del prop `atras`.
  it('el trigger de mobile ya no lo emite el layout — vive en Encabezado', async () => {
    const html = await render()
    expect(html).not.toContain('data-slot="sidebar-trigger"')
  })

  // Los avisos de cobro (lib/suscripcion/avisos.ts) van arriba de toda
  // pantalla, con el copy según el rol: al dueño le dice qué hacer, al
  // empleado a quién avisarle.
  describe('avisos de cobro', () => {
    const enGracia = (rol: 'DUENO' | 'EMPLEADO') => ({
      tenant: {
        id: 'un-id',
        nombre: 'Local de prueba',
        estado: 'ACTIVO',
        // Pasados los días de gracia silenciosa (Ruling 12): antes no hay aviso.
        accesoHasta: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000),
        planId: null,
        acceso: 'gracia',
      },
      usuario: { id: 'otro-id', nombre: 'Quien sea', rol },
      subdominio: 'prueba',
    })

    it('un local exento no ve ninguno', async () => {
      expect(await render()).not.toContain('data-aviso=')
    })

    it('al dueño en gracia le dice cuándo se suspende y lo manda a /suscripcion', async () => {
      exigirSesion.mockResolvedValue(enGracia('DUENO'))
      const html = await render()
      expect(html).toContain('data-aviso="gracia"')
      expect(html).toContain('Tu pago no entró. Si no se regulariza, el local se suspende el')
      expect(html).toContain('Ir a suscripción')
    })

    it('los recortes de funcionesDelRequest llegan al dueño', async () => {
      const recortes = [{ rotulo: 'Bot de WhatsApp', valor: 0, desde: new Date('2027-01-20T15:00:00.000Z') }]
      funcionesDelRequest.mockImplementation(async () => ({ tiene, recortes }))
      exigirSesion.mockResolvedValue({
        tenant: { id: 'un-id', nombre: 'Local de prueba', estado: 'ACTIVO', accesoHasta: new Date('2027-02-01'), acceso: 'normal', planId: null },
        usuario: { id: 'otro-id', nombre: 'Quien sea', rol: 'DUENO' },
        subdominio: 'prueba',
      })
      const html = await render()
      expect(html).toContain('data-aviso="recorte"')
      expect(html).toContain('tu plan deja de incluir Bot de WhatsApp.')
    })

    it('al empleado en gracia le dice que avise al dueño, sin link a una pantalla que le da 403', async () => {
      exigirSesion.mockResolvedValue(enGracia('EMPLEADO'))
      const html = await render()
      expect(html).toContain('Hay un problema con el pago del local. Avisale al dueño.')
      expect(html).not.toContain('Ir a suscripción')
    })

    // Ruling del coordinador: un aviso es accesorio, la pantalla no. Si los
    // precios no cargan, la app sigue andando sin avisos y queda en el log.
    it('si cargar los precios tira, la pantalla se dibuja igual, sin avisos, y lo deja en el log', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      preciosDePlanes.mockRejectedValue(new Error('el plan PROFESIONAL no tiene precio vigente'))
      const sesion = enGracia('DUENO')
      exigirSesion.mockResolvedValue({ ...sesion, tenant: { ...sesion.tenant, planId: 'p-p' } })
      const html = await render()
      expect(preciosDePlanes).toHaveBeenCalled()
      expect(html).toContain('contenido')
      expect(html).not.toContain('data-aviso=')
      expect(error).toHaveBeenCalled()
      error.mockRestore()
    })
  })
})

// C1 de la review final de la rama: ticket.module.css ocultaba `:global(header)`
// y `:global(footer)` al imprimir, apuntando al layout VIEJO — el shell de este
// ciclo no emite ninguno de los dos, así que nada ocultaba el sidebar ni su
// trigger sobre el ticket térmico. Este bloque no vuelve a fijar los selectores
// a mano (eso reintroduciría el mismo modo de falla si algún día no coinciden
// con lo que el CSS realmente oculta): LEE la regla de impresión desde
// ticket.module.css y comprueba que el shell de HOY todavía emite lo que esa
// regla nombra. Un shell que cambie de etiquetas sin tocar el CSS del ticket
// pone esto en rojo, en vez de quedar en silencio hasta que alguien lo note en
// un ticket impreso.
describe('el shell sigue emitiendo lo que el ticket oculta al imprimir', () => {
  // Describe hermano del de arriba: el beforeEach de ESE describe no alcanza
  // hasta acá, así que exigirSesion() necesita su propia sesión resuelta o
  // render() se cae al desestructurar sesion.tenant.
  beforeEach(() => {
    vi.resetModules()
    funcionesDelRequest.mockImplementation(async () => ({ tiene: () => true }))
    exigirSesion.mockReset()
    exigirSesion.mockResolvedValue({
      tenant: { id: 'un-id', nombre: 'Local de prueba', estado: 'ACTIVO' },
      usuario: { id: 'otro-id', nombre: 'Quien sea', rol: 'DUENO' },
      subdominio: 'prueba',
    })
  })

  const CSS_TICKET = 'app/(app)/servicio-tecnico/[id]/ticket/ticket.module.css'

  /** Los selectores de la regla `@media print { :global(...), :global(...) { display: none } }`. */
  function selectoresDeImprimir(): string[] {
    const css = readFileSync(CSS_TICKET, 'utf8')
    // Se corta en el primer `{ display: none;` que sigue a `@media print {`:
    // es la regla que oculta el shell, antes de que el bloque siga con .hoja y
    // .corte, que no son selectores :global y no vienen al caso acá.
    const bloque = css.match(/@media print \{([\s\S]*?)\{\s*display: none;/)
    if (!bloque) {
      throw new Error(
        `${CSS_TICKET} ya no tiene una regla "@media print { ... { display: none; }" ` +
          `que oculte el shell. Si la reescribiste, actualizá este parser junto con ella.`,
      )
    }
    return [...bloque[1].matchAll(/:global\(([^)]+)\)/g)].map((m) => m[1].trim())
  }

  /**
   * Si `selector` (un selector CSS simple: una etiqueta o un atributo entre
   * corchetes) aparece en `html`. No intenta ser un motor de selectores CSS:
   * sólo entiende las dos formas que este archivo puede necesitar, y avisa en
   * vez de pasar en silencio si aparece una tercera.
   */
  function apareceEnElShell(selector: string, html: string): boolean {
    const atributo = selector.match(/^\[([a-zA-Z-]+)=['"]([^'"]+)['"]\]$/)
    if (atributo) return html.includes(`${atributo[1]}="${atributo[2]}"`)
    const etiqueta = selector.match(/^[a-zA-Z][a-zA-Z0-9]*$/)
    if (etiqueta) return new RegExp(`<${selector}[\\s>]`).test(html)
    throw new Error(
      `El selector "${selector}" de ${CSS_TICKET} no es una etiqueta ni un atributo ` +
        `simple ([attr="valor"]) — sumá un caso a apareceEnElShell() para poder verificarlo.`,
    )
  }

  it('cada selector del bloque de impresión existe en el HTML que el shell emite', async () => {
    const html = await render()
    const selectores = selectoresDeImprimir()
    // Fail-closed, mismo criterio que "no está vacía" en test/sistema-de-diseno.test.ts:
    // si el parser de arriba dejara de matchear, una lista vacía haría pasar el
    // for-of de abajo sin mirar nada.
    expect(selectores.length).toBeGreaterThan(0)
    for (const selector of selectores) {
      expect(
        apareceEnElShell(selector, html),
        `${CSS_TICKET} oculta "${selector}" al imprimir, pero el shell de hoy no lo ` +
          `emite — ese selector quedó huérfano y lo que debería ocultarse en el ` +
          `ticket térmico (el sidebar, su trigger) ya no se oculta.`,
      ).toBe(true)
    }
  })
})
