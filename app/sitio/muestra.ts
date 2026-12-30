/**
 * Los números y productos INVENTADOS de los paneles de la landing: las ventas
 * de hoy, el stock y la caja que se ven sobre las fotos. Son ilustración, no
 * datos de nadie, y viven aparte de `./datos` (los hechos del producto) para
 * que un ejemplo no se lea como una promesa.
 *
 * Son los de Juice tal cual, salvo los nombres de los productos del panel de
 * stock: Juice los había escrito con marca ("Nike Shoes", "AirPods"), y una
 * landing no muestra marcas ajenas como si fueran mercadería de ejemplo. Las
 * fotos no tienen marca, así que sólo cambió el texto.
 */

export type ClaveDePestana = 'resumen' | 'detalle' | 'tickets'

export const PESTANAS: { clave: ClaveDePestana; texto: string }[] = [
  { clave: 'resumen', texto: 'Resumen' },
  { clave: 'detalle', texto: 'Detalle' },
  { clave: 'tickets', texto: 'Tickets' },
]

/** Las filas de cada pestaña del panel "Ventas de hoy": [rótulo, valor]. */
export const VENTAS_DE_HOY: Record<ClaveDePestana, [string, string][]> = {
  resumen: [
    ['Ventas', '$ 1.248.500'],
    ['Devoluciones', '- $ 24.000'],
    ['Tickets', '86'],
    ['Ticket promedio', '$ 14.400'],
  ],
  detalle: [
    ['Efectivo ARS', '$ 284.500'],
    ['Mercado Pago', '$ 412.300'],
    ['Transferencia', '$ 353.000'],
    ['Tarjeta débito', '$ 198.700'],
  ],
  tickets: [
    ['#0842 · Mostrador', '$ 18.500'],
    ['#0841 · WhatsApp', '$ 42.000'],
    ['#0840 · Mostrador', '$ 9.200'],
    ['#0839 · Catálogo', '$ 26.800'],
  ],
}

export const TOTAL_DE_HOY = '$ 1.248.500 + IVA'

export type EstadoDeStock = 'ok' | 'low' | 'out'

export const STOCK_DE_REPUESTOS: { nombre: string; estado: EstadoDeStock; texto: string }[] = [
  { nombre: 'Auriculares Bluetooth', estado: 'ok', texto: '12 en stock' },
  { nombre: 'Cargador USB-C', estado: 'ok', texto: '8 en stock' },
  { nombre: 'Funda para iPhone', estado: 'low', texto: '3 en stock' },
  { nombre: 'Cable Lightning', estado: 'ok', texto: '15 en stock' },
  { nombre: 'Soporte de bicicleta', estado: 'out', texto: 'Agotado' },
  { nombre: 'Protector de pantalla', estado: 'ok', texto: '20 en stock' },
]

export const CAJA_DEL_DIA = {
  titulo: 'Caja › 14 de mayo de 2026',
  filas: [
    ['Efectivo ARS', '$ 284.500'],
    ['Efectivo USD', 'US$ 120'],
    ['Mercado Pago', '$ 412.300'],
    ['Transferencia', '$ 198.700'],
  ] as [string, string][],
}

/** Las diez tarjetas del panel grande de stock, con su foto. */
export const PRODUCTOS_EN_STOCK: { nombre: string; imagen: string; estado: EstadoDeStock; texto: string }[] = [
  { nombre: 'Zapatillas', imagen: '/sitio/zapatillas.jpg', estado: 'ok', texto: '12 en stock' },
  { nombre: 'Remera', imagen: '/sitio/remera.jpg', estado: 'ok', texto: '8 en stock' },
  { nombre: 'Gorra', imagen: '/sitio/gorra.jpg', estado: 'low', texto: '3 en stock' },
  { nombre: 'Mochila', imagen: '/sitio/mochila.jpg', estado: 'ok', texto: '15 en stock' },
  { nombre: 'Auriculares', imagen: '/sitio/auriculares.jpg', estado: 'out', texto: 'Agotado' },
  { nombre: 'Botella', imagen: '/sitio/botella.jpg', estado: 'ok', texto: '20 en stock' },
  { nombre: 'Buzo', imagen: '/sitio/buzo.jpg', estado: 'ok', texto: '6 en stock' },
  { nombre: 'Campera', imagen: '/sitio/campera.jpg', estado: 'low', texto: '4 en stock' },
  { nombre: 'Bolso', imagen: '/sitio/bolso.jpg', estado: 'ok', texto: '10 en stock' },
  { nombre: 'Medias', imagen: '/sitio/medias.jpg', estado: 'ok', texto: '25 en stock' },
]
