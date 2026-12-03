import {
  Bot, CalendarClock, Car, Coffee, Dog, Hammer, HeartPulse, Leaf, Scissors,
  Shirt, ShoppingCart, Smartphone, Stethoscope, Store, Utensils, Wallet, Wrench, Zap,
} from 'lucide-react'
import type { ClavePlan } from '@/generated/prisma/enums'

/**
 * El contenido de la landing: qué hace el producto, para qué rubros y a qué
 * precio.
 *
 * VIVE APARTE DE LAS SECCIONES a propósito. `secciones.tsx` llegó a 764 líneas
 * con ocho secciones y tres arrays adentro, que es justo lo que CLAUDE.md
 * describe como señal de que un archivo hace demasiado. Separar el DATO del
 * MARCADO además deja que un test afirme sobre el contenido —cuántos rubros
 * hay, qué módulos esperan— sin renderizar nada.
 */

/**
 * Las ocho piezas del núcleo, en el orden del `.pen` (nodo `J29KtQ`).
 */
export const NUCLEO = [
  'Clientes', 'Catálogo', 'Inventario', 'Ventas', 'Caja ARS/USD',
  'Facturación ARCA', 'Catálogo público', 'Bot',
]

export type ClaveDeModulo = 'ordenes' | 'turnos' | 'gastronomia'
type EstadoModulo = 'Disponible' | 'En camino'

/**
 * Los tres módulos activables, con su ESTADO como dato y no como texto fijo
 * repetido: hoy Órdenes de trabajo está construido y Turnos y Gastronomía no
 * (CLAUDE.md, "Roadmap de producto"). El día que Turnos se entregue, cambia
 * acá y en ningún otro lado.
 */
export const MODULOS: {
  clave: ClaveDeModulo
  icono: typeof Wrench
  titulo: string
  detalle: string
  rubros: string
  estado: EstadoModulo
}[] = [
  {
    clave: 'ordenes',
    icono: Wrench,
    titulo: 'Órdenes de trabajo',
    detalle: 'Ingreso, diagnóstico, presupuesto, aprobación del cliente, repuestos y cierre.',
    rubros: 'Servicio técnico · Electricista · Plomería · Refrigeración',
    estado: 'Disponible',
  },
  {
    clave: 'turnos',
    icono: CalendarClock,
    titulo: 'Turnos',
    detalle: 'Agenda, disponibilidad, profesionales y recordatorio automático por bot.',
    rubros: 'Peluquería · Estética · Consultorio · Taller · Veterinaria',
    estado: 'En camino',
  },
  {
    clave: 'gastronomia',
    icono: Utensils,
    titulo: 'Gastronomía',
    detalle: 'Mesas, comandas, pantalla de cocina y recetas que descuentan insumos.',
    rubros: 'Bar · Cafetería · Restó · Delivery',
    estado: 'En camino',
  },
]

/**
 * Los doce rubros, en el orden del `.pen` (nodo `tr8lP`).
 *
 * QUÉ CAMBIÓ Y POR QUÉ. Cada rubro declara ahora QUÉ MÓDULOS activa, como
 * lista de claves, en vez de traer escrita la frase "Núcleo + Turnos". El
 * texto y la disponibilidad se derivan de `MODULOS`, que es el único lugar
 * donde vive el estado de cada módulo.
 *
 * No es prolijidad: hasta el rediseño, cuatro rubros anunciaban "Núcleo +
 * Turnos" bajo un título que dice "Tu rubro ya está adentro", mientras la
 * sección de arriba decía que Turnos está En camino. Un dueño de peluquería
 * leía que su rubro ya estaba y no estaba. Con el texto derivado, esa
 * contradicción no se puede volver a escribir.
 */
export const RUBROS: { icono: typeof Smartphone; titulo: string; modulos: ClaveDeModulo[] }[] = [
  { icono: Smartphone, titulo: 'Celulares y servicio técnico', modulos: ['ordenes'] },
  { icono: Store, titulo: 'Kiosco y autoservicio', modulos: [] },
  { icono: Shirt, titulo: 'Ropa e indumentaria', modulos: [] },
  { icono: Hammer, titulo: 'Ferretería', modulos: [] },
  { icono: Dog, titulo: 'Pet shop', modulos: [] },
  { icono: Leaf, titulo: 'Dietética', modulos: [] },
  { icono: Scissors, titulo: 'Peluquería y estética', modulos: ['turnos'] },
  { icono: Stethoscope, titulo: 'Veterinaria', modulos: ['turnos'] },
  { icono: Car, titulo: 'Taller mecánico', modulos: ['turnos', 'ordenes'] },
  { icono: Zap, titulo: 'Electricista y plomería', modulos: ['ordenes'] },
  { icono: HeartPulse, titulo: 'Consultorio', modulos: ['turnos'] },
  { icono: Coffee, titulo: 'Bar y cafetería', modulos: ['gastronomia'] },
]

export function moduloPorClave(clave: ClaveDeModulo) {
  const modulo = MODULOS.find((candidato) => candidato.clave === clave)
  if (!modulo) throw new Error(`No existe el módulo "${clave}".`)
  return modulo
}

/** Qué activa un rubro, escrito: "Núcleo" solo, o "Núcleo + X + Y". */
export function queActiva(modulos: ClaveDeModulo[]): string {
  if (modulos.length === 0) return 'Núcleo'
  return `Núcleo + ${modulos.map((clave) => moduloPorClave(clave).titulo).join(' + ')}`
}

/** Los módulos de un rubro que todavía no están construidos. Vacío quiere
 *  decir que ese rubro funciona hoy, entero. */
export function loQueFalta(modulos: ClaveDeModulo[]) {
  return modulos.map(moduloPorClave).filter((modulo) => modulo.estado === 'En camino')
}

/** Los vigentes por clave, como los lee la página de `precios_de_plan`. Un
 *  plan que falta acá no se ofrece (ver `Planes`). */
export type PreciosDeLista = Partial<Record<ClavePlan, number>>

/** Lo que da cada plan, como lo arma `incluyeDePlanes` del catálogo. */
export type IncluyeDePlanes = Partial<Record<ClavePlan, string[]>>

export type Plan = {
  nombre: string
  /** Con qué fila de `planes_comerciales` se cruza para sacar el precio.
   *
   *  EL NÚMERO NO VIVE ACÁ desde el ciclo de suscripción (spec
   *  2026-12-02-suscripcion-mercado-pago, "Subir un precio"): vive en
   *  `precios_de_plan`, que es lo que se cobra. Con el precio escrito también
   *  acá, una suba dejaba a la landing cotizando el viejo sin que nada avise.
   *  Los textos (`detalle`, `incluye`) sí se quedan: no son plata.
   *
   *  null en Premium: no está en las tablas, no hay número que escribir, y un
   *  "$" suelto delante de "A medida" se lee como un precio roto. */
  clave: ClavePlan | null
  textoSinPrecio?: string
  periodo: string
  detalle: string
  /** Sólo en Premium, que no tiene filas en el catálogo. Los otros tres
   *  salen de `incluyeDePlanes` (ver el comentario de `PLANES`). */
  incluye?: string[]
  accion: string
  destacado?: boolean
}

const LISTA = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 })

/**
 * El importe sin signo, ya agrupado: el `$` se dibuja aparte, con su propio
 * rol tipográfico, igual que en la banda del total del punto de venta.
 *
 * SIN DECIMALES, y no es una inconsistencia con `formatearPrecio`: una venta
 * se cobra al centavo y una lista de precios se cotiza en pesos enteros (por
 * eso `planes:precio` sólo acepta enteros). Lo que el rediseño sí unificó es la
 * TIPOGRAFÍA de la plata — acá y en el carrito el número se escribe con la
 * misma cara angosta y cifras tabulares de `components/importe.module.css`.
 */
export function montoDeLista(monto: number): string {
  return LISTA.format(monto)
}

/**
 * Los cuatro planes de la maqueta (design/arandano.pen, nodo `ZEntb`), sin el
 * precio: ése lo pone la base (ver `Plan.clave`).
 *
 * QUÉ INCLUYE CADA PLAN NO SE ESCRIBE ACÁ (BASICO, NEGOCIO, PROFESIONAL): sale
 * del catálogo de la base —`funciones` y `funciones_de_plan`— por
 * `incluyeDePlanes` (lib/planes/para-precios.ts), la misma fuente de la que el
 * servidor decide qué puede hacer cada local. Con la lista escrita también acá,
 * mover una función de plan dejaba la tarjeta prometiendo lo viejo (spec
 * 2026-12-03-funciones-por-plan, decisión 8). Quedan a mano el nombre, el
 * período, el detalle, la acción y la tarjeta Premium entera, que es a medida
 * y no tiene filas.
 *
 * LA ESCALERA ES ACUMULATIVA, y por eso cada plan sólo lista lo que AGREGA:
 * "Todo lo del Básico" y "Todo lo del Negocio" hacen el resto. La arma
 * `incluyeDePlanes`: cantidades, "Todo lo del <anterior>" y los interruptores
 * que el anterior no tenía.
 *
 * QUÉ SE MOVIÓ (pedido del dueño del producto): el bot de WhatsApp bajó de
 * Profesional a Negocio, y la facturación ARCA subió de Negocio a Profesional.
 * Vale tener presente la consecuencia comercial, porque no es chica en este
 * mercado: emitir factura es obligatorio para buena parte de los comercios
 * argentinos, así que ARCA en Profesional significa que un local que necesita
 * facturar arranca en el plan de arriba.
 *
 * SE FUERON DE LA PÁGINA lo que la app todavía no hace: Instagram (el ciclo del
 * bot construyó WhatsApp y dejó Instagram para más adelante), las sucursales,
 * el seguimiento de ventas frías y el pedido de reseñas. Es la regla "la página
 * no promete lo que la app no hace" (spec 2026-12-03-funciones-por-plan,
 * decisión 8), la misma que este rediseño aplicó en el Hero y en el Cierre: el
 * día que existan, entran como funciones del catálogo y aparecen solas. Vale
 * también para Premium, la única tarjeta escrita a mano: perdió "Sucursales
 * ilimitadas" por lo mismo (`landing.test.tsx` verifica que la página no diga
 * "sucursal" en ningún lado).
 */
export const PLANES: Plan[] = [
  {
    nombre: 'Básico',
    clave: 'BASICO',
    periodo: 'por mes, IVA incluido',
    detalle: 'El local chico.',
    accion: 'Probar 5 días',
  },
  {
    nombre: 'Negocio',
    clave: 'NEGOCIO',
    periodo: 'por mes, IVA incluido',
    detalle: 'El local con equipo.',
    accion: 'Probar 5 días',
  },
  {
    nombre: 'Profesional',
    clave: 'PROFESIONAL',
    periodo: 'por mes, IVA incluido',
    detalle: 'El más elegido.',
    accion: 'Probar 5 días',
    destacado: true,
  },
  {
    nombre: 'Premium',
    clave: null,
    textoSinPrecio: 'A medida',
    periodo: 'hablemos',
    detalle: 'Infraestructura dedicada.',
    incluye: ['Usuarios ilimitados', 'VPC propia', 'Soporte prioritario'],
    accion: 'Hablemos',
  },
]


/**
 * El video de presentación de la sección Video (`f3fZZ` en escritorio,
 * `EcZt5` en el teléfono).
 *
 * `segundos` no es decorativo: lo usan el H2, el chip de duración y el
 * `aria-label` del botón, y `app/sitio/video.test.tsx` lo compara con la
 * duración que trae el propio archivo. Si el video cambia, el test avisa
 * antes de que el copy prometa un largo que no tiene.
 *
 * El archivo se sirve desde `public/` y no desde YouTube o Vimeo: un embed
 * mete scripts de terceros en la única página que indexamos, y con
 * `preload="none"` el `.mp4` propio no baja un byte hasta el click.
 */
export const VIDEO = {
  src: '/video/presentacion.mp4',
  poster: '/video/poster.png',
  segundos: 36,
} as const

/**
 * Los cuatro tramos del video, con el segundo donde empieza cada uno.
 *
 * NO SON LOS DE LA MAQUETA. El `.pen` dibuja "Vender · 0:12", "Servicio
 * técnico · 0:48", "Cierre de caja · 1:30" y "Bot de WhatsApp · 1:42" para un
 * video de 2:04 que no existe: el que hay dura 36 segundos y no muestra ni
 * servicio técnico ni cierre de caja. Estos son los tramos que el video sí
 * tiene, medidos cuadro a cuadro.
 *
 * `desde` es el arranque de la transición de entrada, no el segundo redondo
 * que dice la etiqueta: saltar a 8.0 muestra medio segundo de la placa
 * anterior. La etiqueta redondea (`etiquetaDeTiempo`).
 */
export const CAPITULOS: { icono: typeof Wrench; titulo: string; desde: number }[] = [
  { icono: ShoppingCart, titulo: 'Vender', desde: 8.4 },
  { icono: Wallet, titulo: 'Cobrar y facturar', desde: 14.9 },
  { icono: Bot, titulo: 'Bot de WhatsApp', desde: 19.9 },
  { icono: Store, titulo: 'Tu rubro', desde: 25.9 },
]
