import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Navegacion, PESTANAS } from '@/components/navegacion'
import { SidebarProvider } from '@/components/ui/sidebar'
import { CLAVES_DE_PERMISO, type Permiso } from '@/lib/permisos/catalogo'
import type { Interruptor } from '@/lib/planes/funciones'

// usePathname sólo existe adentro del router de Next. Acá interesa qué
// renderiza la navegación para una ruta dada, no cómo Next la averigua.
const usePathname = vi.fn()
vi.mock('next/navigation', () => ({ usePathname: () => usePathname() }))

/**
 * `permisos` por default es el catálogo entero, que es lo que el layout le
 * pasa a un DUENO. Los casos que miran una pestaña delegable lo pasan
 * explícito: es la única forma de distinguir "no la ve porque no tiene el
 * permiso" de "no la ve porque la pestaña desapareció".
 */
async function render(
  rol: 'DUENO' | 'EMPLEADO',
  ruta: string,
  permisos: readonly Permiso[] = CLAVES_DE_PERMISO,
  facturacion = false,
  bloqueadas: readonly Interruptor[] = [],
) {
  usePathname.mockReturnValue(ruta)
  const { Navegacion } = await import('@/components/navegacion')
  // SidebarMenuButton (components/ui/sidebar.tsx) llama a useSidebar(), que
  // tira si no hay un SidebarProvider como ancestro — en la app real ese
  // ancestro lo pone el shell (Task 3), acá lo pone el test. Sin esto,
  // CUALQUIER render de Navegacion explota con "useSidebar must be used
  // within a SidebarProvider", no con una aserción que falle.
  //
  // Y tiene que importarse DINÁMICO, igual que Navegacion: con
  // vi.resetModules() en cada beforeEach, un SidebarProvider importado
  // arriba del archivo (antes del primer reset) queda armado sobre un
  // React.createContext() de una instancia vieja de sidebar.tsx. Navegacion,
  // reimportada después del reset, arrastra su propia instancia nueva del
  // mismo archivo —con su propio SidebarContext—, así que useSidebar() no
  // encuentra el Provider de arriba: son dos Context distintos con el mismo
  // nombre. Importando los dos en la misma llamada quedan atados a la misma
  // instancia del módulo.
  const { SidebarProvider } = await import('@/components/ui/sidebar')
  return renderToStaticMarkup(
    <SidebarProvider>
      <Navegacion rol={rol} permisos={permisos} facturacion={facturacion} bloqueadas={bloqueadas} />
    </SidebarProvider>,
  )
}

/** El `<a>` de una pestaña, con todo lo que tiene adentro hasta su cierre. */
function pestana(html: string, href: string): string {
  return html.match(new RegExp(`<a[^>]*href="${href}"[^>]*>.*?</a>`))?.[0] ?? ''
}

// Import dinámico y no de arriba: el archivo usa vi.resetModules() en cada
// beforeEach, así que un import de módulo quedaría apuntando a una instancia
// vieja. El nombre del helper NO es `estaActiva` a propósito — llamar
// `(await estaActiva())(...)` se lee pésimo y esconde qué se está probando.
async function traerEstaActiva() {
  return (await import('@/components/navegacion')).estaActiva
}

describe('estaActiva', () => {
  beforeEach(() => {
    vi.resetModules()
    usePathname.mockReset()
  })

  it('la ruta exacta activa la pestaña', async () => {
    const activa = await traerEstaActiva()
    expect(activa('/vender', '/vender')).toBe(true)
  })

  // Sin esto, entrar al detalle de una venta apagaría toda la navegación y
  // parecería un bug.
  it('una ruta de detalle activa su pestaña', async () => {
    const activa = await traerEstaActiva()
    expect(activa('/ventas', '/ventas/abc-123')).toBe(true)
    expect(activa('/inventario', '/inventario/nuevo')).toBe(true)
  })

  // El caso que justifica la barra en el prefijo: /vender y /ventas se
  // parecen lo suficiente como para que alguien "arregle" esto algún día.
  it('/ventas NO activa Vender, ni al revés', async () => {
    const activa = await traerEstaActiva()
    expect(activa('/vender', '/ventas')).toBe(false)
    expect(activa('/ventas', '/vender')).toBe(false)
  })

  it('un hermano con prefijo parecido no activa', async () => {
    const activa = await traerEstaActiva()
    expect(activa('/vender', '/vender-mayorista')).toBe(false)
  })
})

describe('Navegacion', () => {
  beforeEach(() => {
    vi.resetModules()
    usePathname.mockReset()
  })

  // aria-current y no una clase de CSS: es lo que un lector de pantalla
  // anuncia, y de paso es estable frente a un cambio de estilos.
  //
  // Se compara por elemento, no por substring de "href=... aria-current=...":
  // next/link (dist/client/app-dir/link.js) saca `href` de las props que
  // recibe y lo vuelve a poner recién al final, después de esparcir el resto
  // de las props — así que en el HTML final `aria-current` termina antes que
  // `href` sin importar en qué orden los escriba el componente. Es un detalle
  // interno de Link en esta versión de Next, no algo que el componente pueda
  // controlar.
  it('marca la pestaña activa con aria-current', async () => {
    const html = await render('EMPLEADO', '/inventario/nuevo')
    const inventario = html.match(/<a[^>]*href="\/inventario"[^>]*>/)?.[0] ?? ''
    const vender = html.match(/<a[^>]*href="\/vender"[^>]*>/)?.[0] ?? ''
    expect(inventario).toContain('aria-current="page"')
    expect(vender).not.toContain('aria-current="page"')
  })

  // La pestaña de Facturación tiene DOS puertas, y hacen falta las dos: es del
  // dueño (los datos fiscales son una declaración legal, no se delegan) y sólo
  // existe si Arándano tiene encendida la facturación. En producción queda
  // apagada hasta que haya certificado de producción (spec 2026-11-29,
  // decisión 15), y un ítem que lleva a "todavía no está disponible" sería
  // ruido en el menú de todos los locales.
  it('con la facturación encendida, un dueño ve Facturación', async () => {
    const html = await render('DUENO', '/vender', CLAVES_DE_PERMISO, true)
    expect(html).toContain('href="/facturacion"')
  })

  it('con la facturación apagada, ni el dueño la ve', async () => {
    const html = await render('DUENO', '/vender', CLAVES_DE_PERMISO, false)
    expect(html).not.toContain('href="/facturacion"')
  })

  it('un empleado no ve Facturación ni con la facturación encendida', async () => {
    const html = await render('EMPLEADO', '/vender', CLAVES_DE_PERMISO, true)
    expect(html).not.toContain('href="/facturacion"')
  })

  it('un dueño ve Usuarios', async () => {
    const html = await render('DUENO', '/vender')
    expect(html).toContain('href="/usuarios"')
  })

  it('un empleado no ve Usuarios', async () => {
    const html = await render('EMPLEADO', '/vender')
    expect(html).not.toContain('href="/usuarios"')
  })

  it('están las seis pestañas que ve cualquiera', async () => {
    // Sin ningún permiso otorgado: son las que no dependen de ninguno.
    const html = await render('EMPLEADO', '/vender', [])
    // Vender, Ventas, Inventario, Clientes, Servicio Técnico y Plan canje.
    // Usuarios y Dashboard no: son del dueño. Formas de pago tampoco: pide
    // PLANES_PAGO. Plan canje sí, sin CANJE_VALORES: la calculadora es de
    // cualquiera, y ese permiso abre la tabla, no la pestaña. Clientes
    // también: el vendedor los crea al cobrar; exportar y borrar, que son del
    // dueño, viven adentro.
    for (const href of ['/vender', '/ventas', '/inventario', '/clientes', '/servicio-tecnico', '/plan-canje']) {
      expect(html).toContain(`href="${href}"`)
    }
  })

  // Las dos direcciones, igual que Usuarios: sin el caso positivo, una pestaña
  // borrada de PESTANAS pasaría el negativo en verde.
  //
  // No se delega con un permiso, se cierra con `soloDueno`: el tablero agrega
  // la facturación del local, y el dueño del producto decidió (2026-09-03) que
  // eso no se reparte. La otra mitad del gate va en la página y en su acción
  // de exportar — esconder la pestaña no defiende de tipear la URL.
  it('un dueño ve Dashboard', async () => {
    const html = await render('DUENO', '/vender')
    expect(html).toContain('href="/dashboard"')
  })

  it('un empleado no ve Dashboard', async () => {
    const html = await render('EMPLEADO', '/vender')
    expect(html).not.toContain('href="/dashboard"')
  })

  // Lo mismo para el historial de cierres de caja (ciclo del arqueo,
  // 2026-10-18): las diferencias de caja de cada empleado son información de
  // gestión. Las dos direcciones, por lo mismo que Dashboard. La página
  // re-exige con exigirDuenio() (app/(app)/caja/page.test.tsx).
  it('un dueño ve Caja', async () => {
    const html = await render('DUENO', '/vender')
    expect(html).toContain('href="/caja"')
  })

  it('un empleado no ve Caja', async () => {
    const html = await render('EMPLEADO', '/vender')
    expect(html).not.toContain('href="/caja"')
  })

  // Las dos direcciones de la pestaña delegable. Sin el caso positivo, un
  // filtro que la escondiera siempre pasaría el negativo en verde.
  it('un empleado sin PLANES_PAGO no ve Formas de pago', async () => {
    const html = await render('EMPLEADO', '/vender', [])
    expect(html).not.toContain('href="/formas-de-pago"')
  })

  it('un empleado con PLANES_PAGO sí la ve', async () => {
    const html = await render('EMPLEADO', '/vender', ['PLANES_PAGO'])
    expect(html).toContain('href="/formas-de-pago"')
  })

  // El dueño la ve sin ninguna fila en usuario_permisos: el layout le pasa el
  // catálogo entero, que es lo que `render` usa por default.
  it('el dueño ve Formas de pago', async () => {
    const html = await render('DUENO', '/vender')
    expect(html).toContain('href="/formas-de-pago"')
  })

  // Un permiso que no es el de esta pestaña no la destraba: sin este caso, un
  // filtro que mirara `permisos.length` en vez del permiso concreto pasaría.
  it('otro permiso cualquiera no destraba Formas de pago', async () => {
    const html = await render('EMPLEADO', '/vender', ['COSTOS'])
    expect(html).not.toContain('href="/formas-de-pago"')
  })

  // La ficha de un cliente cuelga de /clientes, como /ventas/<id> de Ventas.
  it('la ficha de un cliente deja Clientes subrayado', async () => {
    const activa = await traerEstaActiva()
    expect(activa('/clientes', '/clientes/0190a8f2-0000-7000-8000-000000000000')).toBe(true)
  })

  // La tabla de valores cuelga de /plan-canje: entrar a editarla no puede
  // apagar la pestaña de la que se vino.
  it('/plan-canje/valores deja Plan canje subrayado', async () => {
    const activa = await traerEstaActiva()
    expect(activa('/plan-canje', '/plan-canje/valores')).toBe(true)
  })

  // El detalle de una orden y el ticket cuelgan de /servicio-tecnico, así que
  // tienen que dejar esa pestaña subrayada, igual que /ventas/<id> con Ventas.
  it('el detalle de una orden deja subrayada Servicio Técnico', async () => {
    const activa = await traerEstaActiva()
    expect(activa('/servicio-tecnico', '/servicio-tecnico/abc-123')).toBe(true)
    // Y el ticket, que cuelga un nivel más abajo.
    expect(activa('/servicio-tecnico', '/servicio-tecnico/abc-123/ticket')).toBe(true)
  })

  // Frágil a propósito, y por eso va con su motivo escrito: las pestañas no
  // tenían focus-visible y quedaban con el outline del navegador, sobre un
  // producto que se opera con teclado en un mostrador. Mide sobre los SEIS
  // <a> reales, no sobre el HTML entero: `focus-visible:ring-2` es parte fija
  // de sidebarMenuButtonVariants (components/ui/sidebar.tsx), así que aparece
  // en el HTML pase lo que pase adentro del botón — un toContain() sobre el
  // string completo pasaría igual aunque `asChild` no forwardeara la clase al
  // ancla, o aunque sólo una de las seis la tuviera. Contando por elemento es
  // lo único que de verdad impide que el anillo desaparezca en un refactor de
  // estilos sin que nada se queje. Si cambia el nombre de la utilidad de
  // Tailwind, se actualiza acá: ése es el costo y se paga.
  it('cada pestaña lleva anillo de foco propio', async () => {
    const html = await render('DUENO', '/vender', CLAVES_DE_PERMISO, true)
    const anclas = html.match(/<a\b[^>]*>/g) ?? []
    // Derivado de PESTANAS y no un número a mano: un dueño ve TODAS, así que
    // el conteo esperado es la longitud del array. Un número acá queda viejo el
    // día que alguien agrega una pestaña, y el caso pasa a no verificar nada.
    expect(anclas).toHaveLength(PESTANAS.length)
    // Y TODAS llevan el anillo, no todas menos una.
    expect(anclas.filter((a) => a.includes('focus-visible:ring-2'))).toHaveLength(PESTANAS.length)
  })

  // Los íconos los nombra design/arandano.pen. No son decoración: en un
  // sidebar de 248 px son lo que hace la entrada reconocible de reojo, que es
  // como se opera un mostrador. Van con aria-hidden porque el rótulo de al lado
  // ya dice lo mismo, y anunciarlo dos veces es peor que no anunciarlo.
  it('cada pestaña lleva su ícono, y el ícono no se anuncia', async () => {
    // El resto de los casos de este describe llaman a render(), que setea
    // este mock y envuelve en SidebarProvider antes de renderizar. Éste llama
    // a renderToStaticMarkup() directo (no le importa la ruta, sólo los
    // íconos), pero Navegacion sigue necesitando las dos cosas: usePathname()
    // devolviendo un string —si no, estaActiva() explota contra
    // `undefined.startsWith`— y un SidebarProvider como ancestro —si no,
    // SidebarMenuButton explota con "useSidebar must be used within a
    // SidebarProvider". Ninguna de las dos es la aserción que el caso quiere
    // probar, así que ninguna se deja como falla de la aserción.
    usePathname.mockReturnValue('/vender')
    const html = renderToStaticMarkup(
      <SidebarProvider>
        <Navegacion rol="DUENO" permisos={CLAVES_DE_PERMISO} facturacion />
      </SidebarProvider>,
    )
    const svgs = html.match(/<svg[^>]*aria-hidden="true"[^>]*>/g) ?? []
    expect(svgs).toHaveLength(PESTANAS.length)
  })
})

/**
 * Funciones por plan (Task 5): una pestaña cuya función no está en el plan del
 * local se dibuja con candado y SIGUE llevando a su página, que es la que
 * muestra el bloqueo. Lo bloqueado se ve, no se esconde: esconderla le
 * sacaría al dueño la única pista de que existe y de en qué plan está.
 *
 * Las dos direcciones en cada pestaña: sin el caso sin candado, un candado
 * dibujado siempre pasaría el con candado en verde.
 */
describe('Navegacion: las pestañas según el plan', () => {
  beforeEach(() => {
    vi.resetModules()
    usePathname.mockReset()
  })

  it.each([
    ['/bot', 'bot'],
    ['/dashboard', 'reportes'],
    ['/facturacion', 'arca'],
  ] as const)('%s sin %s: se ve, con candado, y sigue llevando a su página', async (href, funcion) => {
    const html = await render('DUENO', '/vender', CLAVES_DE_PERMISO, true, [funcion])
    const a = pestana(html, href)
    expect(a, `no se dibujó la pestaña ${href}`).not.toBe('')
    expect(a).toContain('data-bloqueada="true"')
    expect(a).toContain('No incluido en tu plan')
  })

  it.each(['/bot', '/dashboard', '/facturacion'])('%s con la función: sin candado', async (href) => {
    const html = await render('DUENO', '/vender', CLAVES_DE_PERMISO, true, [])
    const a = pestana(html, href)
    expect(a).not.toBe('')
    expect(a).not.toContain('data-bloqueada')
    expect(a).not.toContain('No incluido en tu plan')
  })

  // El candado es de UNA función, no de todas: sin bot, el dashboard y la
  // facturación siguen abiertos.
  it('el candado de una función no alcanza a las otras', async () => {
    const html = await render('DUENO', '/vender', CLAVES_DE_PERMISO, true, ['bot'])
    expect(pestana(html, '/dashboard')).not.toContain('data-bloqueada')
    expect(pestana(html, '/facturacion')).not.toContain('data-bloqueada')
    expect(pestana(html, '/vender')).not.toContain('data-bloqueada')
  })

  // El plan se SUMA a las otras puertas, no las reemplaza: un ítem que el rol,
  // el permiso o el entorno esconden sigue escondido, con o sin plan.
  it('el plan no destapa lo que el rol, el permiso o el entorno esconden', async () => {
    expect(await render('DUENO', '/vender', CLAVES_DE_PERMISO, false, ['arca'])).not.toContain('href="/facturacion"')
    expect(await render('EMPLEADO', '/vender', [], true, ['bot', 'reportes'])).not.toContain('href="/bot"')
    expect(await render('EMPLEADO', '/vender', [], true, ['bot', 'reportes'])).not.toContain('href="/dashboard"')
  })
})
