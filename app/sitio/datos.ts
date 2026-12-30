import type { ClavePlan } from '@/generated/prisma/enums'
import type { LineaDePlan } from '@/lib/planes/proximamente'

/**
 * Los HECHOS de la landing: qué hace el producto, para qué rubros y a qué
 * precio. Lo inventado para ilustrar (los números de los paneles, los
 * productos del stock) vive aparte, en `./muestra`, para que nadie confunda un
 * ejemplo con una promesa.
 *
 * El diseño y el copy salen de Juice (2026-12-14, ver landing.module.css).
 * Acá queda lo que el copy de Juice no puede decidir solo: el estado de cada
 * módulo, qué rubro espera qué, qué planes se ofrecen. Donde Juice afirmó algo
 * que el producto no hace, el texto de este archivo es la corrección — cada
 * una con su porqué al lado.
 */

export type ClaveDeModulo = 'ordenes' | 'turnos' | 'gastronomia'
type EstadoModulo = 'Disponible' | 'En camino'

/**
 * Los tres módulos activables, con su ESTADO como dato y no como texto fijo
 * repetido: hoy Órdenes de trabajo está construido y Turnos y Gastronomía no
 * (CLAUDE.md, "Roadmap de producto"). El día que Turnos se entregue, cambia
 * acá y en ningún otro lado: la insignia de la sección Módulos y el aviso de
 * los rubros que lo esperan se derivan de este campo.
 *
 * El `detalle` de Órdenes de trabajo NO es el de Juice. Juice escribió que el
 * presupuesto "se le manda al cliente por WhatsApp para que lo apruebe" y que
 * el trabajo "cierra con la factura": la app registra la aprobación a mano
 * (una nota, como "el cliente aceptó por WhatsApp") y cierra con el cobro.
 * Una landing que promete un envío automático que no existe es la clase de
 * promesa que este archivo existe para impedir.
 */
export const MODULOS: {
  clave: ClaveDeModulo
  titulo: string
  detalle: string
  estado: EstadoModulo
}[] = [
  {
    clave: 'ordenes',
    titulo: 'Órdenes de trabajo',
    detalle:
      'Ingresá el equipo o el problema, cargá el diagnóstico y el presupuesto, y registrá la aprobación del cliente. Después seguís el trabajo paso a paso, con sus repuestos, y cerrás con el cobro.',
    estado: 'Disponible',
  },
  {
    clave: 'turnos',
    titulo: 'Turnos',
    detalle: 'Agendá turnos, manejá la disponibilidad y recordá automáticamente por bot.',
    estado: 'En camino',
  },
  {
    clave: 'gastronomia',
    titulo: 'Gastronomía',
    detalle: 'Manejá mesas, comandas y recetas. Lo que sale a la mesa descuenta el stock.',
    estado: 'En camino',
  },
]

/**
 * Los doce rubros: la fila de íconos de arriba de la página.
 *
 * Cada rubro declara QUÉ MÓDULOS activa, como lista de claves, y lo que le
 * falta se deriva de `MODULOS` (`loQueFalta`). El dibujo de cada ícono vive
 * en landing.tsx, al lado del marcado, porque es SVG y no dato.
 *
 * Juice dibujó doce discos con "Gastronomía" y sin "Electricista y
 * plomería". Gastronomía es un módulo, no un rubro (el rubro es "Bar y
 * cafetería", que ya estaba), así que el disco pasa a ser el de electricista,
 * dibujado con el mismo trazo de 1.2 que los otros once.
 */
export const RUBROS: { titulo: string; modulos: ClaveDeModulo[] }[] = [
  { titulo: 'Celulares y servicio técnico', modulos: ['ordenes'] },
  { titulo: 'Kiosco y autoservicio', modulos: [] },
  { titulo: 'Ropa e indumentaria', modulos: [] },
  { titulo: 'Ferretería', modulos: [] },
  { titulo: 'Pet shop', modulos: [] },
  { titulo: 'Dietética', modulos: [] },
  { titulo: 'Peluquería y estética', modulos: ['turnos'] },
  { titulo: 'Veterinaria', modulos: ['turnos'] },
  { titulo: 'Taller mecánico', modulos: ['turnos', 'ordenes'] },
  { titulo: 'Electricista y plomería', modulos: ['ordenes'] },
  { titulo: 'Consultorio', modulos: ['turnos'] },
  { titulo: 'Bar y cafetería', modulos: ['gastronomia'] },
]

/**
 * Las seis tarjetas con foto de "Arándano se adapta a tu negocio".
 *
 * Dos de las seis (Veterinaria y Gastronomía) son rubros que hoy esperan un
 * módulo En camino. Juice las presentaba igual que las demás, bajo un título
 * que dice que Arándano "se adapta": un dueño de veterinaria leía que su rubro
 * ya estaba. Por eso cada tarjeta declara sus módulos y la página le cuelga el
 * aviso ("Turnos en camino") a la que le falta alguno — la misma
 * contradicción que el rediseño anterior había cerrado y que no puede volver.
 *
 * La foto de Gastronomía es un sillón de barbería con una cafetería al fondo:
 * mezcla dos rubros. Queda hasta que haya otra (ver el reporte del ciclo en
 * docs/contexto/proximos-pasos.md).
 */
export const SECTORES: { titulo: string; imagen: string; alt: string; modulos: ClaveDeModulo[] }[] = [
  {
    titulo: 'Servicio técnico',
    imagen: '/sitio/rubro-servicio-tecnico.jpg',
    alt: 'Mesa de servicio técnico de celulares',
    modulos: ['ordenes'],
  },
  {
    titulo: 'Kiosco / Autoservicio',
    imagen: '/sitio/rubro-kiosco.jpg',
    alt: 'Pasillo de kiosco y autoservicio',
    modulos: [],
  },
  {
    titulo: 'Indumentaria',
    imagen: '/sitio/rubro-indumentaria.jpg',
    alt: 'Perchero de local de indumentaria luminoso',
    modulos: [],
  },
  {
    titulo: 'Ferretería',
    imagen: '/sitio/rubro-ferreteria.jpg',
    alt: 'Pasillo de ferretería',
    modulos: [],
  },
  {
    titulo: 'Veterinaria',
    imagen: '/sitio/rubro-veterinaria.jpg',
    alt: 'Camilla blanca de consultorio veterinario',
    modulos: ['turnos'],
  },
  {
    titulo: 'Gastronomía',
    imagen: '/sitio/rubro-gastronomia.jpg',
    alt: 'Sillón de barbería en un local con cafetería al fondo',
    modulos: ['gastronomia'],
  },
]

export function moduloPorClave(clave: ClaveDeModulo) {
  const modulo = MODULOS.find((candidato) => candidato.clave === clave)
  if (!modulo) throw new Error(`No existe el módulo "${clave}".`)
  return modulo
}

/** Los módulos de un rubro que todavía no están construidos. Vacío quiere
 *  decir que ese rubro funciona hoy, entero. */
export function loQueFalta(modulos: ClaveDeModulo[]) {
  return modulos.map(moduloPorClave).filter((modulo) => modulo.estado === 'En camino')
}

/** El aviso de una tarjeta de rubro, o null si funciona hoy: "Turnos en
 *  camino", "Gastronomía en camino". */
export function avisoDeRubro(modulos: ClaveDeModulo[]): string | null {
  const faltan = loQueFalta(modulos)
  if (faltan.length === 0) return null
  return `${faltan.map((modulo) => modulo.titulo).join(' y ')} en camino`
}

/** Los vigentes por clave, como los lee la página de `precios_de_plan`. Un
 *  plan que falta acá no se ofrece (ver `Planes` en landing.tsx).
 *
 *  Con el id del plan al lado del monto, y no en un mapa aparte: la tarjeta
 *  lleva a `/registro?plan=<id>`, y que los dos salgan de la misma fila es lo
 *  que impide una tarjeta con precio y sin a dónde ir. */
export type PreciosDeLista = Partial<Record<ClavePlan, { monto: number; planId: string }>>

/** Lo que da cada plan, como lo arma `incluyeDePlanes` del catálogo. */
export type IncluyeDePlanes = Partial<Record<ClavePlan, LineaDePlan[]>>

const LISTA = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 })

/**
 * El importe sin signo, ya agrupado ("24.900"). En pesos enteros, porque una
 * lista de precios se cotiza en pesos enteros (`planes:precio` sólo acepta
 * enteros). El `$ ` lo pone la tarjeta, como lo escribió Juice.
 */
export function montoDeLista(monto: number): string {
  return LISTA.format(monto)
}

/**
 * Los tres planes con precio, en el orden de la escalera.
 *
 * EL PRECIO NO VIVE ACÁ: sale de `precios_de_plan`, que es lo que se cobra
 * (spec 2026-12-02-suscripcion-mercado-pago, "Subir un precio"). Tampoco la
 * lista de lo que incluye cada uno: sale del catálogo de funciones
 * (`incluyeDePlanes`, spec 2026-12-03-funciones-por-plan, decisión 8), la
 * misma fuente de la que el servidor decide qué puede hacer cada local. Juice
 * había escrito sus propias listas; la tarjeta muestra la de la base.
 *
 * EL DESTACADO ES NEGOCIO, y dice "Recomendado" (decisión del dueño,
 * 2026-12-30, ARA-4). No "Más elegido", que es un dato y todavía no hay
 * clientes que lo respalden. La tarjeta clara es la de Juice; la insignia, que
 * Juice dibujó suelta debajo, va junto al nombre, como en /registro: abajo se
 * leía como el título del plan siguiente.
 */
export type Plan = {
  nombre: string
  clave: ClavePlan
  /** La bajada bajo el nombre, sin punto final, como la escribió Juice. */
  detalle: string
  destacado?: boolean
}

export const PLANES: Plan[] = [
  { nombre: 'Básico', clave: 'BASICO', detalle: 'El local chico' },
  { nombre: 'Negocio', clave: 'NEGOCIO', detalle: 'El local con equipo', destacado: true },
  { nombre: 'Profesional', clave: 'PROFESIONAL', detalle: 'Para el negocio grande' },
]

/**
 * Premium, que no tiene precio ni filas en las tablas: Juice lo convirtió de
 * tarjeta en las dos líneas de abajo de los planes, y queda así. La pregunta
 * enumera lo que Premium da de verdad (usuarios ilimitados, VPC propia,
 * soporte prioritario); la de Juice decía "integraciones", que no es algo
 * que Premium ofrezca hoy.
 */
export const A_MEDIDA = {
  pregunta: '¿Necesitan usuarios ilimitados, infraestructura propia o soporte prioritario?',
  invitacion: 'Escribinos y lo armamos a medida',
} as const
