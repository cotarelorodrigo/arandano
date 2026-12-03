'use client'

import Link from 'next/link'
import {
  ArrowLeftRight, Bot, Contact, CreditCard, FileCheck, LayoutDashboard, Lock, Package, ReceiptText, ShoppingCart, Users,
  Wallet, Wrench,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { usePathname } from 'next/navigation'
import type { RolUsuario } from '@/lib/auth/sesion'
import type { Permiso } from '@/lib/permisos/catalogo'
import type { Interruptor } from '@/lib/planes/funciones'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'

// Las pestañas de la aplicación, en un solo lugar.
type Pestana = {
  href: string
  texto: string
  icono: LucideIcon
  soloDueno?: boolean
  /**
   * La pestaña se muestra si la sesión tiene este permiso. Un DUENO los tiene
   * todos (ver lib/permisos/guarda.ts), así que no necesita una fila en
   * `usuario_permisos` para verla — el layout se los arma sin consultar nada.
   *
   * Es distinto de `soloDueno`, que no se delega nunca: esto es una capacidad
   * que el dueño PUEDE repartir, y aquello una que no.
   */
  permiso?: Permiso
  /**
   * La pestaña sólo existe si Arándano tiene encendida la facturación
   * electrónica (`facturacionDisponible()`, que el layout de servidor le pasa
   * a `<Navegacion>` porque sólo él puede leer `process.env`). No es un permiso
   * ni un rol: es si la capacidad existe en este entorno.
   */
  soloConFacturacion?: boolean
  /**
   * La función del plan que la pantalla necesita (funciones por plan, Task 5).
   * Sin ella la pestaña NO se esconde: se dibuja con candado y sigue llevando
   * a su página, que muestra en qué plan está. Lo bloqueado se ve — es la
   * única pista que tiene el dueño de que existe.
   *
   * Se suma a las otras puertas, no las reemplaza: lo que el rol, el permiso o
   * el entorno esconden sigue escondido.
   */
  funcion?: Interruptor
}

/**
 * Exportado sólo para que `navegacion.test.tsx` derive sus conteos de acá en
 * vez de llevar un número a mano. Este repo ya pagó tres veces el peaje de un
 * conteo escrito en un test ("2 de 6 permisos", el número de pantallas de la
 * maqueta): queda viejo en el ciclo siguiente y nadie se entera.
 */
export const PESTANAS: Pestana[] = [
  { href: '/vender', texto: 'Vender', icono: ShoppingCart },
  { href: '/ventas', texto: 'Ventas', icono: ReceiptText },
  // Tercera, entre Ventas e Inventario: es donde la pone el frame
  // Shell/Sidebar. El ítem de /bot NO se mueve ni se saca aunque la maqueta no
  // lo dibuje — ese frame es anterior al ciclo del bot, y el silencio de un
  // frame no es una instrucción de borrar.
  // `soloDueno` y no un permiso delegable: el tablero agrega la facturación
  // del local en una pantalla, y el dueño del producto decidió (2026-09-03)
  // que eso no se reparte — así que no hay switch que otorgar en /usuarios.
  // Esconder la pestaña es sólo una de las tres puertas: la página y
  // `exportarVentas` re-exigen por su cuenta, porque la URL se tipea y una
  // server action es un endpoint.
  { href: '/dashboard', texto: 'Dashboard', icono: LayoutDashboard, soloDueno: true, funcion: 'reportes' },
  // El historial de cierres de caja (ciclo del arqueo, 2026-10-18). Al lado
  // del tablero porque es lo mismo para el dueño: información de gestión.
  // `soloDueno` y no un permiso delegable, por la misma decisión que
  // /dashboard: las diferencias de caja de cada empleado no se reparten. La
  // página re-exige con `exigirDuenio()`, porque la URL se tipea. Abrir,
  // cerrar y registrar movimientos NO viven acá sino en /vender, y ésos sí
  // son de cualquiera del local.
  { href: '/caja', texto: 'Caja', icono: Wallet, soloDueno: true },
  { href: '/inventario', texto: 'Inventario', icono: Package },
  // Visible para todos y sin permiso, en todo tenant: cualquier negocio tiene
  // clientes, y el vendedor los crea al cobrar (spec
  // 2026-10-18-clientes-design.md, decisiones 3 y 4). Lo del dueño —exportar
  // y borrar— vive adentro, re-exigido por cada action.
  { href: '/clientes', texto: 'Clientes', icono: Contact },
  // Fija y visible en TODO tenant, incluido el que no hace servicio técnico.
  // Es deuda consciente y está escrita en el spec con su vencimiento: cuando
  // exista el registry de módulos, esta entrada sale de TenantModule. El
  // disparador es el primer tenant de un rubro sin servicio técnico.
  { href: '/servicio-tecnico', texto: 'Servicio Técnico', icono: Wrench },
  // Fija y visible en TODO tenant, con la misma deuda consciente que
  // /servicio-tecnico de arriba: cuando exista el registry de módulos/presets,
  // el preset decide si aparece (spec 2026-10-18-plan-canje-design.md,
  // decisión 1). Hasta entonces la ve también un kiosco que no toma usados, y
  // ahí sólo muestra una calculadora con la tabla vacía. Sin `permiso`: la
  // calculadora es de cualquiera del local; lo que pide CANJE_VALORES es la
  // tabla, a la que se entra desde la propia calculadora.
  { href: '/plan-canje', texto: 'Plan canje', icono: ArrowLeftRight },
  { href: '/formas-de-pago', texto: 'Formas de pago', icono: CreditCard, permiso: 'PLANES_PAGO' },
  // `/bot` y no `/whatsapp`: CLAUDE.md promete el bot en "WhatsApp/Instagram",
  // así que el día que entre el segundo canal la ruta no se renombra. El rótulo
  // sí nombra WhatsApp, que es lo que hoy hace.
  { href: '/bot', texto: 'Bot de WhatsApp', icono: Bot, permiso: 'BOT', funcion: 'bot' },
  { href: '/usuarios', texto: 'Usuarios', icono: Users, soloDueno: true },
  // Los datos fiscales del local y la delegación en ARCA (spec
  // 2026-11-29-facturacion-arca-design.md, decisión 5). `soloDueno` porque es
  // una declaración legal: misma regla que /usuarios, no se delega.
  // `soloConFacturacion` porque en producción la facturación queda apagada
  // hasta que Arándano tenga su certificado, y un ítem que lleva a "todavía
  // no está disponible" es ruido en el menú de todos los locales. La página
  // repite las dos puertas: la URL se tipea.
  {
    href: '/facturacion',
    texto: 'Facturación',
    icono: FileCheck,
    soloDueno: true,
    soloConFacturacion: true,
    funcion: 'arca',
  },
]

/**
 * Por PREFIJO y no por igualdad: /ventas/<id> tiene que dejar Ventas
 * subrayado, o entrar al detalle de una venta apagaría toda la navegación.
 *
 * La barra del segundo caso no es cosmética: sin ella, `/vender-mayorista`
 * activaría Vender. Y es también lo que mantiene separados /vender y /ventas,
 * que se parecen lo suficiente como para tentar a alguien a comparar por los
 * primeros caracteres.
 */
export function estaActiva(href: string, ruta: string): boolean {
  return ruta === href || ruta.startsWith(`${href}/`)
}

/**
 * Es componente de CLIENTE desde el ciclo del home: la pestaña activa sale de
 * usePathname(), y un layout de servidor no puede saber en qué ruta está. No
 * cuesta nada sin JavaScript — Next renderiza los componentes de cliente en el
 * servidor para el HTML inicial, así que el subrayado sale correcto en la
 * primera carga, y cada navegación sin JS es una carga completa que vuelve a
 * salir correcta.
 *
 * Vivía acá porque tenía dos consumidores (el layout del grupo y app/page.tsx).
 * Desde que `/` redirige a /vender le quedó uno solo, y se queda igual por dos
 * motivos nuevos: es 'use client' —el layout no lo es— y es el punto de
 * extensión que CLAUDE.md promete para el registry de módulos. Cuando exista
 * Órdenes de Trabajo, sus pestañas entran por esta lista.
 */
export function Navegacion({
  rol,
  permisos,
  facturacion = false,
  bloqueadas = [],
}: {
  rol: RolUsuario
  permisos: readonly Permiso[]
  /** Si la facturación electrónica está encendida. `false` por defecto: falla
   *  cerrado, igual que el módulo. */
  facturacion?: boolean
  /** Las funciones que el plan del local no tiene; sus pestañas llevan
   *  candado. Las resuelve el layout (`funcionesDelRequest`). Vacío por
   *  default, y acá no es fallar abierto: el candado es sólo la señal, y la
   *  puerta de verdad la cierran la página y cada acción en el servidor. */
  bloqueadas?: readonly Interruptor[]
}) {
  const ruta = usePathname()

  return (
    // gap-0.5 (2 px) es el frame `Nav` de design/arandano.pen (Shell/Sidebar):
    // SidebarMenu trae gap-0 por default, y sin pisarlo los ítems quedaban
    // pegados uno contra el otro.
    <SidebarMenu className="gap-0.5">
      {PESTANAS.filter(
        (p) =>
          (!p.soloDueno || rol === 'DUENO') &&
          (!p.permiso || permisos.includes(p.permiso)) &&
          (!p.soloConFacturacion || facturacion),
      ).map((p) => {
        const activa = estaActiva(p.href, ruta)
        const bloqueada = p.funcion !== undefined && bloqueadas.includes(p.funcion)
        return (
          <SidebarMenuItem key={p.href}>
            {/* isActive pinta el fondo y el color; aria-current es lo que un
                lector de pantalla anuncia. Los dos, siempre: el layout viejo ya
                los tenía a los dos y no se pierde nada en la mudanza. */}
            {/* Geometría del ítem, contra el frame `Nav/*` de Shell/Sidebar en
                design/arandano.pen: padding [9,12], gap 11 entre ícono y
                rótulo, cornerRadius 9, ícono 17×17, peso 600 activo / 500
                inactivo. shadcn trae p-2 gap-2 rounded-md [&_svg]:size-4 y sólo
                pinta font-medium (500) en el activo — nada en el inactivo.
                h-auto porque size="default" fija h-8 (32 px), y 9+9 de padding
                sobre un ícono de 17 no entra ahí: el ítem tiene que poder
                crecer. p-[9px] y no py-[9px]: sólo un p-* completo pisa el
                p-2 de base (twMerge no funde ejes sueltos con el atajo); el
                px-3 de al lado gana el horizontal igual, por el orden real de
                Tailwind en la hoja de estilos. */}
            <SidebarMenuButton
              asChild
              isActive={activa}
              className="h-auto gap-[11px] rounded-[9px] p-[9px] px-3 font-medium data-active:font-semibold [&_svg]:size-[17px]"
            >
              <Link
                href={p.href}
                aria-current={activa ? 'page' : undefined}
                data-bloqueada={bloqueada ? 'true' : undefined}
              >
                <p.icono aria-hidden="true" />
                <span>{p.texto}</span>
                {/* El candado al final del renglón, chico y en gris: dice
                    "esto no está en tu plan" sin competir con el ícono de la
                    pestaña. `size-[13px]!` porque el `[&_svg]:size-[17px]` del
                    botón le gana por especificidad a cualquier size suelto. El
                    texto oculto es lo que oye un lector de pantalla: el ícono
                    va con aria-hidden como todos los de esta lista. */}
                {bloqueada ? (
                  <>
                    <Lock aria-hidden="true" className="ml-auto size-[13px]! text-muted-foreground" />
                    <span className="sr-only">No incluido en tu plan</span>
                  </>
                ) : null}
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )
      })}
    </SidebarMenu>
  )
}
