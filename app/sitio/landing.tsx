import type { BaseDeTenant } from './entrar'
import type { IncluyeDePlanes, PreciosDeLista } from './datos'
import { Formulario } from './formulario'
import { Hero } from './hero'
import { Nav, Pie } from './nav'
import { BarraDeProgreso, ProveedorDeMovimiento } from './movimiento'
import { Modulos, Rubros, Planes, Cierre } from './secciones'
import { Video } from './video'

/**
 * El sitio público del ápex.
 *
 * Vive acá y no en una ruta propia porque el ápex llega por DNS y no por path:
 * `app/page.tsx` es el único lugar donde se lo puede atender. Este directorio no
 * tiene page.tsx, así que no crea ninguna ruta — es composición, igual que
 * formularios.tsx en las pantallas de la aplicación.
 *
 * `base`, `whatsapp` y `precios` entran por props y no se leen del entorno ni
 * de la base acá: así el componente es probable sin tocar process.env ni
 * Postgres, y el único lugar que sabe de dónde salen esos valores es la página.
 *
 * OCHO SECCIONES: Nav, Hero, Video, Módulos, Rubros, Planes, Cierre y Pie. El
 * rediseño las había dejado en siete al sacar `Muestra` —la copia del carrito
 * para el teléfono que el ciclo móvil había sumado entre Hero y Módulos—:
 * `Retrato` sirve ahora los dos anchos desde un solo árbol, así que ya no hay
 * dos versiones del mismo carrito que mantener sincronizadas ni el mismo dato
 * renderizado dos veces en el DOM de cada request. La octava de hoy es otra:
 * el Video, que la maqueta dibujó el 2026-11-02 en ese mismo lugar.
 *
 * Las secciones se reparten en cinco archivos y no en uno solo de 764 líneas:
 * `./nav` (el marco), `./hero`, `./video` (con su reproductor en
 * `./reproductor`), `./secciones` (las cuatro de contenido) y `./base` (lo que
 * comparten). El contenido en sí —qué módulos, qué rubros,
 * qué planes— vive en `./datos`, aparte del marcado.
 */
export function Landing({
  base,
  whatsapp,
  precios,
  incluye,
}: {
  base: BaseDeTenant
  whatsapp: string
  /** Los vigentes de `precios_de_plan`, que lee la página (ver `Planes`). */
  precios: PreciosDeLista
  /** Lo que da cada plan, del catálogo, que también lee la página. */
  incluye?: IncluyeDePlanes
}) {
  return (
    // bg-card, no sólo min-h-full: el .pen pinta el frame raíz (vDLU8) con
    // $ar-surface y sólo DOS secciones (Módulos, Planes) con $ar-bg. El
    // <body> de app/globals.css es bg-background, así que sin este fondo
    // propio la página entera terminaría en el gris de fondo y las dos
    // declaraciones bg-background de Módulos/Planes no pintarían nada
    // distinto de lo que ya hay.
    <ProveedorDeMovimiento>
      <div className="min-h-full bg-card">
        <BarraDeProgreso />
        <Nav base={base} />

        <main>
          <Hero whatsapp={whatsapp} />
          <Video />
          <Modulos />
          <Rubros />
          <Planes precios={precios} incluye={incluye} />
          <Cierre whatsapp={whatsapp}>
            {/* variante="oscura": este Formulario vive sobre la franja --marca
                del Cierre, no sobre un fondo claro como el del Hero. */}
            <Formulario whatsapp={whatsapp} variante="oscura" />
          </Cierre>
        </main>

        <Pie whatsapp={whatsapp} />
      </div>
    </ProveedorDeMovimiento>
  )
}
