/**
 * Cuánto puede medir la descripción de un artículo, ya recortada.
 *
 * Quinientos alcanzan para dos o tres oraciones de "qué es", que es para lo
 * que está: la lee el bot con cada artículo que encuentra, así que una
 * descripción larga es contexto que se paga en cada búsqueda. Lo valida el
 * servidor (`lib/inventario/articulos.ts`) y no sólo el `maxLength` del
 * control, que un POST a mano saltea. Vive en su propio archivo, sin Prisma,
 * para que el formulario —un componente cliente— pueda importarlo.
 * Spec 2026-12-15-descripcion-de-articulo.
 */
export const DESCRIPCION_MAXIMA = 500
