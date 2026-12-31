/* eslint-disable @next/next/no-img-element -- las fotos van como <img> llano,
   igual que en la página de Juice: object-fit y los tamaños los decide su CSS,
   y next/image metería un wrapper y estilos propios que la cambiarían. */
import type { ReactNode } from 'react'
import { Personaje } from '@/components/marca/personaje'
import { c } from './clases'
import {
  A_MEDIDA, MODULOS, PLANES, RUBROS, SECTORES, avisoDeRubro, montoDeLista,
  type IncluyeDePlanes, type PreciosDeLista,
} from './datos'
import { DialogoDeCuenta, type BaseDeTenant } from './entrar'
import { DialogoDePrueba } from './formulario'
import { AbrirCuenta, AbrirPrueba, Efectos, PanelDeVentas, ProveedorDeDialogos } from './interacciones'
import { CAJA_DEL_DIA, PRODUCTOS_EN_STOCK, STOCK_DE_REPUESTOS } from './muestra'
import { DIAS_DE_TRIAL } from '@/lib/suscripcion/acceso'
import type { Interruptor } from '@/lib/planes/funciones'
import { PROXIMAMENTE, esProxima } from '@/lib/planes/proximamente'

/**
 * A dónde lleva "probar": el registro público (spec
 * 2026-12-19-registro-publico-design). Un `<a>` llano y no un botón que abre
 * algo: anda sin JavaScript, y es una navegación de verdad a otra página.
 */
const REGISTRO = '/registro'

/** El texto de la invitación principal, con los días de la única fuente. */
const PROBAR_GRATIS = `Probar ${DIAS_DE_TRIAL} días gratis`

/**
 * El sitio público del ápex, como lo diseñó Juice el 2026-12-14.
 *
 * Vive acá y no en una ruta propia porque el ápex llega por DNS y no por path:
 * `app/page.tsx` es el único lugar donde se lo puede atender.
 *
 * EL DISEÑO NO SE TOCA. Marcado, clases y copy son los de la página de Juice
 * (landing.module.css cuenta cómo se trajo su CSS). Lo que cambió respecto de
 * ella son HECHOS, no diseño, y cada cambio está escrito donde vive el dato:
 * los precios y lo que incluye cada plan salen de la base; el plan destacado,
 * los módulos y los rubros, de `./datos`; los números de ejemplo, de
 * `./muestra`. Además: la marca es el personaje de Arándano y no el ícono que
 * dibujó Juice; el menú perdió "Historias" y "Blog", que no existen; el pie
 * perdió Instagram, Facebook y LinkedIn, que no son cuentas nuestras, y su
 * WhatsApp va a `wa.me` en vez de al formulario. Y desde el registro público
 * (2026-12-19) las invitaciones a probar llevan a `/registro` en vez de abrir
 * el formulario de contacto, que quedó de secundario en el Cierre.
 *
 * `base`, `whatsapp`, `precios` e `incluye` entran por props y no se leen del
 * entorno ni de la base acá: así el componente se prueba sin process.env ni
 * Postgres, y el único lugar que sabe de dónde salen es la página.
 */
export function Landing({
  base,
  whatsapp,
  precios,
  incluye = {},
}: {
  base: BaseDeTenant
  whatsapp: string
  /** Los vigentes de `precios_de_plan`. Un plan sin precio no se ofrece. */
  precios: PreciosDeLista
  /** Lo que da cada plan, del catálogo de funciones. */
  incluye?: IncluyeDePlanes
}) {
  return (
    <ProveedorDeDialogos>
      <div className={c('sitio')} data-sitio>
        <Hero />
        <Rubros />
        <Introduccion />
        <Funciones />
        <PanelDeStock />
        <Modulos />
        <Sectores />
        <Productos />
        <Precios precios={precios} incluye={incluye} />
        <Cierre />
        <Pie whatsapp={whatsapp} />
        <DialogoDePrueba whatsapp={whatsapp} />
        <DialogoDeCuenta base={base} />
        <Efectos />
      </div>
    </ProveedorDeDialogos>
  )
}

function Hero() {
  return (
    <section className={c('hero')} id="inicio" data-hero>
      <img
        src="/sitio/hero.jpg"
        alt="Persona sentada en un cajón de madera entre cajas de cartón en un depósito mirando el celular"
        className={c('hero-bg')}
      />
      <div className={c('hero-scrim')} aria-hidden="true" />

      <header className={c('site-header')}>
        <div className={c('header-left')}>
          <a href="#inicio" className={c('brand')} aria-label="Arándano inicio">
            {/* El personaje de la marca en el lugar y al tamaño del ícono que
                dibujó Juice (38px): la marca es un hecho, no una elección de
                diseño. La variante oscura, porque va sobre la foto. */}
            <Personaje variante="oscuro" ancho={38} className={c('brand-mark')} />
            <span>Arándano</span>
          </a>

          <nav className={c('main-nav')} aria-label="Navegación principal">
            <a href="#modulos" className={c('nav-link')}>
              Módulos
            </a>
            <a href="#precios" className={c('nav-link')}>
              Precios
            </a>
          </nav>
        </div>

        <div className={c('header-actions')}>
          <AbrirCuenta className={c('nav-link')}>Ya tengo cuenta</AbrirCuenta>
          <a href={REGISTRO} data-clic="probar" data-lugar="encabezado" className={c('pill pill-coral')}>
            ¡Empezá gratis!
          </a>
        </div>
      </header>

      <div className={c('hero-body')}>
        <div className={c('hero-copy')}>
          <h1 className={c('hero-title')}>
            <span className={c('hero-line-mask')}>
              <span className={c('hero-line')}>Todo el</span>
            </span>{' '}
            <span className={c('hero-line-mask')}>
              <span className={c('hero-line')}>local en un</span>
            </span>{' '}
            <span className={c('hero-line-mask')}>
              <span className={c('hero-line')}>solo lugar</span>
            </span>
          </h1>
          <p className={c('hero-subline')}>
            Ventas, stock, caja en pesos y dólares, clientes y órdenes de trabajo en un solo lugar. Elegí los módulos
            según tu rubro y activá los que necesitás.
          </p>
          <div className={c('hero-ctas')}>
            <a href={REGISTRO} data-clic="probar" data-lugar="hero" className={c('pill pill-coral')}>
              {PROBAR_GRATIS}
            </a>
            <a href="#empezar" className={c('hero-demo-link')}>
              Probar con datos de ejemplo
            </a>
          </div>
        </div>

        <PanelDeVentas variante="hero" />
      </div>
    </section>
  )
}

/** Un ícono de rubro: el trazo de 1.2 de Juice, en 24×24. */
function Trazo({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

/**
 * Los íconos de los doce rubros, por título. Son los de Juice, salvo
 * "Electricista y plomería" —Juice había puesto "Gastronomía", que es un
 * módulo y no un rubro (ver RUBROS en ./datos)—, dibujado con el mismo trazo.
 */
const ICONOS_DE_RUBRO: Record<string, ReactNode> = {
  'Celulares y servicio técnico': (
    <>
      <rect x="6" y="2" width="12" height="20" rx="2" />
      <line x1="12" y1="18" x2="12.01" y2="18" />
    </>
  ),
  'Kiosco y autoservicio': (
    <>
      <path d="M5 11h14l-1.5 9h-11z" />
      <path d="M9 11l3-6 3 6" />
      <line x1="3" y1="11" x2="21" y2="11" />
    </>
  ),
  'Ropa e indumentaria': <path d="M20 7l-4-3h-2a2 2 0 0 1-4 0H8L4 7l2 4 2-1v10h8V10l2 1 2-4z" />,
  Ferretería: (
    <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4l-5.6 5.6a1.5 1.5 0 0 0 2.1 2.1l5.6-5.6a4 4 0 0 0 5.4-5.4l-2.1 2.1-2.1-2.1 2.1-2.1z" />
  ),
  'Pet shop': (
    <>
      <path d="M4 13h16l2 6H2l2-6z" />
      <path d="M7 13c1-2.5 3-4 5-4s4 1.5 5 4" />
    </>
  ),
  Dietética: (
    <>
      <rect x="7" y="7" width="10" height="14" rx="2" />
      <rect x="8" y="3" width="8" height="4" rx="1" />
      <line x1="12" y1="11" x2="12" y2="17" />
      <line x1="9" y1="14" x2="15" y2="14" />
    </>
  ),
  'Peluquería y estética': (
    <>
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <line x1="20" y1="4" x2="8.12" y2="15.88" />
      <line x1="14.47" y1="14.48" x2="20" y2="20" />
      <line x1="8.12" y1="8.12" x2="12" y2="12" />
    </>
  ),
  Veterinaria: (
    <>
      <circle cx="7" cy="9" r="1.8" />
      <circle cx="12" cy="6.5" r="1.8" />
      <circle cx="17" cy="9" r="1.8" />
      <path d="M8 16.5c0-2.2 1.8-4 4-4s4 1.8 4 4a2.5 2.5 0 0 1-2.5 2.5h-3A2.5 2.5 0 0 1 8 16.5z" />
    </>
  ),
  'Taller mecánico': (
    <>
      <rect x="2" y="6" width="13" height="10" rx="1" />
      <path d="M15 9h4l3 3v4h-7V9z" />
      <circle cx="6.5" cy="17.5" r="2" />
      <circle cx="18.5" cy="17.5" r="2" />
    </>
  ),
  'Electricista y plomería': <path d="M13 2L4.5 13.5H12L11 22l8.5-11.5H12L13 2z" />,
  Consultorio: (
    <>
      <path d="M6 4v5a4 4 0 0 0 8 0V4" />
      <path d="M10 13v3a4 4 0 0 0 8 0v-2" />
      <circle cx="18" cy="12" r="2" />
    </>
  ),
  'Bar y cafetería': (
    <>
      <path d="M7 4h10l-1.5 16h-7L7 4z" />
      <line x1="7.5" y1="9" x2="16.5" y2="9" />
    </>
  ),
}

function Rubros() {
  return (
    <section className={c('trades-section')}>
      <div className={c('container')}>
        <h2 className={c('section-heading trades-heading')}>
          Gestioná tu negocio
          <br />
          online, sin fricciones
        </h2>
        <div className={c('trades-row')} data-reveal data-escalonado>
          {RUBROS.map((rubro) => (
            <div key={rubro.titulo} className={c('trade-disc')} title={rubro.titulo}>
              <Trazo>{ICONOS_DE_RUBRO[rubro.titulo]}</Trazo>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

function Introduccion() {
  return (
    <section className={c('intro-section')}>
      <div className={c('container')}>
        <div className={c('intro-grid')}>
          <img
            src="/sitio/intro-chat.jpg"
            alt="Mano sosteniendo un teléfono mostrando un chat en el interior de un local"
            className={c('intro-photo')}
            loading="lazy"
          />
          <div className={c('intro-center')}>
            <p className={c('intro-text')}>
              Antes dependías de la memoria, de WhatsApp y de un Excel que nadie actualizaba. Hoy todo tu negocio vive
              en un solo lugar: simple, claro y hecho para que funcione sin fricciones.
            </p>
            <a href="#funciones" className={c('pill pill-dark')}>
              Descubrí cómo funciona
            </a>
          </div>
          <img
            src="/sitio/intro-mostrador.jpg"
            alt="Comerciante con chomba verde apoyado en un mostrador de madera con un celular y una planilla"
            className={c('intro-photo')}
            loading="lazy"
          />
        </div>
      </div>
    </section>
  )
}

function FilaDeFuncion({
  etiqueta,
  titulo,
  cuerpo,
  imagen,
  alt,
  children,
}: {
  etiqueta: string
  titulo: [string, string]
  cuerpo: string
  imagen: string
  alt: string
  children: ReactNode
}) {
  return (
    <div className={c('feature-row')} data-reveal>
      <div>
        <div className={c('feature-eyebrow')}>{etiqueta}</div>
        <h3 className={c('feature-title')}>
          {titulo[0]}
          <br />
          {titulo[1]}
        </h3>
        <p className={c('feature-body')}>{cuerpo}</p>
      </div>
      <div className={c('feature-visual')}>
        <img src={imagen} alt={alt} className={c('feature-photo')} loading="lazy" />
        {children}
      </div>
    </div>
  )
}

function Funciones() {
  return (
    <section className={c('features-section')} id="funciones">
      <div className={c('container')}>
        <FilaDeFuncion
          etiqueta="VENTAS"
          titulo={['Cobrá y vendé', 'como en el mostrador']}
          cuerpo="Tarjeta, efectivo o transferencia: registrá la venta en segundos con precios en pesos y dólares. Salió algo del stock, se actualiza solo."
          imagen="/sitio/ventas.jpg"
          alt="Hombre con camisa oscura sentado en un cajón en un depósito luminoso mirando su celular"
        >
          <PanelDeVentas variante="funcion" />
        </FilaDeFuncion>

        {/* "Sabés qué tenés y qué falta", sin el "y a qué proveedor pedirle"
            de Juice: la app no tiene proveedores. */}
        <FilaDeFuncion
          etiqueta="STOCK"
          titulo={['Tu stock siempre', 'actualizado']}
          cuerpo="Entró mercadería, salió una venta: el stock se actualiza solo. Sabés qué tenés y qué falta."
          imagen="/sitio/stock.jpg"
          alt="Primer plano de una mano sosteniendo un celular negro junto a una estantería blanca con cajas organizadoras"
        >
          <div className={c('feature-panel')}>
            <div className={c('feature-panel-title')}>Stock › Repuestos y accesorios</div>
            <div className={c('mini-stock-grid')}>
              {STOCK_DE_REPUESTOS.map((item) => (
                <div key={item.nombre} className={c('mini-stock-item')}>
                  <div className={c('mini-stock-name')}>{item.nombre}</div>
                  <div className={c('mini-stock-status')}>
                    <span className={c(`status-dot dot-${item.estado}`)} />
                    {item.texto}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </FilaDeFuncion>

        <FilaDeFuncion
          etiqueta="CAJA ARS / USD"
          titulo={['La caja en pesos', 'y dólares']}
          cuerpo="Cobrás en pesos o dólares y la caja lo registra. Al cerrar la jornada, sabés cuánto entró, cuánto salió y con qué método."
          imagen="/sitio/caja.jpg"
          alt="Primer plano cálido de una mano con celular junto al borde de un mostrador de madera"
        >
          <div className={c('feature-panel')}>
            <div className={c('feature-panel-title')}>{CAJA_DEL_DIA.titulo}</div>
            <div className={c('cash-head')}>
              <span>Método de pago</span>
              <span>Monto</span>
            </div>
            {CAJA_DEL_DIA.filas.map(([metodo, monto]) => (
              <div key={metodo} className={c('cash-row')}>
                <span>{metodo}</span>
                <span className={c('panel-row-val')}>{monto}</span>
              </div>
            ))}
          </div>
        </FilaDeFuncion>
      </div>
    </section>
  )
}

function PanelDeStock() {
  return (
    <section className={c('stock-panel-section')}>
      <div className={c('container')}>
        <div className={c('stock-panel-frame')}>
          <img
            src="/sitio/panel-stock.jpg"
            alt="Mostrador de madera con una notebook y una persona trabajando detrás con estanterías desenfocadas"
            className={c('stock-panel-bg')}
            loading="lazy"
          />
          <div className={c('stock-panel-scrim')} aria-hidden="true" />

          <div className={c('stock-grid')} data-reveal data-escalonado>
            {PRODUCTOS_EN_STOCK.map((producto) => (
              <div key={producto.nombre} className={c('stock-card')}>
                <div className={c('stock-tile')}>
                  <img src={producto.imagen} alt={producto.nombre} loading="lazy" />
                </div>
                <div>
                  <div className={c('stock-card-name')}>{producto.nombre}</div>
                  <div className={c('stock-card-count')}>
                    <span className={c(`status-dot dot-${producto.estado}`)} />
                    {producto.texto}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

function Modulos() {
  return (
    <section className={c('modules-section')} id="modulos">
      <div className={c('container')}>
        <div className={c('modules-layout')}>
          <div>
            <h2 className={c('section-heading')}>
              Y si tu negocio
              <br />
              necesita más,
              <br />
              se agrega
              <br />
              sin desarrollo
            </h2>
            <p className={c('modules-intro-copy')}>
              Cada módulo se activa según lo que tu rubro necesita. Sin configurar de cero, sin esperar meses. Lo que
              hoy es un &quot;no&quot; puede ser un &quot;sí&quot; en una conversa.
            </p>
            <a href="#rubros" className={c('pill pill-soft')}>
              VER TODOS LOS MÓDULOS
            </a>

            <div className={c('modules-grid')}>
              {MODULOS.map((modulo) => (
                <div key={modulo.clave}>
                  <div className={c('module-item-head')}>
                    <h3 className={c('module-title')}>{modulo.titulo}</h3>
                    <span className={c(`module-badge${modulo.estado === 'Disponible' ? ' is-live' : ''}`)}>
                      {modulo.estado}
                    </span>
                  </div>
                  <p className={c('module-desc')}>{modulo.detalle}</p>
                </div>
              ))}
            </div>
          </div>

          <div className={c('modules-portraits')}>
            <div className={c('module-portrait-card')}>
              <img
                src="/sitio/modulo-disponible.jpg"
                alt="Hombre con camisa blanca y jeans sentado sobre cajas apiladas en un depósito luminoso"
                loading="lazy"
              />
              <div className={c('module-portrait-scrim')} aria-hidden="true" />
              <div className={c('module-portrait-label')}>Disponible</div>
            </div>
            <div className={c('module-portrait-card')}>
              <img
                src="/sitio/modulo-en-camino.jpg"
                alt="Mujer con camisa verde trabajando en una notebook en una mesa de madera en un vivero"
                loading="lazy"
              />
              <div className={c('module-portrait-scrim')} aria-hidden="true" />
              <div className={c('module-portrait-label')}>En camino</div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

function Sectores() {
  return (
    <section className={c('sectors-section')} id="rubros">
      <div className={c('container')}>
        <h2 className={c('section-heading')}>Arándano se adapta a tu negocio</h2>
        <p className={c('sectors-sub')}>
          Elegí tu rubro y activá los módulos que necesitás. Lo que hoy no tenés, se agrega después sin desarrollo.
        </p>

        <div className={c('sectors-grid')}>
          {SECTORES.map((sector) => {
            const aviso = avisoDeRubro(sector.modulos)
            return (
              <div key={sector.titulo} className={c('sector-card')}>
                <img src={sector.imagen} alt={sector.alt} loading="lazy" />
                <div className={c('sector-scrim')} aria-hidden="true" />
                {aviso ? <span className={c('plan-badge sector-badge')}>{aviso}</span> : null}
                <h3 className={c('sector-title')}>{sector.titulo}</h3>
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}

/** `funcion` es la del catálogo de planes: decide si la tarjeta lleva
 *  "Próximamente" (lib/planes/proximamente.ts). */
const PRODUCTOS: { titulo: string; texto: string; imagen: string; alt: string; funcion: Interruptor }[] = [
  {
    titulo: 'Catálogo público',
    texto: 'Tu producto online con stock y precio real. El cliente lo ve, elige y te escribe por WhatsApp.',
    imagen: '/sitio/catalogo.jpg',
    alt: 'Mujer trabajando con su notebook en un local',
    funcion: 'catalogo_publico',
  },
  {
    // ARCA y no AFIP: AFIP ya no existe con ese nombre. Y sin "Emití": todavía
    // no se puede. Escrito sin verbo, vale igual con y sin "Próximamente".
    titulo: 'Facturación ARCA',
    texto: 'Facturas y comprobantes conectados con ARCA. Sin salir del sistema.',
    imagen: '/sitio/facturacion.jpg',
    alt: 'Mujer gestionando facturación desde su notebook',
    funcion: 'arca',
  },
  {
    // Sin "turnos": el bot atiende pedidos y consultas; los turnos llegan con
    // el módulo, que está En camino.
    titulo: 'Bot de WhatsApp',
    texto: 'Atendé pedidos y consultas automáticamente. Con los precios y el stock reales de tu negocio.',
    imagen: '/sitio/bot.jpg',
    alt: 'Mujer respondiendo pedidos desde su local',
    funcion: 'bot',
  },
]

function Productos() {
  return (
    <section className={c('products-section')} id="productos">
      <div className={c('container')}>
        <h2 className={c('section-heading products-heading')}>
          Todo lo que tu negocio
          <br />
          necesita para vender
          <br />y crecer
        </h2>

        <div className={c('products-grid')}>
          {PRODUCTOS.map((producto) => (
            <article key={producto.titulo} className={c('product-card')}>
              <div className={c('product-strip-wrap')}>
                <img src={producto.imagen} alt={producto.alt} loading="lazy" />
              </div>
              {/* La marca va adentro del título —se dibuja sobre la foto— para
                  que quien navega por encabezados la escuche con el nombre. */}
              <h3 className={c('product-title')}>
                {producto.titulo}
                {esProxima(producto.funcion) ? (
                  <>
                    {' '}
                    <span className={c('plan-badge product-soon')}>{PROXIMAMENTE}</span>
                  </>
                ) : null}
              </h3>
              <p className={c('product-desc')}>{producto.texto}</p>
              <div className={c('product-footer')}>
                <a href="#empezar" className={c('pill pill-soft')}>
                  VER TODO
                </a>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}

function Tilde() {
  return (
    <svg
      className={c('plan-check')}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

/** El ícono de lo que todavía no está: un reloj, no la tilde de lo incluido. */
function Reloj() {
  return (
    <svg
      className={c('plan-check')}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15 14" />
    </svg>
  )
}

/**
 * ¿Cuánto cuesta? Las tarjetas de Juice con los números de la base.
 *
 * Un plan sin precio vigente (apagado, o la base no respondió) no se ofrece:
 * una tarjeta con "$" y nada es peor que una tarjeta menos. La lista de cada
 * una es la del catálogo (`incluye`), no la que escribió Juice.
 */
function Precios({ precios, incluye }: { precios: PreciosDeLista; incluye: IncluyeDePlanes }) {
  const planes = PLANES.flatMap((plan) => {
    const precio = precios[plan.clave]
    return precio === undefined ? [] : [{ ...plan, ...precio }]
  })

  return (
    <section className={c('pricing-section')} id="precios">
      <img
        src="/sitio/precios.jpg"
        alt="Hombre con camisa blanca sentado en un cajón de madera entre pilas de cajas en un depósito"
        className={c('pricing-bg')}
        data-parallax
        loading="lazy"
      />
      <div className={c('pricing-scrim')} aria-hidden="true" />

      <div className={c('pricing-inner')}>
        <h2 className={c('pricing-heading')}>¿Cuánto cuesta?</h2>
        <p className={c('pricing-sub')}>
          Sin letra chica. Elegís el plan según el tamaño de tu negocio y pagás una cuota fija mensual. Todo con IVA
          incluido.
        </p>

        <div className={c('plans-stack')} data-reveal>
          {planes.map((plan) => (
            <div key={plan.clave} className={c('plan-wrap')}>
              <div className={c(`plan-card${plan.destacado ? ' is-featured' : ''}`)}>
                <div className={c('plan-top')}>
                  <div>
                    {/* La insignia va adentro del título: suelta abajo de la
                        tarjeta se leía como el rótulo del plan siguiente, y así
                        un lector de pantalla la dice con el nombre. */}
                    <h3 className={c('plan-name')}>
                      {plan.nombre}
                      {plan.destacado ? (
                        <>
                          {' '}
                          <span className={c('plan-badge plan-featured')}>RECOMENDADO</span>
                        </>
                      ) : null}
                    </h3>
                    <div className={c('plan-tagline')}>{plan.detalle}</div>
                  </div>
                  <div className={c('plan-price-block')}>
                    <div className={c('plan-price')}>$ {montoDeLista(plan.monto)}</div>
                    <div className={c('plan-iva')}>por mes / IVA inc</div>
                  </div>
                </div>
                <ul className={c('plan-features')}>
                  {(incluye[plan.clave] ?? []).map((linea) => (
                    <li key={linea.texto}>
                      {linea.proximamente ? <Reloj /> : <Tilde />}
                      <span>{linea.texto}</span>
                      {linea.proximamente ? (
                        <>
                          {' '}
                          <span className={c('soon-badge')}>{PROXIMAMENTE}</span>
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {/* Con el plan elegido: /registro lo deja preseleccionado si
                    lo reconoce entre los que ofrece, y si no cae en la prueba
                    gratis. La prueba dura lo mismo con o sin plan; el plan
                    elegido es lo que /suscripcion ofrece después. */}
                <a
                  href={`${REGISTRO}?plan=${encodeURIComponent(plan.planId)}`}
                  data-clic="probar"
                  data-lugar="precios"
                  data-plan={plan.nombre}
                  className={c(plan.destacado ? 'pill pill-cream' : 'pill pill-outline-light')}
                >
                  Empezar con este plan
                </a>
              </div>
            </div>
          ))}
        </div>

        <div className={c('pricing-enterprise')}>
          <div className={c('enterprise-line')}>
            <span className={c('enterprise-dot')} style={{ backgroundColor: 'var(--dot-peach)' }} />
            <span>{A_MEDIDA.pregunta}</span>
          </div>
          <div className={c('enterprise-line')}>
            <span className={c('enterprise-dot')} style={{ backgroundColor: 'var(--dot-sage)' }} />
            <AbrirPrueba href="#empezar" lugar="precios" className={c('enterprise-link')}>
              {A_MEDIDA.invitacion}
            </AbrirPrueba>
          </div>
        </div>
      </div>
    </section>
  )
}

function Cierre() {
  return (
    <section className={c('closing-section')} id="empezar">
      <img
        src="/sitio/cierre.jpg"
        alt="Puesto de mercado visto desde arriba repleto de naranjas, limones, limas, cebollas moradas y manzanas"
        className={c('closing-bg')}
        loading="lazy"
      />
      <div className={c('closing-scrim')} aria-hidden="true" />

      <div className={c('closing-inner')}>
        <h2 className={c('closing-heading')}>
          Probalo con tu
          <br />
          propio negocio
        </h2>
        <p className={c('closing-sub')}>
          Te damos {DIAS_DE_TRIAL} días gratis para que pruebes Arándano con tus productos, tus precios y tu forma de
          trabajar. Sin tarjeta, sin compromiso.
        </p>
        <a href={REGISTRO} data-clic="probar" data-lugar="cierre" className={c('pill pill-coral')}>
          {PROBAR_GRATIS}
        </a>
        {/* El formulario de contacto, de secundario: el mismo diálogo de
            antes, para quien prefiere que le escriba una persona. Con `href`
            al propio Cierre, como el "a medida" de Precios: sin JavaScript no
            abre nada, pero tampoco lleva a ningún lado roto. */}
        <p className={c('closing-note')}>
          <AbrirPrueba href="#empezar" lugar="cierre" className={c('enterprise-link')}>
            ¿Preferís que te contactemos?
          </AbrirPrueba>{' '}
          Dejanos tu WhatsApp o tu mail y te armamos el negocio con datos de ejemplo para que lo pruebes a fondo.
        </p>
      </div>
    </section>
  )
}

/**
 * El pie. Juice dibujó cuatro redes (WhatsApp, Instagram, Facebook,
 * LinkedIn) que apuntaban a la propia página: Arándano no tiene esas cuentas,
 * y un ícono de red que no lleva a ninguna es una promesa vacía. Queda el
 * disco de WhatsApp, a `wa.me`, y sólo si hay número — sin número, un wa.me
 * vacío manda a la nada (test/whatsapp-contacto.test.ts).
 */
function Pie({ whatsapp }: { whatsapp: string }) {
  return (
    <footer className={c('site-footer')}>
      <div>Arándano, Buenos Aires</div>
      <div className={c('social-row')} aria-label="Contacto">
        {whatsapp ? (
          <a
            href={`https://wa.me/${whatsapp}`}
            data-clic="whatsapp"
            data-lugar="pie"
            className={c('social-disc')}
            aria-label="Escribinos por WhatsApp"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
            </svg>
          </a>
        ) : null}
      </div>
      <div>{new Date().getFullYear()} Arándano. Todos los derechos reservados.</div>
    </footer>
  )
}
