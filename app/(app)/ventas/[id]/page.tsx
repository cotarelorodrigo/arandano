import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, TriangleAlert } from 'lucide-react'
import { Prisma } from '@/generated/prisma/client'
import type { Moneda } from '@/generated/prisma/client'
import { Encabezado } from '@/components/shell/encabezado'
import { exigirSesion } from '@/lib/auth/sesion'
import { puedeConSesion } from '@/lib/permisos/guarda'
import { prismaParaTenant } from '@/lib/tenant/prisma'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  formatearPrecio, formatearCantidad, formatearHora, formatearFechaCorta,
  formatearFecha, precioEnSuMoneda,
} from '@/lib/formato/mostrar'
import { ROTULO_MEDIO, CONSUMIDOR_FINAL, type Medio } from '@/lib/ventas/medios'
import { subtotalItem, pesosEntregados, baseEnDolares } from '@/lib/ventas/totales'
import {
  vendidoDeVenta, cobradoDePagos, hayQueDesglosar, formatearTotales,
} from '@/lib/ventas/cobrado'
import { ChipEstado } from '../chip-estado'
import { AnularVenta, ClienteDeLaVenta, DetalleDeLaVenta } from '../formularios'
import { CorregirPagos, type PagoParaCorregir } from '../corregir-pagos'
import { planesDelTenant, type PlanVisible } from '@/lib/planes/consultar'
import { esUuid } from '@/lib/uuid'
import { comprobantesDeVenta } from '@/lib/facturacion/comprobantes'
import { facturacionEnPantalla } from '@/lib/facturacion/en-pantalla'
import type { Receptor } from '@/lib/facturacion/puerto'
import { funcionesDelRequest } from '@/lib/planes/del-request'
import {
  receptorDelCliente, seOfreceFacturar, SIN_FACTURA, tarjetaDeComprobante, textoDeComprobante,
  conFacturaViva, BLOQUEO_POR_FACTURA,
  type ComprobanteVisible,
} from '@/lib/ventas/factura'
import { TarjetaComprobante } from './comprobante'
import estilos from '../tipografia.module.css'

type Decimal = Prisma.Decimal

export const dynamic = 'force-dynamic'

const ROTULO_MONEDA: Record<'ARS' | 'USD', string> = { ARS: 'Pesos', USD: 'Dólares' }

/**
 * Si esta pantalla OFRECE el botón de anular ESTA venta: que la persona tenga
 * el permiso `VENTAS_ANULAR`, y que la venta siga cobrada. Extraída y
 * exportada porque es el único pedazo de la regla que se puede probar sin un
 * request real (mismo criterio que las funciones puras de
 * app/(app)/ventas/page.tsx) — el guard de verdad, el que protege, sigue
 * viviendo en `exigirPermiso('VENTAS_ANULAR')` adentro de la action
 * `anular()`; esto es sólo comodidad, para no ofrecer lo que va a fallar.
 *
 * `facturada` (factura ARCA viva, `conFacturaViva`): hasta el plan 3 una venta
 * facturada no se anula — anularla tiene que emitir su nota de crédito, y el
 * motor la rechaza con `VENTA_FACTURADA_SIN_NC`. Lo mismo vale para corregir
 * sus pagos (`seOfreceCorregir`, `VENTA_FACTURADA`).
 */
export function seOfreceAnular(puedeAnular: boolean, anuladaEn: Date | null, facturada = false): boolean {
  return puedeAnular && anuladaEn === null && !facturada
}

/**
 * Si esta pantalla OFRECE el botón de corregir cómo se pagó ESTA venta: que la
 * persona tenga `VENTAS_EDITAR`, y que la venta siga cobrada.
 *
 * La segunda mitad no es prolijidad: `reemplazarPagos` rechaza una venta
 * anulada con `VENTA_ANULADA` —no hay nada que corregir sobre cómo se pagó
 * algo que se dio de baja—, así que un botón que se ofreciera igual sería un
 * botón que siempre falla. Misma forma y mismo motivo que `seOfreceAnular`,
 * arriba; el guard de verdad, el que protege, sigue viviendo en
 * `exigirPermiso('VENTAS_EDITAR')` adentro de la action `corregirPagos()`.
 */
export function seOfreceCorregir(puedeEditar: boolean, anuladaEn: Date | null, facturada = false): boolean {
  return puedeEditar && anuladaEn === null && !facturada
}

/**
 * La BASE de un pago ya guardado: lo que ese pago cubre de la mercadería, a
 * precio de lista.
 *
 * **No está en ninguna columna, y por eso hay que reconstruirla.** `Pago` guarda
 * `monto` —lo que entró a la caja, en la moneda que se entregó— y el motor
 * (`lib/ventas/pagos.ts`) recibe `base`, que es otra cosa: `monto` es
 * `montoEntregado(base) + recargo`. Para precargar el diálogo de corrección hay
 * que invertir esa cuenta, y la inversión ramifica exactamente donde ramifica
 * `montoEntregado`:
 *
 * - **Pesos entregados contra el total en DÓLARES** (el único caso que cruza
 *   hacia abajo): `monto = base × cotización + recargo`, así que la vuelta
 *   DIVIDE. Es la única división de todo este motor, y se puede hacer acá
 *   porque no decide ninguna plata: el resultado vuelve al campo "Cubre US$",
 *   y el número que se cobra lo recalcula el servidor desde ahí. El redondeo a
 *   dos decimales recupera la base exacta mientras la cotización sea ≥ 1 —el
 *   error que introdujo el redondeo del `monto` es a lo sumo medio centavo, y
 *   dividirlo por la cotización lo deja muy por debajo del medio centavo que
 *   podría desempatar—, y una cotización menor que 1 significaría un dólar que
 *   vale menos que un peso.
 * - **Todos los demás casos**: `monto = base + recargo`, así que alcanza con
 *   restar. Para un pago entregado en dólares el recargo es siempre cero —el
 *   motor prohíbe el plan ahí (`PLAN_EN_DOLARES`)—, así que la resta es un
 *   no-op y la base es el monto.
 */
export function baseDePagoGuardado(p: {
  moneda: 'ARS' | 'USD'
  cubre: 'ARS' | 'USD'
  monto: Decimal
  cotizacion: Decimal
  recargo: Decimal
}): Decimal {
  const sinRecargo = p.monto.sub(p.recargo)
  if (p.moneda === 'ARS' && p.cubre === 'USD' && p.cotizacion.greaterThan(0)) {
    return sinRecargo.div(p.cotizacion).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
  }
  return sinRecargo
}

/**
 * Si algún pago de esta venta se cobró ANTES de que existiera
 * `Pago.porcentaje`, y por lo tanto va a recalcularse con el porcentaje de hoy
 * si alguien corrige.
 *
 * Un pago **sin plan** no tiene porcentaje que recuperar —su `porcentaje` es
 * `null` porque se cobró a precio de lista, no porque falte el dato—, así que
 * no cuenta: contarlo pondría la leyenda del diálogo en toda venta del país.
 */
export function hayPagoSinPorcentaje(
  pagos: { planDePagoId: string | null; porcentaje: Decimal | null }[],
): boolean {
  return pagos.some((p) => p.planDePagoId !== null && p.porcentaje === null)
}

/**
 * La columna "Cotización" de la tabla de pagos: tiene sentido siempre que el
 * pago toque dólares de ALGÚN lado —la moneda que entra o el total que
 * cubre— (`baseEnDolares`, lib/ventas/totales.ts), no sólo cuando `moneda`
 * es dólares.
 *
 * **Corregido de la review de la Task 3**: la versión anterior sólo miraba
 * `moneda` y su docblock decía "un pago en pesos no se tomó a ninguna
 * cotización" — cierto hasta este ciclo, falso desde que existe el pago que
 * CRUZA monedas (Task 3): un pago en pesos que cubre el total en dólares SÍ
 * se tomó a una cotización real (1485, no 1), y es justo el dato que explica
 * de dónde salió el monto — con la regla vieja quedaba oculto detrás de un
 * "—". `cubre` es opcional para no romper un llamador que sólo tiene
 * `moneda` a mano: sin él, `baseEnDolares` cae al mismo criterio de antes
 * (`moneda === 'USD'`).
 */
export function cotizacionVisible(p: { moneda: 'ARS' | 'USD'; cubre?: 'ARS' | 'USD'; cotizacion: string }): string {
  return baseEnDolares({ moneda: p.moneda, cubre: p.cubre ?? p.moneda }) ? formatearPrecio(p.cotizacion) : '—'
}

/**
 * El subtítulo de un ítem vendido, bajo su nombre: el SKU si es un producto
 * con stock, o "Servicio" si no lo es — un servicio no tiene SKU de stock,
 * mismo criterio que ya usa el buscador de /vender para el mismo artículo.
 */
export function subtituloDeItem(articulo: { sku: string; tipo: 'PRODUCTO' | 'SERVICIO' }): string {
  return articulo.tipo === 'SERVICIO' ? 'Servicio' : `SKU ${articulo.sku}`
}

/** Una línea del pie de "Qué se vendió": el importe YA formateado —puede
 *  llevar las dos monedas unidas por " + ", así que ya no hay una `moneda`
 *  única que lo describa— y si es la banda destacada (--marca). */
export type LineaDeTotal = { rotulo: string; valor: string; destacada: boolean }

/**
 * Las líneas del pie de "Qué se vendió": el desglose Vendido / Recargo /
 * Cobrado, o `null` cuando no hay nada que desglosar y el llamador cae al
 * renglón único "Total".
 *
 * `null` es el caso común —toda venta en pesos sin plan— y también, desde este
 * ciclo, toda venta en dólares pagada en dólares: antes ésa mostraba dos
 * renglones ("Total $ 0,00" más "Total en dólares US$ 300,00") y ahora muestra
 * uno.
 *
 * **"Vendido" y no "Mercadería"**: es la misma palabra que usan la columna
 * Total del listado y el tile "Total del período", y una sola palabra para una
 * sola magnitud. **"Cobrado" es lo que entró de verdad**, apilado por la moneda
 * de cada pago (`cobradoDePagos`), no `total + recargo` — desde que un pago en
 * pesos puede cubrir el total en dólares esas dos cosas dejaron de ser lo
 * mismo, y ahí vivía el defecto que este ciclo arregla.
 *
 * **Una sola banda destacada, no dos.** Antes podía haber una por moneda,
 * porque el lado de los dólares era un renglón aparte; ahora el renglón
 * "Cobrado" lleva las dos monedas cuando hace falta.
 *
 * El recargo va SIEMPRE en pesos —`Pago.recargo` y `Venta.recargo` lo son por
 * diseño, incluso cuando el pago que lo generó cubría el total en dólares—,
 * así que nunca hay un "Recargo" que desglosar en dólares. La gramática no
 * cambia: la palabra sale del SIGNO —"Recargo" si suma, "Descuento" si resta—
 * y bajo "Descuento" el importe va SIN el signo, porque la palabra ya dice de
 * qué lado está. Y no nombra el plan: con pagos partidos entre dos planes,
 * nombrar uno le atribuiría el recargo entero a uno de los dos (eso lo dice la
 * columna "Plan" de la tabla de pagos, de a un pago por vez).
 */
export function lineasDeRecargo(v: {
  total: Decimal
  recargo: Decimal
  totalUsd?: Decimal
  pagos: { moneda: Moneda; monto: Decimal }[]
}): LineaDeTotal[] | null {
  const vendido = vendidoDeVenta({ total: v.total, totalUsd: v.totalUsd ?? new Prisma.Decimal(0) })
  const cobrado = cobradoDePagos(v.pagos)
  if (!hayQueDesglosar(vendido, cobrado, v.recargo)) return null

  const lineas: LineaDeTotal[] = [
    { rotulo: 'Vendido', valor: formatearTotales(vendido), destacada: false },
  ]
  if (!v.recargo.isZero()) {
    lineas.push({
      rotulo: v.recargo.isNegative() ? 'Descuento' : 'Recargo',
      valor: formatearTotales({ ars: v.recargo.abs(), usd: new Prisma.Decimal(0) }),
      destacada: false,
    })
  }
  lineas.push({ rotulo: 'Cobrado', valor: formatearTotales(cobrado), destacada: true })
  return lineas
}

/**
 * El rótulo del plan al lado de un pago, o `null` sin plan —un pago viejo, de
 * antes de que existieran los planes, o uno nuevo que se cobró sin elegir
 * ninguno—.
 *
 * Sólo el nombre con 1 cuota o menos: un plan de débito o de contado no
 * necesita decir "1 cuota", nadie lo pregunta así. Con más de una, el nombre
 * más cuántas, separadas por " · " — mismo dato que ya muestra
 * `PanelPreciosPorFormaDePago` en la ficha del artículo
 * (`app/(app)/inventario/[id]/page.tsx`), sólo que ahí "cuotas" comparte
 * celda con el medio de pago y acá con el nombre del plan, así que la
 * puntuación es la propia de esta columna.
 */
export function rotuloDePlan(plan: { nombre: string; cuotas: number } | null): string | null {
  if (!plan) return null
  return plan.cuotas > 1 ? `${plan.nombre} · ${plan.cuotas} cuotas` : plan.nombre
}

/**
 * La línea de "meta" de un ítem vendido en el teléfono: el mismo subtítulo
 * que ya calcula `subtituloDeItem`, más cantidad × precio unitario en una
 * sola línea. En escritorio esos dos números tienen su propia columna cada
 * uno (Cantidad, Precio); en el teléfono no hay lugar para dos columnas más,
 * así que se funden acá (design/arandano.pen, frame `WBV5G`, nodos
 * `A2Q2X3`/`rWnNJ`/`hgu3n`: "SKU 000412 · 1 × $ 12.000,00").
 *
 * `moneda` es opcional (default 'ARS', el precio de lista en pesos de
 * siempre) — con `precioEnSuMoneda` en vez de `formatearPrecio` a secas
 * (Task 11), un ítem en dólares muestra su propio precio con "US$" sin
 * convertirlo a pesos.
 */
export function metaDeItem(
  i: { subtitulo: string; cantidad: string; precioUnitario: string; moneda?: 'ARS' | 'USD' },
): string {
  return `${i.subtitulo} · ${formatearCantidad(i.cantidad)} × ${precioEnSuMoneda(i.precioUnitario, i.moneda ?? 'ARS')}`
}

/**
 * La línea de "meta" de un pago en el teléfono: la moneda, y —cuando el pago
 * toca dólares de algún lado (`baseEnDolares`)— la cotización con la que se
 * tomó; mismo criterio que `cotizacionVisible`, corregido en el mismo
 * sentido por la misma review (design/arandano.pen, frame `WBV5G`, nodos
 * `QUPwD`/`q8yOvI`: "Pesos" / "Dólares · cotización 1.485,00"). `cubre` es
 * opcional por lo mismo que en `cotizacionVisible`.
 *
 * **El plan va primero cuando lo hay** (merge del ciclo de precios por forma
 * de pago con el del teléfono): en escritorio "Plan" es una columna, y en el
 * teléfono esa columna no existe — se funde acá, que es el mecanismo que este
 * repo ya fijó para toda columna que el teléfono no muestra por separado ("el
 * dato no desaparece, se funde en la línea de meta"). Va DELANTE de la moneda
 * porque es lo que distingue un pago de otro del mismo medio; sin plan, la
 * línea queda exactamente como estaba.
 *
 * **`cubreLabel` va al final** (Task 11): qué total cubrió este pago, ya
 * resuelto por `seMuestraCubre`/`ROTULO_CUBRE` en el llamador —`null` en el
 * caso común, que no ensucia la línea de siempre.
 */
export function metaDePago(p: {
  moneda: 'ARS' | 'USD'
  cubre?: 'ARS' | 'USD'
  cotizacion: string
  plan?: string | null
  cubreLabel?: string | null
}): string {
  const cruzaMonedas = baseEnDolares({ moneda: p.moneda, cubre: p.cubre ?? p.moneda })
  const moneda = cruzaMonedas
    ? `${ROTULO_MONEDA[p.moneda]} · cotización ${formatearPrecio(p.cotizacion)}`
    : ROTULO_MONEDA[p.moneda]
  const base = p.plan ? `${p.plan} · ${moneda}` : moneda
  return p.cubreLabel ? `${base} · ${p.cubreLabel}` : base
}

/**
 * Si esta fila necesita decir qué total cubrió el pago.
 *
 * El caso común —una venta sólo en pesos, con un pago que cubre el único
 * total que tiene— no lo necesita: decirlo ahí sería ruido (mismo criterio
 * que ya fijó `lineasDeRecargo`, con `totalUsd = 0` cayendo al renglón único
 * de siempre). Se activa en dos casos: un pago que cubre dólares
 * (`cubre === 'USD'`, siempre digno de aclarar porque no es lo que hace la
 * mayoría de los pagos) o, cuando la VENTA tiene los dos totales, hasta un
 * pago que cubre pesos necesita decirlo — con dos totales en juego, "cubre
 * pesos" deja de ser el default obvio.
 */
export function seMuestraCubre(cubre: 'ARS' | 'USD', venta: { total: Decimal; totalUsd: Decimal }): boolean {
  return cubre === 'USD' || (!venta.total.isZero() && !venta.totalUsd.isZero())
}

/** El texto de `seMuestraCubre`, por moneda. */
export const ROTULO_CUBRE: Record<'ARS' | 'USD', string> = {
  ARS: 'Cubre el total en pesos',
  USD: 'Cubre el total en dólares',
}

/**
 * Las cuatro filas de texto del panel Resumen. La quinta —Estado— no es
 * texto: es el `ChipEstado` compartido con el listado, así que queda afuera
 * de esta función y se renderiza aparte.
 */
export function filasDeResumen(
  v: {
    creadoEn: Date
    usuario: { nombre: string }
    cliente: { nombre: string } | null
  },
  // Ya resuelto por `textoDeComprobante` (lib/ventas/factura.ts): el número
  // de la factura autorizada, "Factura pendiente" o "Sin factura ARCA". El
  // default es el de la venta que nunca se facturó, el caso de casi todas.
  comprobante: string = SIN_FACTURA,
): { fecha: string; vendio: string; cliente: string; comprobante: string } {
  return {
    fecha: `${formatearFechaCorta(v.creadoEn)} · ${formatearHora(v.creadoEn)}`,
    vendio: v.usuario.nombre,
    cliente: v.cliente?.nombre ?? CONSUMIDOR_FINAL,
    comprobante,
  }
}
export type ResumenTexto = ReturnType<typeof filasDeResumen>

/**
 * "Anulada el ... por ...": quién y cuándo, no sólo que está anulada.
 *
 * Extraída y exportada por el mismo motivo que el resto de las funciones de
 * este archivo —que un test la sostenga sin sesión ni request real—, y en
 * este caso además porque un rediseño anterior de esta pantalla llegó a
 * borrar el dato entero (el `select` dejó de pedir `anuladaPor` y el bloque
 * que lo mostraba desapareció) sin que nada lo notara: anular revierte stock
 * y da de baja plata cobrada, y `Venta.anuladaEn`/`anuladaPorId` existen en el
 * schema justamente para responder esa pregunta más tarde.
 *
 * Sin nombre —dueño desactivado, o un dato viejo de antes de este campo— no
 * inventa un "por alguien": dice sólo la fecha, igual que ya hacía la versión
 * original de este texto.
 */
export function notaDeAnulacion(v: { anuladaEn: Date; anuladaPor: { nombre: string } | null }): string {
  return `Anulada el ${formatearFecha(v.anuladaEn)}${v.anuladaPor ? ` por ${v.anuladaPor.nombre}` : ''}.`
}

/** Una fila clave/valor del panel Resumen. Mobile-first: 14px de padding
 *  horizontal en el teléfono (cuerpo `padding [12,14]`), 18px en escritorio
 *  —sin cambios ahí— (design/arandano.pen, frame `WBV5G`, nodos
 *  `eRwl3`/`fMtOE`/`WtVJz`/`f2u3zu`/`jjrWA`, `padding [11,14]`). */
function FilaResumen({ clave, children }: { clave: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b px-[14px] py-[11px] last:border-b-0 lg:px-[18px]">
      <span className="text-[12px] text-muted-foreground">{clave}</span>
      <span className="text-[13px] font-medium text-foreground">{children}</span>
    </div>
  )
}

/** Un ítem vendido, ya resuelto a texto: lo que `Detalle` recibe de verdad,
 *  sin ningún `Decimal` de Prisma cruzando a un fixture de test (mismo
 *  criterio que `FilaDeVenta` en app/(app)/ventas/page.tsx). `subtitulo` y
 *  `meta` son DOS textos distintos con el mismo origen (`subtituloDeItem`):
 *  el primero es lo único que muestra escritorio bajo el nombre; el segundo
 *  —que además suma cantidad × precio— es lo único que muestra el teléfono,
 *  fundido con el subtotal en la meta de la card. */
export type ItemVendido = {
  id: string
  nombre: string
  subtitulo: string
  meta: string
  cantidadFormateada: string
  precioFormateado: string
  subtotalFormateado: string
  /** El IMEI/número de serie de la unidad que se llevó ESTA línea (Task 10),
   *  o `null` sin unidad identificada — que es todo artículo sin
   *  `llevaSerie`, o sea la inmensa mayoría de las ventas. `null` no dibuja
   *  nada, ni el rótulo: es el principio del ciclo entero, "un local que no
   *  usa esto no ve ninguna diferencia". Resuelto por `imeisPorItem`. */
  imei: string | null
}

/**
 * Reparte los IMEI de una venta entre sus ítems, agrupados por artículo.
 *
 * `VentaItem` no lleva `unidadId` — el spec de este ciclo lo descarta a
 * propósito ("Lo que NO se agrega"): con `Unidad.ventaId` alcanza, porque la
 * línea de un artículo con serie es siempre UNA unidad con cantidad 1 (la
 * regla `CANTIDAD_CON_SERIE` de `crearVenta` lo garantiza), y dos líneas del
 * mismo artículo —dos iPhones del mismo modelo— dicen exactamente lo mismo:
 * misma descripción, mismo precio, ambos congelados. A cuál de las dos le
 * toca cuál IMEI es irrelevante, así que el reparto es por ARTÍCULO y no por
 * ítem: se agrupan los IMEI de la venta por `articuloId` y se consumen de a
 * uno por línea de ese artículo, en el orden en que Prisma los devuelva.
 *
 * **El emparejamiento es FIFO por orden de inserción cuando hay más de una
 * línea del mismo artículo** (`cola.shift()`, más abajo): la primera línea de
 * ese artículo en `items` se lleva el primer IMEI de la lista de esa venta, la
 * segunda el segundo, y así — sin ordenar por nada más. Es una asignación
 * arbitraria y ESO es lo que la hace segura: como las dos líneas ya son
 * idénticas (mismo `articuloId`, misma descripción, mismo precio congelados),
 * cualquier IMEI que le toque a cualquiera de las dos describe la venta
 * igual de bien. Si algún día una línea con serie dejara de ser
 * indistinguible de otra del mismo artículo —por ejemplo, si el ciclo del
 * costo por unidad le sumara un precio propio a la unidad—, este supuesto
 * dejaría de valer y haría falta volver a `VentaItem.unidadId` (la opción que
 * el spec descartó acá arriba).
 *
 * Un artículo sin ninguna unidad en esta venta —la inmensa mayoría— no
 * aparece en el resultado. Y desde el ciclo "unidades sin identificar", la
 * cola de un artículo puede tener MENOS IMEI que líneas: una unidad que se
 * vendió sin que nadie escaneara su número no le presta nada a ninguna línea,
 * y esa línea no muestra IMEI. Es lo correcto — sin dato no hay nada que
 * decir— y se ve exactamente igual que una venta de un local que no usa la
 * feature.
 */
export function imeisPorItem(
  items: { id: string; articuloId: string }[],
  unidades: { articuloId: string; imei: string | null }[],
): Map<string, string> {
  // Las unidades SIN identificar se descartan ANTES de armar la cola (ciclo
  // "unidades sin identificar", Task 8), y no al consumirla. El resultado que
  // ve el usuario es el mismo de las dos formas —un `null` en la cola tampoco
  // producía ningún IMEI—, así que esto no arregla ningún defecto: lo que
  // cambia es que la cola pasa a contener sólo IMEI reales, y por lo tanto
  // puede tener MENOS elementos que líneas de ese artículo. Filtrando acá, un
  // `null` no ocupa el turno de una línea; sin filtrar, el turno se lo comía y
  // el IMEI que sí existía caía en la línea siguiente. Las dos describen la
  // venta igual de bien —las líneas del mismo artículo son indistinguibles,
  // ver el docblock— pero sólo una de las dos se puede explicar sin hablar del
  // orden en que Postgres devolvió las filas.
  const porArticulo = new Map<string, string[]>()
  for (const u of unidades) {
    if (u.imei === null) continue
    porArticulo.set(u.articuloId, [...(porArticulo.get(u.articuloId) ?? []), u.imei])
  }
  const resultado = new Map<string, string>()
  for (const item of items) {
    const cola = porArticulo.get(item.articuloId)
    // FIFO: la primera línea de este artículo se lleva el primer IMEI que
    // quedó en la cola. Ver el docblock de la función para por qué el orden
    // no importa.
    const imei = cola?.shift()
    if (imei) resultado.set(item.id, imei)
  }
  return resultado
}

/** Un pago recibido, ya resuelto a texto. `esUsd` decide si el teléfono suma
 *  la línea "entraron $X" bajo la meta —sólo tiene sentido para un pago en
 *  dólares, mismo motivo que `cotizacionVisible`. */
export type PagoRecibido = {
  id: string
  medioLabel: string
  /** El plan con el que se cobró ese pago, ya resuelto por `rotuloDePlan()`,
   *  o `null` sin plan — que es todo pago de antes del ciclo de precios por
   *  forma de pago y cualquier pago nuevo cobrado sin elegir uno. En el
   *  teléfono no tiene celda propia: se funde en la línea de meta, mismo
   *  mecanismo que "Moneda" y "Cotización". */
  planLabel: string | null
  monedaLabel: string
  /** Qué total cubrió este pago ("Cubre el total en dólares"), ya resuelto
   *  por `seMuestraCubre`/`ROTULO_CUBRE` en el llamador — `null` en el caso
   *  común (Task 11), que no agrega nada a la celda "Moneda" de escritorio
   *  ni a la meta del teléfono. Opcional para no romper un fixture que no lo
   *  necesita. */
  cubreLabel?: string | null
  cotizacionFormateada: string
  montoFormateado: string
  enPesosFormateado: string
  meta: string
  esUsd: boolean
}

/** Una corrección de cómo se pagó la venta: quién, cuándo, la nota libre y
 *  cómo estaban los pagos ANTES — la fila de `PagoArchivado` que
 *  `reemplazarPagos` graba antes de reemplazarlos.
 *
 *  A diferencia del resto de las props de `Detalle` (`PagoRecibido`,
 *  `ItemVendido`), viaja con sus `Decimal` de Prisma tal cual, sin pasar por
 *  `datosDelDetalle` para resolverlos a texto: `Detalle` no cruza a un
 *  componente cliente —este archivo no tiene ningún `'use client'`—, así que
 *  no hace falta esa capa, y formatear acá con las MISMAS funciones que ya
 *  usa "Cómo se pagó" (`ROTULO_MEDIO`, `rotuloDePlan`, `precioEnSuMoneda`) es
 *  lo que hace que un pago archivado se lea igual que uno vivo. */
export type EdicionVisible = {
  id: string
  nota: string | null
  creadoEn: Date
  usuario: { nombre: string }
  pagos: {
    id: string
    medio: Medio
    moneda: Moneda
    cubre: Moneda
    monto: Decimal
    cotizacion: Decimal
    recargo: Decimal
    plan: { nombre: string; cuotas: number } | null
  }[]
}

/**
 * El cuerpo entero del detalle de una venta: el panel Resumen, las dos
 * tablas ("Qué se vendió", "Cómo se pagó") y la Zona de riesgo — todo lo que
 * `design/arandano.pen` dibuja en `WBV5G` (Móvil / Venta detalle) y en
 * `App / Venta detalle` (escritorio, nodo `NjMl1`).
 *
 * No abre sesión ni toca Prisma —recibe todo ya resuelto a texto—, así que
 * se renderiza directo en el test con `renderToStaticMarkup` (mismo criterio
 * que `Listado` en app/(app)/ventas/page.tsx).
 *
 * **Las dos tablas siguen el patrón `lg:contents` de la Task 4** (ver el
 * docblock de `Listado`, en app/(app)/ventas/page.tsx:344-408): grid en
 * escritorio con las mismas anchuras que hoy declaraban los `<TableHead>`
 * (`[1fr_100px_130px_140px]` para "Qué se vendió",
 * `[1fr_110px_130px_130px_140px]` para "Cómo se pagó"), tarjetas apiladas en
 * el teléfono. Cada columna que el teléfono no muestra por separado
 * (Cantidad/Precio en la primera, Medio/Moneda/Cotización/Monto/En pesos en
 * la segunda) sigue existiendo como celda `hidden lg:block` — el dato no
 * desaparece, se funde en la línea de "meta" de la card (mismo mecanismo que
 * ya usa "Medios" en `Listado`).
 *
 * **El orden se invierte entre anchos, y por eso las dos columnas de
 * escritorio son `contents lg:flex` en vez de `flex lg:flex`.** El teléfono
 * (`WBV5G`) apila Resumen primero, después "Qué se vendió", "Cómo se pagó",
 * Detalles y por último la Zona de riesgo — pero escritorio pone "Qué se
 * vendió"/"Cómo se pagó" a la izquierda y Resumen/Detalles/Zona de riesgo a
 * la derecha, con "Qué se vendió" ANTES que Resumen en el DOM. Un `order` por
 * card sobre el MISMO árbol no alcanza si las dos columnas siguen siendo
 * cajas reales en las dos anchuras, porque `order` sólo reordena hermanos
 * DENTRO del mismo contenedor flex — así que cada columna se disuelve en el
 * teléfono (`contents`, mismo truco que ya usa `app/(app)/vender/caja.tsx`
 * para su variante píldora): sus cards pasan a ser hijos directos del
 * `flex-col` externo, cada una con su propio `order-N` (1: Resumen, 2: Qué se
 * vendió, 3: Cómo se pagó, 4: Detalles, 5: Correcciones, 6: Zona de riesgo —
 * Correcciones sumó su número entre Detalles y la Zona de riesgo sin
 * renumerar el resto, y le corrió el 5 viejo de la Zona de riesgo al 6). En
 * escritorio (`lg:flex`) cada columna vuelve a ser una caja real y
 * `lg:order-none` restaura el orden natural del DOM adentro de ella (Qué se
 * vendió antes que Cómo se pagó; Resumen antes que Detalles antes que
 * Correcciones antes que Zona de riesgo) — el `order` del teléfono no tiene
 * ningún efecto ahí porque cada columna ya trae sus hijos en el orden que
 * necesita en escritorio (2 en la izquierda, 3 en la derecha).
 *
 * **La banda TOTAL pinta con `--marca`, sólo en el teléfono.** El nodo `Cv4xd`
 * de `WBV5G` declara `fill: $ar-primary-deep` (`--marca`, ver
 * `design/LEEME.md`) en vez del `bg-muted` de hoy — la maqueta la trata como
 * el ancla de esta pantalla ("el importe que se dice en voz alta", mismo
 * criterio que ya documenta `docs/sistema-de-diseno.md` para la banda
 * homóloga de `/vender`). Escritorio no cambia: `lg:bg-muted` restaura
 * exactamente el fondo y los colores de hoy.
 */
export function Detalle({
  resumen, anulada, notaDeAnulacionTexto, items, totalFormateado, lineasDeTotal = null, pagos,
  ofreceAnular, ofreceCorregir, correccion, ventaId, detalle, ediciones, cliente, comprobante,
  facturada = false,
}: {
  resumen: ResumenTexto
  anulada: boolean
  notaDeAnulacionTexto: string | null
  items: ItemVendido[]
  /** El renglón único de siempre: `formatearTotales(cobradoDePagos(venta.pagos))`
   *  —la plata que entró, no la mercadería vendida, aunque en este caso den el
   *  mismo número—, ya con las dos monedas si la venta las tiene. Sigue siendo
   *  la fuente del importe cuando `lineasDeTotal` es `null` — el caso común,
   *  que `lineasDeRecargo()` decide (ver su docblock). */
  totalFormateado: string
  /** El desglose Vendido / Recargo / Cobrado cuando hay algo que desglosar,
   *  ya resuelto a texto por `lineasDeRecargo()` en el llamador. `null` —el
   *  default— deja el renglón único de `totalFormateado`. `destacada` es por
   *  línea y no por posición: desde el ciclo del cobrado por moneda
   *  `lineasDeRecargo()` nunca produce más de una banda destacada —el
   *  renglón "Cobrado" ya lleva las dos monedas cuando hace falta, así que no
   *  hace falta una segunda banda por moneda—, pero `Detalle` sigue
   *  aceptando varias por si hiciera falta. */
  lineasDeTotal?: { rotulo: string; montoFormateado: string; destacada: boolean }[] | null
  pagos: PagoRecibido[]
  /** Si se dibuja el botón de anular: el permiso `VENTAS_ANULAR` Y que la
   *  venta siga cobrada, ya combinados por `seOfreceAnular` en el llamador.
   *  Se llama `ofreceAnular` y no `puedeAnularVenta` a propósito: ese otro
   *  nombre es, diez líneas más abajo en esta misma pantalla, el PERMISO
   *  pelado — sin la parte de "y todavía no está anulada". Dos cosas
   *  distintas con el mismo nombre es exactamente el modo de falla que el
   *  merge con el ciclo de permisos (2026-08-26) tenía que evitar. */
  ofreceAnular: boolean
  /** Si se dibuja el botón de corregir cómo se pagó: `VENTAS_EDITAR` Y que la
   *  venta siga cobrada, ya combinados por `seOfreceCorregir` en el llamador.
   *  Se llama `ofreceCorregir` y no `puedeEditarVenta` por lo mismo que
   *  `ofreceAnular` de acá arriba: el permiso pelado es otra cosa. */
  ofreceCorregir: boolean
  /** Si la venta tiene factura ARCA viva (`conFacturaViva`): la Zona de riesgo
   *  explica en una línea por qué no se ofrece anular ni corregir. Los dos
   *  `ofrece*` ya vienen en falso por eso (`seOfreceAnular`,
   *  `seOfreceCorregir`); esto sólo pone el texto. */
  facturada?: boolean
  /** Todo lo que el diálogo de corrección necesita para precargarse. Viaja
   *  SIEMPRE, con `ofreceCorregir` en falso también: es una decisión de
   *  presentación, no un secreto — son los mismos pagos que la tabla de al
   *  lado ya muestra, con la base reconstruida. */
  correccion: {
    totalArs: string
    totalUsd: string
    pagos: PagoParaCorregir[]
    planes: PlanVisible[]
    hayPagoSinPorcentaje: boolean
  }
  ventaId: string
  /** El texto libre que el local anotó sobre esta venta, o `null` sin nada
   *  cargado todavía — la card se dibuja igual, con el textarea vacío. */
  detalle: string | null
  /** El cliente de la venta para la fila "Cliente" —enlace a su ficha y
   *  "Asignar"/"Cambiar"—, o `null` en consumidor final. Opcional: ausente,
   *  la fila muestra sólo `resumen.cliente`, como antes de la solapa
   *  Clientes. */
  cliente?: { id: string; nombre: string } | null
  /** La bitácora de correcciones, más nueva primero. Lista vacía —el caso
   *  común, toda venta que nunca se corrigió— y la card de "Correcciones"
   *  directamente no se dibuja: a diferencia de "Detalles", acá no hay nada
   *  que cargar. */
  ediciones: EdicionVisible[]
  /** La tarjeta "Comprobante" (plan 2 de facturación ARCA): la factura de la
   *  venta y si se ofrece facturarla. Opcional como `cliente`: ausente —los
   *  fixtures que no la necesitan—, no se dibuja. */
  comprobante?: {
    principal: ComprobanteVisible | null
    anteriores: ComprobanteVisible[]
    ofreceFacturar: boolean
    receptorSugerido: Receptor | null
  }
}) {
  return (
    <div className="flex flex-col gap-3 px-[14px] py-3 lg:gap-4 lg:p-6">
      {/* Sólo en escritorio: en el teléfono la flecha del Topbar (`atras`
          del Encabezado) ya vuelve a /ventas, y dos flechas de volver en la
          misma pantalla es un error. */}
      <Link
        href="/ventas"
        className="hidden w-fit items-center gap-[6px] text-[12px] font-semibold text-muted-foreground lg:flex"
      >
        <ArrowLeft aria-hidden="true" className="size-[14px]" />
        Ventas
      </Link>

      {/* Fila: las dos columnas — qué se vendió/cómo se pagó a la
          izquierda, resumen y anulación a la derecha (design/arandano.pen,
          nodo `NjMl1`). En el teléfono (`WBV5G`) no hay columnas: una sola
          pila, con Resumen primero — ver el docblock de `Detalle`, arriba,
          para el mecanismo `contents lg:flex` + `order-N`. */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:gap-4">
        <div className="contents lg:flex lg:flex-1 lg:flex-col lg:gap-4">
          <div className="order-2 flex flex-col overflow-hidden rounded-2xl border bg-card lg:order-none">
            <div className="border-b px-[14px] py-3 lg:px-[18px] lg:py-[13px]">
              <h2 className={`${estilos.tituloDeCard} text-foreground`}>Qué se vendió</h2>
            </div>
            <div role="table" className="grid grid-cols-1 lg:grid-cols-[1fr_100px_130px_140px]">
              <div role="row" className="hidden lg:contents">
                <div role="columnheader" className="bg-muted px-[7px] py-3 pl-[18px] text-[10px] font-bold tracking-[0.8px] text-muted-foreground uppercase">
                  Artículo
                </div>
                <div role="columnheader" className="bg-muted px-[7px] py-3 text-right text-[10px] font-bold tracking-[0.8px] text-muted-foreground uppercase">
                  Cantidad
                </div>
                <div role="columnheader" className="bg-muted px-[7px] py-3 text-right text-[10px] font-bold tracking-[0.8px] text-muted-foreground uppercase">
                  Precio
                </div>
                <div role="columnheader" className="bg-muted px-[7px] py-3 pr-[18px] text-right text-[10px] font-bold tracking-[0.8px] text-muted-foreground uppercase">
                  Subtotal
                </div>
              </div>

              {/* Los datos CONGELADOS: lo que se cobró ese día, no lo que el
                  artículo vale hoy — VentaItem guarda copia, y todo acá ya
                  llegó formateado desde `DetalleDeVenta` (`subtotalItem()` de
                  lib/ventas/totales.ts, la MISMA función con la que
                  `crearVenta` arma el total). */}
              {/* SIN `last:border-b-0`, a diferencia de la fila de "Cómo se
                  pagó" más abajo, que sí lo lleva — y la asimetría es a
                  propósito, no un olvido (la review final la marcó como
                  candidata a unificar). Lo que viene después de la última
                  fila NO es lo mismo en las dos tablas: acá sigue la banda
                  TOTAL, y ese borde es lo que la separa de la lista, igual
                  que el `border-b` del encabezado la separa por arriba; en
                  "Cómo se pagó" sigue el borde de la card, y ahí el borde de
                  la fila haría una línea doble. Sólo cuenta en el teléfono:
                  en escritorio la fila es `lg:contents`, así que su caja
                  —y con ella su borde— no existe, y quien dibuja las líneas
                  es cada celda con `lg:group-last:border-b-0`. */}
              {items.map((i) => (
                <div
                  key={i.id}
                  role="row"
                  className="group flex flex-col gap-[5px] border-b p-[11px] px-[14px] lg:contents"
                >
                  {/* Nombre + subtítulo (SKU/Servicio): la celda "Artículo"
                      de escritorio, sin cambios — es la más alta de la fila
                      (dos líneas), así que no lleva envoltorio de centrado
                      (mismo criterio que "Cliente" en `Listado`). En el
                      teléfono el subtítulo se oculta: ya va fundido, junto
                      con cantidad y precio, en la meta de más abajo. */}
                  <div role="cell" className="lg:border-b lg:p-[11px] lg:px-[7px] lg:pl-[18px] lg:group-hover:bg-muted/50 lg:group-last:border-b-0 lg:transition-colors">
                    <div className="flex flex-col gap-0.5 whitespace-normal">
                      <span className="text-[14px] font-medium text-foreground lg:text-sm">{i.nombre}</span>
                      <span className="hidden text-[11px] text-muted-foreground lg:block">{i.subtitulo}</span>
                      {/* El IMEI de la unidad que se llevó esta línea (Task
                          10) — UNA sola vez, en un `<div>` sin `hidden`, así
                          que se ve en los dos anchos sin duplicar el árbol
                          (mismo criterio que "un solo árbol, no dos
                          presentaciones" del ciclo móvil). Sin unidad, `i.imei`
                          es `null` y no se dibuja nada: ni esta línea ni
                          ningún rótulo "IMEI" — es lo que deja a una venta sin
                          unidades verse exactamente como antes de este
                          ciclo. */}
                      {i.imei && (
                        <span className="text-[11px] text-muted-foreground">IMEI {i.imei}</span>
                      )}
                    </div>
                  </div>

                  {/* Meta del teléfono: subtítulo + cantidad × precio a la
                      izquierda, subtotal a la derecha — oculta en
                      escritorio, donde esos tres números ya tienen su propia
                      celda. */}
                  <div className="flex items-center justify-between gap-[10px] lg:hidden">
                    <span className="text-[11px] text-muted-foreground">{i.meta}</span>
                    <span className={`${estilos.archivo} text-[15px] font-semibold text-foreground tabular-nums`}>
                      {i.subtotalFormateado}
                    </span>
                  </div>

                  {/* Cantidad — su propia celda, sólo escritorio.

                      Las celdas de escritorio de las DOS tablas de esta
                      pantalla llevan `text-sm` propio, sin prefijo. Antes de
                      esta rama lo heredaban del `<Table>` de shadcn
                      (components/ui/table.tsx), que se fue con el grid; acá
                      ningún ancestro lo repone —`.archivo` sólo declara la
                      familia, y el contenedor es un `<div>` con borde, no un
                      `<Card>` de shadcn, que sí lo trae (por eso el carrito
                      de /vender no lo necesitó)—, así que sin esto caerían a
                      los 16 px del navegador. Los 14 px valen en los dos
                      anchos: son los de escritorio de antes de la rama, y en
                      el teléfono estas celdas están ocultas. */}
                  <div role="cell" className={`${estilos.archivo} hidden text-right text-sm text-foreground tabular-nums lg:block lg:border-b lg:p-[11px] lg:px-[7px] lg:group-hover:bg-muted/50 lg:group-last:border-b-0 lg:transition-colors`}>
                    <div className="lg:flex lg:h-full lg:items-center lg:justify-end">{i.cantidadFormateada}</div>
                  </div>

                  {/* Precio — su propia celda, sólo escritorio. */}
                  <div role="cell" className={`${estilos.archivo} hidden text-right text-sm text-foreground-soft tabular-nums lg:block lg:border-b lg:p-[11px] lg:px-[7px] lg:group-hover:bg-muted/50 lg:group-last:border-b-0 lg:transition-colors`}>
                    <div className="lg:flex lg:h-full lg:items-center lg:justify-end">{i.precioFormateado}</div>
                  </div>

                  {/* Subtotal — su propia celda, sólo escritorio (el
                      teléfono ya lo mostró arriba, en la meta). */}
                  <div role="cell" className={`${estilos.archivo} hidden text-right text-sm font-semibold text-foreground tabular-nums lg:block lg:border-b lg:p-[11px] lg:px-[7px] lg:pr-[18px] lg:group-hover:bg-muted/50 lg:group-last:border-b-0 lg:transition-colors`}>
                    <div className="lg:flex lg:h-full lg:items-center lg:justify-end">{i.subtotalFormateado}</div>
                  </div>
                </div>
              ))}
            </div>

            {/* Un renglón ("Total") sin nada que desglosar — toda venta
                grabada antes de este ciclo, y la mayoría después —, o el
                desglose Vendido / Recargo (o Descuento) / Cobrado que arma
                `lineasDeRecargo()` (Task 8, y ciclo del cobrado por moneda):
                "Vendido" es la mercadería a precio de lista y "Cobrado" es la
                plata que entró de verdad, cada uno con las dos monedas juntas
                cuando hace falta — ya no hay una banda "Total en dólares"
                aparte. Cada línea trae su propio `destacada`, pero desde este
                ciclo hay UNA sola banda destacada ("Cobrado", o "Total" en el
                renglón único): `--marca` en el teléfono (design/arandano.pen,
                nodo `Cv4xd`), `bg-muted` de siempre en escritorio — ver el
                docblock de `Detalle`, arriba. `design/arandano.pen` no dibuja
                ningún desglose —es anterior a los planes de pago y al precio
                en dólares—, y la deuda queda anotada en
                docs/correcciones-pendientes-del-pen.md, entradas 21 y 23. */}
            <div className="flex flex-col">
              {(lineasDeTotal ?? [{ rotulo: 'Total', montoFormateado: totalFormateado, destacada: true }]).map(
                ({ rotulo, montoFormateado, destacada }) =>
                  destacada ? (
                    <div
                      key={rotulo}
                      className="flex items-center justify-between bg-[var(--marca)] px-[14px] py-[13px] lg:bg-muted lg:px-[18px] lg:py-[14px]"
                    >
                      <span className="text-[10px] font-bold tracking-[1px] text-[var(--marca-soft)] uppercase lg:tracking-[1.2px] lg:text-muted-foreground">
                        {rotulo}
                      </span>
                      <span
                        className={`${estilos.archivo} text-[22px] font-semibold text-[var(--marca-foreground)] tabular-nums lg:text-foreground`}
                      >
                        {montoFormateado}
                      </span>
                    </div>
                  ) : (
                    <div
                      key={rotulo}
                      className="flex items-center justify-between border-b px-[14px] py-[11px] lg:px-[18px] lg:py-[12px]"
                    >
                      <span className="text-[12px] text-muted-foreground">{rotulo}</span>
                      <span
                        className={`${estilos.archivo} text-[13px] font-semibold text-foreground-soft tabular-nums`}
                      >
                        {montoFormateado}
                      </span>
                    </div>
                  ),
              )}
            </div>
          </div>

          <div className="order-3 flex flex-col overflow-hidden rounded-2xl border bg-card lg:order-none">
            {/* El encabezado pasa a ser un flex con el título a la izquierda y
                el botón de corregir a la derecha. Se renderiza IGUAL en los dos
                anchos —no lleva `hidden lg:flex`, a diferencia de las
                `acciones` de `<Encabezado>`—, así que UNA sola copia del botón
                alcanza: la regla de las dos copias exige la segunda cuando el
                Topbar esconde la primera, y acá no la esconde nadie. */}
            <div className="flex items-center justify-between gap-2 border-b px-[14px] py-3 lg:px-[18px] lg:py-[13px]">
              <h2 className={`${estilos.tituloDeCard} text-foreground`}>Cómo se pagó</h2>
              {ofreceCorregir && (
                <CorregirPagos
                  ventaId={ventaId}
                  totalArs={correccion.totalArs}
                  totalUsd={correccion.totalUsd}
                  pagos={correccion.pagos}
                  planes={correccion.planes}
                  hayPagoSinPorcentaje={correccion.hayPagoSinPorcentaje}
                />
              )}
            </div>
            <div role="table" className="grid grid-cols-1 lg:grid-cols-[1fr_150px_110px_130px_130px_140px]">
              <div role="row" className="hidden lg:contents">
                <div role="columnheader" className="bg-muted px-[7px] py-3 pl-[18px] text-[10px] font-bold tracking-[0.8px] text-muted-foreground uppercase">
                  Medio
                </div>
                {/* Con qué plan se cobró (Task 8) — "—" sin plan, que es todo
                    pago de antes de este ciclo y cualquier pago nuevo cobrado
                    sin elegir uno. */}
                <div role="columnheader" className="bg-muted px-[7px] py-3 text-[10px] font-bold tracking-[0.8px] text-muted-foreground uppercase">
                  Plan
                </div>
                <div role="columnheader" className="bg-muted px-[7px] py-3 text-[10px] font-bold tracking-[0.8px] text-muted-foreground uppercase">
                  Moneda
                </div>
                <div role="columnheader" className="bg-muted px-[7px] py-3 text-right text-[10px] font-bold tracking-[0.8px] text-muted-foreground uppercase">
                  Cotización
                </div>
                <div role="columnheader" className="bg-muted px-[7px] py-3 text-right text-[10px] font-bold tracking-[0.8px] text-muted-foreground uppercase">
                  Monto
                </div>
                <div role="columnheader" className="bg-muted px-[7px] py-3 pr-[18px] text-right text-[10px] font-bold tracking-[0.8px] text-muted-foreground uppercase">
                  En pesos
                </div>
              </div>

              {pagos.map((p) => (
                <div
                  key={p.id}
                  role="row"
                  className="group flex flex-col gap-1 border-b p-[11px] px-[14px] last:border-b-0 lg:contents"
                >
                  {/* Fila superior del teléfono: medio + monto — oculta en
                      escritorio, donde cada uno ya tiene su propia celda. */}
                  <div className="flex items-center justify-between gap-[10px] lg:hidden">
                    <span className="text-[14px] font-medium text-foreground">{p.medioLabel}</span>
                    <span className={`${estilos.archivo} text-[15px] font-semibold text-foreground tabular-nums`}>
                      {p.montoFormateado}
                    </span>
                  </div>

                  {/* Medio — su propia celda, sólo escritorio. Todas las
                      celdas de esta tabla son de una sola línea —a
                      diferencia de "Artículo" en la de arriba—, así que
                      TODAS necesitan el envoltorio de centrado (ninguna es
                      "la más alta" de por sí). */}
                  <div role="cell" className="hidden text-sm text-foreground lg:block lg:border-b lg:p-[11px] lg:px-[7px] lg:pl-[18px] lg:group-hover:bg-muted/50 lg:group-last:border-b-0 lg:transition-colors">
                    <div className="lg:flex lg:h-full lg:items-center">{p.medioLabel}</div>
                  </div>

                  {/* Plan — su propia celda, sólo escritorio (el teléfono la
                      funde en la meta, igual que Moneda y Cotización). */}
                  <div role="cell" className="hidden text-sm text-foreground-soft lg:block lg:border-b lg:p-[11px] lg:px-[7px] lg:group-hover:bg-muted/50 lg:group-last:border-b-0 lg:transition-colors">
                    <div className="lg:flex lg:h-full lg:items-center">{p.planLabel ?? '—'}</div>
                  </div>

                  {/* Moneda — su propia celda, sólo escritorio (el teléfono
                      la funde en la meta). `cubreLabel` (Task 11) agrega una
                      segunda línea, más chica, sólo cuando corresponde
                      (`seMuestraCubre`) — el caso común sigue siendo una
                      sola línea, igual que antes. Por eso el envoltorio pasa
                      de `items-center` a `flex-col justify-center`: con una
                      sola línea el resultado es idéntico (una fila
                      centrada), y con dos apila sin desalinear el borde de
                      la celda (que sigue estirada — mismo criterio que el
                      resto de las celdas de esta tabla). */}
                  <div role="cell" className="hidden text-sm text-foreground lg:block lg:border-b lg:p-[11px] lg:px-[7px] lg:group-hover:bg-muted/50 lg:group-last:border-b-0 lg:transition-colors">
                    <div className="lg:flex lg:h-full lg:flex-col lg:justify-center lg:gap-0.5">
                      <span>{p.monedaLabel}</span>
                      {p.cubreLabel && <span className="text-[10px] text-muted-foreground">{p.cubreLabel}</span>}
                    </div>
                  </div>

                  {/* Cotización — su propia celda, sólo escritorio. */}
                  <div role="cell" className={`${estilos.archivo} hidden text-right text-sm text-foreground-soft tabular-nums lg:block lg:border-b lg:p-[11px] lg:px-[7px] lg:group-hover:bg-muted/50 lg:group-last:border-b-0 lg:transition-colors`}>
                    <div className="lg:flex lg:h-full lg:items-center lg:justify-end">{p.cotizacionFormateada}</div>
                  </div>

                  {/* Monto — su propia celda, sólo escritorio (el teléfono
                      ya lo mostró arriba). Cada moneda con su formateador ya
                      resuelto en `montoFormateado` — `formatearPrecio` ya
                      emite el `$` de pesos, así que anteponerle "US$ " a mano
                      daba "US$ $ 0,80". */}
                  <div role="cell" className={`${estilos.archivo} hidden text-right text-sm text-foreground tabular-nums lg:block lg:border-b lg:p-[11px] lg:px-[7px] lg:group-hover:bg-muted/50 lg:group-last:border-b-0 lg:transition-colors`}>
                    <div className="lg:flex lg:h-full lg:items-center lg:justify-end">{p.montoFormateado}</div>
                  </div>

                  {/* En pesos — su propia celda, sólo escritorio (el
                      teléfono la muestra abajo, sólo si es un pago en
                      dólares). `pesosEntregados()` de lib/ventas/totales.ts
                      — y no `montoEnPesos`, que multiplicaría dos veces un
                      pago en pesos que cubre el total en dólares. Desde el
                      arreglo de "Cómo entró la plata" (Task 3 del ciclo del
                      dashboard), `componerPorMedio` ya NO usa esta función
                      —lee `Pago.monto` tal cual, sin cotización de por
                      medio—, así que esta celda es hoy su único lector de
                      producción. */}
                  <div role="cell" className={`${estilos.archivo} hidden text-right text-sm font-semibold text-foreground tabular-nums lg:block lg:border-b lg:p-[11px] lg:px-[7px] lg:pr-[18px] lg:group-hover:bg-muted/50 lg:group-last:border-b-0 lg:transition-colors`}>
                    <div className="lg:flex lg:h-full lg:items-center lg:justify-end">{p.enPesosFormateado}</div>
                  </div>

                  {/* Meta del teléfono: moneda (+ cotización si es dólares)
                      y, sólo para un pago en dólares, "entraron $X" — un
                      pago en pesos no tiene nada más que decir ahí, mismo
                      motivo que ya explica `cotizacionVisible`. */}
                  <div className="flex items-center justify-between gap-[10px] lg:hidden">
                    <span className="text-[11px] text-muted-foreground">{p.meta}</span>
                    {p.esUsd && (
                      <span className="text-[11px] font-semibold text-foreground-soft">
                        entraron {p.enPesosFormateado}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="contents lg:flex lg:w-[324px] lg:shrink-0 lg:flex-col lg:gap-4">
          <div className="order-1 flex flex-col overflow-hidden rounded-2xl border bg-card lg:order-none">
            <div className="border-b px-[14px] py-3 lg:px-[18px] lg:py-[13px]">
              <h2 className={`${estilos.tituloDeCard} text-foreground`}>Resumen</h2>
            </div>
            <div className="flex flex-col">
              <FilaResumen clave="Fecha">{resumen.fecha}</FilaResumen>
              <FilaResumen clave="Vendió">{resumen.vendio}</FilaResumen>
              <FilaResumen clave="Cliente">
                {/* Con `cliente` (lo pasa page.tsx), el nombre enlaza a la
                    ficha y al lado está "Asignar"/"Cambiar" (ciclo de la
                    solapa Clientes). Sin él —los fixtures de test que no lo
                    necesitan—, el texto de siempre. */}
                {cliente === undefined ? (
                  resumen.cliente
                ) : (
                  <ClienteDeLaVenta ventaId={ventaId} cliente={cliente} nombreMostrado={resumen.cliente} />
                )}
              </FilaResumen>
              <FilaResumen clave="Estado">
                <ChipEstado anulada={anulada} />
              </FilaResumen>
              <FilaResumen clave="Comprobante">{resumen.comprobante}</FilaResumen>
            </div>
          </div>

          {/* Comprobante (plan 2 de facturación ARCA): pegada al Resumen, en
              las dos disposiciones —en el teléfono comparte su `order-1` y la
              sigue por orden del árbol—, porque es lo primero que se viene a
              mirar cuando la factura no salió en el cobro. Sólo existe si hay
              algo que mostrar o que hacer: con la facturación apagada y sin
              comprobantes, la fila del Resumen ya dice "Sin factura ARCA". */}
          {comprobante && (comprobante.principal || comprobante.ofreceFacturar) && (
            <div className="order-1 flex flex-col overflow-hidden rounded-2xl border bg-card lg:order-none">
              <TarjetaComprobante
                ventaId={ventaId}
                principal={comprobante.principal}
                anteriores={comprobante.anteriores}
                ofreceFacturar={comprobante.ofreceFacturar}
                receptorSugerido={comprobante.receptorSugerido}
              />
            </div>
          )}

          {/* El detalle de la venta (sin frame en design/arandano.pen — ver
              docs/correcciones-pendientes-del-pen.md): card propia y no una
              fila del panel Resumen, que es de sólo lectura con un formato
              fijo. Se dibuja SIEMPRE, con o sin dato: es el lugar donde el
              detalle se carga cuando aparece después, así que esconderla vacía
              sería esconder el caso que este ciclo existe para atender.

              Va pegada al Resumen y por encima de la Zona de riesgo: describe
              la venta, y la acción destructiva se queda última en las dos
              disposiciones. */}
          <div className="order-4 flex flex-col overflow-hidden rounded-2xl border bg-card lg:order-none">
            <div className="border-b px-[14px] py-3 lg:px-[18px] lg:py-[13px]">
              <h2 className={`${estilos.tituloDeCard} text-foreground`}>Detalles</h2>
            </div>
            <div className="p-[14px] lg:p-4">
              <DetalleDeLaVenta ventaId={ventaId} detalle={detalle} />
            </div>
          </div>

          {/* Correcciones: la bitácora de cómo se pagó esta venta. SÓLO se
              dibuja si hubo alguna — a diferencia de Detalles, arriba, que se
              dibuja vacía a propósito porque es el lugar donde el dato se
              carga. Acá no hay nada que cargar, así que un local que nunca
              corrigió una venta no ve ninguna diferencia.

              Va después de Detalles y antes de la Zona de riesgo, en las dos
              disposiciones: describe la venta, y la acción destructiva se
              queda última (ver el docblock de `Detalle`, más arriba, para la
              renumeración de `order-*` que esto le pidió a la Zona de
              riesgo). */}
          {ediciones.length > 0 && (
            <div className="order-5 flex flex-col overflow-hidden rounded-2xl border bg-card lg:order-none">
              <div className="border-b px-[14px] py-3 lg:px-[18px] lg:py-[13px]">
                <h2 className={`${estilos.tituloDeCard} text-foreground`}>Correcciones</h2>
              </div>
              <div className="flex flex-col p-[14px] lg:p-4">
                {ediciones.map((e) => (
                  <div key={e.id} className="flex flex-col gap-1.5 border-b pb-3 text-[12px] last:border-b-0 last:pb-0 [&:not(:first-child)]:pt-3">
                    <p className="text-foreground">
                      <span className="font-semibold">{e.usuario.nombre}</span> corrigió los pagos el{' '}
                      {formatearFecha(e.creadoEn)} a las {formatearHora(e.creadoEn)}
                    </p>
                    {e.nota !== null && <p className="text-muted-foreground">{e.nota}</p>}
                    <ul className="flex flex-col gap-0.5 text-muted-foreground">
                      {e.pagos.map((p) => {
                        const planLabel = rotuloDePlan(p.plan)
                        return (
                          <li key={p.id}>
                            {ROTULO_MEDIO[p.medio]}
                            {planLabel !== null && ` · ${planLabel}`}
                            {' · '}
                            {precioEnSuMoneda(p.monto.toString(), p.moneda)}
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Zona de riesgo (design/arandano.pen, nodo `TIlD3`): la maqueta
              sólo dibuja el texto de advertencia, sin ningún botón — no
              existe ningún frame de venta anulada contra el que confirmar si
              el botón va en otro lado, así que se lo deja exactamente donde
              el texto lo ubica (ver relevamiento.md, punto 6). El texto
              queda visible para cualquier rol —explica por qué alguien
              puede no tener el botón—, y el botón mismo lo gobierna el
              permiso `VENTAS_ANULAR` (ciclo de permisos por usuario,
              2026-08-26): sigue en `DUENO` siempre y en `EMPLEADO` sólo si
              se lo otorgaron. El texto de abajo ("Sólo el dueño puede
              hacerlo") es copy literal del `.pen` y quedó desactualizado por
              esa conversión — ver docs/correcciones-pendientes-del-pen.md.

              Una vez anulada no hay nada que ADVERTIR —la acción ya no se
              puede tomar—, pero sí algo que INFORMAR: quién y cuándo. La
              maqueta no dice nada sobre este estado (no dibuja ningún frame
              de venta anulada, ni de escritorio ni del teléfono), y "no dice
              nada" no es "sacalo": el dato vive en
              `Venta.anuladaEn`/`anuladaPorId` desde el schema original, y una
              venta anulada revierte stock y da de baja plata cobrada —
              perder de vista quién lo hizo y cuándo es perder el único
              rastro de una operación que mueve caja e inventario. Ocupa el
              mismo lugar que la advertencia, así que la columna nunca queda
              con las dos cosas a la vez. */}
          {notaDeAnulacionTexto ? (
            <Alert className="order-6 rounded-2xl bg-destructive-soft px-[14px] py-[14px] lg:order-none lg:px-4 lg:py-4">
              <AlertDescription className="text-[11px] leading-[1.45] text-destructive opacity-85">
                {notaDeAnulacionTexto}
              </AlertDescription>
            </Alert>
          ) : (
            <div className="order-6 flex flex-col gap-[9px] rounded-2xl bg-destructive-soft p-[14px] lg:order-none lg:p-4">
              <div className="flex items-center gap-[7px]">
                <TriangleAlert aria-hidden="true" className="size-[14px] text-destructive" />
                <span className="text-[13px] font-bold text-destructive">Anular la venta</span>
              </div>
              <p className="text-[11px] leading-[1.45] text-destructive opacity-85">
                El stock vuelve al inventario con movimientos compensatorios. Los
                movimientos originales no se borran. Sólo el dueño puede hacerlo.
              </p>
              {facturada && (
                <p className="text-[11px] leading-[1.45] font-semibold text-destructive">{BLOQUEO_POR_FACTURA}</p>
              )}
              {ofreceAnular && <AnularVenta ventaId={ventaId} />}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** Lo que `datosDelDetalle` resuelve: todo lo que `Detalle` necesita, ya en
 *  texto, más lo que el Server Component necesita ADEMÁS de `Detalle`
 *  (`numero` para el título del Encabezado, `anuladaEn` crudo para
 *  `seOfreceAnular`, que también depende del permiso — algo que esta función
 *  no puede resolver porque no abre sesión). */
export type DatosDelDetalle = {
  numero: number
  anuladaEn: Date | null
  resumen: ResumenTexto
  anulada: boolean
  notaDeAnulacionTexto: string | null
  items: ItemVendido[]
  totalFormateado: string
  lineasDeTotal: { rotulo: string; montoFormateado: string; destacada: boolean }[] | null
  pagos: PagoRecibido[]
  detalle: string | null
  cliente: { id: string; nombre: string } | null
  /** Todo lo que el diálogo de corrección necesita, ya en texto: los dos
   *  totales de la mercadería, los pagos con su BASE reconstruida
   *  (`baseDePagoGuardado`), los planes vigentes del local y si algún pago se
   *  cobró antes de que existiera `Pago.porcentaje`. */
  correccion: {
    totalArs: string
    totalUsd: string
    pagos: PagoParaCorregir[]
    planes: PlanVisible[]
    hayPagoSinPorcentaje: boolean
  }
  /** La bitácora de correcciones, más nueva primero — tal cual la devuelve
   *  el `select` de más abajo, sin resolver a texto (ver el docblock de
   *  `EdicionVisible`). */
  ediciones: EdicionVisible[]
  /** La factura de la venta, ya resuelta a texto por `tarjetaDeComprobante`. */
  comprobante: ReturnType<typeof tarjetaDeComprobante>
  /** Si tiene factura ARCA viva: no se anula ni se corrige (`conFacturaViva`). */
  facturada: boolean
  /** El comprador con el que "Facturar" arranca: el del cliente de la venta,
   *  si su ficha tiene documento. */
  receptorSugerido: Receptor | null
}

/**
 * La consulta y el armado de props del detalle de una venta, separados del
 * Server Component por el mismo motivo que ya separó `totalDelPeriodo` y
 * `pagosDelPeriodo` de `app/(app)/ventas/page.tsx`: page.test.tsx (colocado
 * con la pantalla) sólo puede probar funciones que no abren sesión ni tocan
 * Prisma, y sin esta función el `select` de Task 10 —el que trae
 * `venta.unidades` para mostrar los IMEI— sólo se podía verificar abriendo la
 * pantalla en un navegador. Con ella, `test/ventas.test.ts` arma una venta
 * real (con y sin unidades) y ejercita la MISMA consulta que corre en
 * producción.
 *
 * No recibe la sesión ni resuelve `ofreceAnular`: ese permiso (`VENTAS_ANULAR`)
 * depende de quién pide la pantalla, y esta función es sólo la mitad que no
 * depende de eso — el llamador combina `anuladaEn` con el permiso vía
 * `seOfreceAnular`.
 *
 * `null` cuando la venta no existe o es de otro tenant (RLS ya filtró): el
 * llamador lo traduce a `notFound()`, sin distinguir los dos casos —
 * distinguirlos filtraría qué ids existen.
 */
export async function datosDelDetalle(tenantId: string, ventaId: string): Promise<DatosDelDetalle | null> {
  const venta = await prismaParaTenant(tenantId).venta.findUnique({
    where: { id: ventaId },
    select: {
      // `recargo` para el pie de "Qué se vendió" (Task 8): `lineasDeRecargo`
      // decide con este número, junto con `total`/`totalUsd` y los pagos, si
      // desglosa Vendido/Recargo/Cobrado o deja el único "Total" de siempre.
      // `totalUsd` entra por lo mismo: `vendidoDeVenta()` lo necesita para esa
      // comparación, aunque el renglón único ya no lo use — lo arma
      // `cobradoDePagos(venta.pagos)`.
      id: true, numero: true, total: true, recargo: true, creadoEn: true, anuladaEn: true, totalUsd: true,
      // Texto libre del local sobre esta venta. Se muestra y se edita en su
      // propia card; no entra en ningún cálculo.
      detalle: true,
      usuario: { select: { nombre: true } },
      // Quién anuló, no sólo que esté anulada: `Venta.anuladaPorId` existe en
      // el schema para responder esa pregunta (CLAUDE.md, el modelo `Pago`
      // vecino explica el mismo criterio para lo que SÍ guarda cada fila), y
      // test/ventas.test.ts la asevera en la base — sin este campo en el
      // select no hay ninguna pantalla que la muestre.
      anuladaPor: { select: { nombre: true } },
      // `id` para enlazar la ficha (/clientes/[id]) desde la fila "Cliente".
      cliente: { select: { id: true, nombre: true, documentoTipo: true, documentoNumero: true, condicionIva: true } },
      items: {
        select: {
          id: true, descripcion: true, cantidad: true, precioUnitario: true,
          // `moneda` (Task 11): congelada en el ítem desde el artículo,
          // igual que `descripcion`/`precioUnitario` — el precio se muestra
          // en SU moneda, sin convertir.
          moneda: true,
          // `articuloId` (Task 10): es por donde `imeisPorItem` empareja cada
          // línea con el IMEI que le toca — `VentaItem` no lleva `unidadId`
          // (ver su docblock), así que el reparto es por artículo.
          articuloId: true,
          articulo: { select: { sku: true, tipo: true } },
        },
      },
      pagos: {
        select: {
          id: true, medio: true, moneda: true, monto: true, cotizacion: true,
          // `recargo` (corrección de pagos): `baseDePagoGuardado` lo necesita
          // para volver del `monto` guardado —que ya lo incluye— a la BASE,
          // que es lo que el diálogo precarga y lo único que el motor valida
          // contra los dos totales.
          recargo: true,
          // `cubre` (Task 11): qué total de la venta paga esta fila —
          // `seMuestraCubre` decide con esto y con los dos totales de la
          // venta si hace falta decirlo.
          cubre: true,
          // Sin filtrar por `desactivadoEn`: la FK `Pago.planDePagoId` es
          // `Restrict` y la baja de un plan es lógica (Task 1), así que la
          // fila del plan sigue estando ahí aunque el local ya no lo ofrezca.
          // Es a propósito — una venta de marzo tiene que seguir diciendo con
          // qué plan se cobró, no importa si ese plan sigue vigente hoy.
          // Confirmado contra la base en test/ventas.test.ts.
          plan: { select: { nombre: true, cuotas: true } },
          // Para precargar el diálogo de corrección: el id del plan (el
          // `plan: { nombre, cuotas }` de al lado es para mostrar) y el
          // porcentaje congelado, que es lo que decide si el diálogo avisa que
          // ese pago se va a recalcular con el porcentaje de hoy.
          planDePagoId: true,
          porcentaje: true,
        },
      },
      // La bitácora de correcciones. Va en la misma consulta que el resto: es
      // una sola pantalla y ya trae siete cosas.
      ediciones: {
        select: {
          id: true, nota: true, creadoEn: true,
          usuario: { select: { nombre: true } },
          pagos: {
            select: {
              id: true, medio: true, moneda: true, cubre: true,
              monto: true, cotizacion: true, recargo: true,
              plan: { select: { nombre: true, cuotas: true } },
            },
          },
        },
        orderBy: { creadoEn: 'desc' },
      },
      // Los equipos que se llevó la venta (Task 10): sólo existe una fila acá
      // para un artículo con `llevaSerie` — la inmensa mayoría de las ventas
      // no trae ninguna, y `imeisPorItem` con la lista vacía no le agrega
      // nada a ningún ítem.
      unidades: { select: { articuloId: true, imei: true } },
    },
  })
  if (!venta) return null

  // DESPUÉS del `findUnique` y no en paralelo: con una venta que no existe
  // —un id tipeado en la barra de direcciones— esta consulta no le sirve a
  // nadie, y la pantalla ya dispara varias.
  //
  // Los vigentes MÁS los que ESTA venta ya usó, y ninguno otro. Un plan dado
  // de baja no se puede volver a elegir para un cobro nuevo —el motor lo
  // rechaza igual que a uno inexistente—, así que ofrecerlo sería ofrecer un
  // error; pero el que la venta ya traía sí lo acepta `reemplazarPagos`
  // (`planesDeLaVenta`, lib/ventas/pagos.ts), y si no estuviera en esta lista
  // el `Select` de esa fila quedaría EN BLANCO: se leería como "sin plan", y
  // guardar desde ahí reescribiría el pago a precio de lista. Las dos mitades
  // son la misma regla de siempre —ofrecer exactamente lo que el servidor
  // acepta—, y el diálogo los dibuja marcados (`rotuloDePlanEnElSelector`).
  //
  // El plan con el que se cobró un pago viejo se sigue MOSTRANDO igual, por
  // el `plan: { select: … }` de arriba, que no filtra por baja.
  const planesDeLaVenta = new Set(
    venta.pagos.flatMap((p) => (p.planDePagoId !== null ? [p.planDePagoId] : [])),
  )
  const [todosLosPlanes, comprobantes] = await Promise.all([
    planesDelTenant(tenantId, { incluirDesactivados: true }),
    // Los comprobantes de la venta, el más nuevo primero. Es otra consulta
    // y no parte del `select` de arriba porque el motor (lib/facturacion/
    // comprobantes.ts) es quien sabe leerlos; acá va una sola por pantalla.
    comprobantesDeVenta(tenantId, ventaId),
  ])
  const planes = todosLosPlanes.filter((p) => p.desactivadoEn === null || planesDeLaVenta.has(p.id))
  const comprobante = tarjetaDeComprobante(comprobantes)

  const resumen = filasDeResumen(venta, textoDeComprobante(comprobante.principal))
  const anulada = venta.anuladaEn !== null
  // `null` cuando no hace falta desglosar —la regla exacta la fija
  // `hayQueDesglosar` (lib/ventas/cobrado.ts), no "sin recargo": una venta en
  // dólares pagada en dólares también cae en `null`, y una sin recargo pero
  // que cruza monedas SÍ desglosa—. Ahí el pie de "Qué se vendió" cae al
  // renglón único "Total" de siempre, más abajo.
  const lineasDeTotal = lineasDeRecargo(venta)
  const imeis = imeisPorItem(venta.items, venta.unidades)

  const items: ItemVendido[] = venta.items.map((i) => {
    const subtitulo = subtituloDeItem(i.articulo)
    const cantidad = i.cantidad.toString()
    const precioUnitario = i.precioUnitario.toString()
    return {
      id: i.id,
      nombre: i.descripcion,
      subtitulo,
      meta: metaDeItem({ subtitulo, cantidad, precioUnitario, moneda: i.moneda }),
      cantidadFormateada: formatearCantidad(cantidad),
      // `precioEnSuMoneda` y no `formatearPrecio` a secas (Task 11): un ítem
      // en dólares muestra su precio y su subtotal con "US$", sin
      // convertirlos a pesos.
      precioFormateado: precioEnSuMoneda(precioUnitario, i.moneda),
      subtotalFormateado: precioEnSuMoneda(subtotalItem(i.cantidad, i.precioUnitario).toString(), i.moneda),
      imei: imeis.get(i.id) ?? null,
    }
  })

  const pagos: PagoRecibido[] = venta.pagos.map((p) => {
    const cotizacion = p.cotizacion.toString()
    const planLabel = rotuloDePlan(p.plan)
    // Qué total cubrió (Task 11): `null` en el caso común —una venta sólo en
    // pesos con un pago que cubre pesos—, que no debe agregar nada ni a la
    // celda "Moneda" de escritorio ni a la meta del teléfono.
    const cubreLabel = seMuestraCubre(p.cubre, venta) ? ROTULO_CUBRE[p.cubre] : null
    return {
      id: p.id,
      medioLabel: ROTULO_MEDIO[p.medio],
      monedaLabel: ROTULO_MONEDA[p.moneda],
      cubreLabel,
      cotizacionFormateada: cotizacionVisible({ moneda: p.moneda, cubre: p.cubre, cotizacion }),
      // `precioEnSuMoneda` y no el ternario a mano: es exactamente el que ese
      // helper encapsula, y las otras dos celdas de plata de este mismo `map`
      // ya lo usan.
      montoFormateado: precioEnSuMoneda(p.monto.toString(), p.moneda),
      enPesosFormateado: formatearPrecio(pesosEntregados(p).toString()),
      planLabel,
      meta: metaDePago({ moneda: p.moneda, cubre: p.cubre, cotizacion, plan: planLabel, cubreLabel }),
      esUsd: p.moneda === 'USD',
    }
  })

  return {
    numero: venta.numero,
    anuladaEn: venta.anuladaEn,
    resumen,
    anulada,
    notaDeAnulacionTexto: venta.anuladaEn ? notaDeAnulacion({ anuladaEn: venta.anuladaEn, anuladaPor: venta.anuladaPor }) : null,
    items,
    // `cobrado` y no `vendido`, aunque den el mismo número en este renglón
    // único: es la plata que entró, convención de `lineasDeImporte`
    // (lib/ventas/cobrado.ts).
    totalFormateado: formatearTotales(cobradoDePagos(venta.pagos)),
    lineasDeTotal:
      lineasDeTotal?.map(({ rotulo, valor, destacada }) => ({
        rotulo, montoFormateado: valor, destacada,
      })) ?? null,
    pagos,
    detalle: venta.detalle,
    // Sólo id y nombre: el documento es para precargar la factura
    // (`receptorSugerido`), no para viajar a la fila "Cliente".
    cliente: venta.cliente ? { id: venta.cliente.id, nombre: venta.cliente.nombre } : null,
    comprobante,
    facturada: conFacturaViva(comprobante.principal),
    receptorSugerido: receptorDelCliente(venta.cliente),
    correccion: {
      // `toString()` del `Decimal`: lo que cruza a un componente cliente no
      // puede ser un `Decimal` (arrastraría el cliente de Prisma al bundle),
      // y un `number` no representa plata. Mismo criterio que `PlanVisible`.
      totalArs: venta.total.toString(),
      totalUsd: venta.totalUsd.toString(),
      pagos: venta.pagos.map((p) => ({
        medio: p.medio,
        moneda: p.moneda,
        cubre: p.cubre,
        base: baseDePagoGuardado(p).toString(),
        cotizacion: p.cotizacion.toString(),
        planId: p.planDePagoId,
      })),
      planes,
      hayPagoSinPorcentaje: hayPagoSinPorcentaje(venta.pagos),
    },
    // Tal cual la trae el `select` de arriba: coincide con `EdicionVisible`
    // campo a campo (id, nota, creadoEn, usuario.nombre, y cada pago con su
    // Decimal crudo), así que no hace falta remapearla.
    ediciones: venta.ediciones,
  }
}

export default async function DetalleDeVenta({ params }: { params: Promise<{ id: string }> }) {
  const sesion = await exigirSesion()
  const { id } = await params
  // Mismo guard que el detalle de artículo y por el mismo motivo: `/ventas/foo`
  // es algo que alguien escribe en la barra de direcciones, y sin esto Prisma
  // rechaza el valor con P2007 y la pantalla se cae con un 500.
  if (!esUuid(id)) notFound()

  const datos = await datosDelDetalle(sesion.tenant.id, id)
  // RLS ya filtró por tenant: "no existe" y "es de otro negocio" son el mismo
  // 404, y tienen que serlo — distinguirlos filtraría qué ids existen.
  if (!datos) notFound()

  const puedeAnularVenta = await puedeConSesion(sesion, 'VENTAS_ANULAR')
  const puedeEditarVenta = await puedeConSesion(sesion, 'VENTAS_EDITAR')
  // Las tres puertas de toda emisión, las mismas que pregunta el cobro: si
  // alguna está cerrada, la tarjeta no ofrece facturar (el motor lo vuelve a
  // preguntar igual). Por `facturacionEnPantalla` y nunca `puertoArca()`
  // directo: un entorno de ARCA mal armado no puede tirar abajo esta pantalla.
  const { lista } = await facturacionEnPantalla(sesion.tenant.id, await funcionesDelRequest(sesion.tenant))

  return (
    <>
      <Encabezado titulo={`Venta #${datos.numero}`} atras="/ventas" />
      <Detalle
        resumen={datos.resumen}
        anulada={datos.anulada}
        notaDeAnulacionTexto={datos.notaDeAnulacionTexto}
        items={datos.items}
        totalFormateado={datos.totalFormateado}
        lineasDeTotal={datos.lineasDeTotal}
        pagos={datos.pagos}
        ofreceAnular={seOfreceAnular(puedeAnularVenta, datos.anuladaEn, datos.facturada)}
        ofreceCorregir={seOfreceCorregir(puedeEditarVenta, datos.anuladaEn, datos.facturada)}
        facturada={datos.facturada}
        correccion={datos.correccion}
        ventaId={id}
        detalle={datos.detalle}
        ediciones={datos.ediciones}
        cliente={datos.cliente}
        comprobante={{
          ...datos.comprobante,
          ofreceFacturar: seOfreceFacturar({ lista, anulada: datos.anulada, principal: datos.comprobante.principal }),
          receptorSugerido: datos.receptorSugerido,
        }}
      />
    </>
  )
}
