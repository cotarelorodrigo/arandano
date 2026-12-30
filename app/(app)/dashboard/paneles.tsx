/**
 * Los cuatro paneles de datos del dashboard —"Ventas por día", "Cómo entró
 * la plata", "Ventas por categoría" y "Lo que más se vendió"— más el
 * selector `$ / US$` que los gobierna a los cuatro.
 *
 * Todos reciben la magnitud YA REDUCIDA a la moneda elegida: nada acá suma
 * pesos con dólares, ni convierte una moneda a la otra — es la misma regla
 * que ya rige "Cómo entró la plata" en /ventas (lib/ventas/composicion.ts).
 * `page.tsx` hace las consultas y arma los números; estos componentes sólo
 * formatean y dibujan.
 */
import Link from 'next/link'
import { Anillo, COLORES_DEL_ANILLO, type Gajo } from '@/components/anillo'
import { porcentajesQueSuman100 } from '@/lib/ventas/porcentajes'
import { abreviarImporte } from '@/lib/formato/mostrar'
import { ROTULO_MEDIO, formateadorDe, type Composicion, type MonedaElegida } from '@/lib/ventas/medios'
import type { BarraDeDia } from '@/lib/dashboard/tendencia'
import type { FilaDeTop } from '@/lib/dashboard/composicion'
import estilos from './tipografia.module.css'

// El selector `$ / US$` que gobierna los cuatro paneles vive en
// components/selector-de-moneda-elegida.tsx —compartido con "Cómo entró la
// plata" de /ventas—, y page.tsx lo importa de ahí directo. No se reexporta
// desde acá: este archivo dejó de tener una versión propia (review final de
// rama — el marcado y las clases eran idénticos a los de /ventas, y ya habían
// divergido en el tipo de link).

/**
 * El encabezado de card que comparten los cuatro paneles (design/arandano.pen,
 * nodos `Y1sSh`/`Db1MT`): título en `.tituloDeCard`, opcionalmente una
 * `bajada` debajo —qué recorte del dato muestra el panel, como "últimos 14
 * días"—, y opcionalmente algo a la derecha: una acción ("Lo que más se
 * vendió", el link "Ver inventario →"), por eso `nota` acepta cualquier nodo.
 *
 * La bajada bajo el título, y no a la derecha, sale de Juice (2026-12-14):
 * el recorte se lee junto con el nombre del panel, como una sola frase, en
 * vez de competir con la acción del otro lado.
 */
function EncabezadoDePanel({
  titulo, bajada, nota,
}: { titulo: string; bajada?: string; nota?: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-2 border-b px-[14px] py-[12px] lg:px-[18px] lg:py-[13px]">
      <div className="flex min-w-0 flex-col gap-[2px]">
        <h2 className={`${estilos.tituloDeCard} text-foreground`}>{titulo}</h2>
        {bajada && <p className="text-[11px] text-muted-foreground">{bajada}</p>}
      </div>
      {nota}
    </div>
  )
}

/**
 * Ventas por día (design/arandano.pen): catorce barras, ventana FIJA —no seg
 * el chip de rango de arriba, ver lib/dashboard/tendencia.ts—. Por eso el
 * encabezado dice "últimos 14 días" SIEMPRE, tenga o no pie: es lo único
 * que evita que alguien lo lea como el período elegido.
 */
export function VentasPorDia({
  barras, pie, moneda,
}: { barras: BarraDeDia[]; pie: string | null; moneda: MonedaElegida }) {
  const formatear = formateadorDe(moneda)
  // El máximo de la ventana, para escalar cada barra a un porcentaje de
  // ALTURA. Con todo en cero (sin ventas en los catorce días) dividir por el
  // máximo sería dividir por cero: la guarda deja las catorce barras en 0%,
  // nunca en NaN.
  const maximo = Math.max(0, ...barras.map((b) => Number(b.monto)))

  return (
    <section className="flex flex-col overflow-hidden rounded-2xl border bg-card">
      <EncabezadoDePanel titulo="Ventas por día" bajada="últimos 14 días" />
      <div className="flex flex-1 flex-col justify-end gap-3 p-[14px] lg:p-[18px]">
        <div className="flex h-[165px] items-end gap-1 lg:h-[210px] lg:gap-2">
          {barras.map((b) => {
            const alto = maximo > 0 ? (Number(b.monto) / maximo) * 100 : 0
            return (
              <div key={b.dia} className="flex h-full flex-1 flex-col items-center gap-[7px] lg:gap-2">
                {/* Un track flex-1 y no un alto fijo en la columna: es lo que
                    le da a la barra una base real contra la que
                    `height: N%` sea un porcentaje de verdad, dejándole a la
                    etiqueta su alto propio debajo — sin este track, un
                    `height` en porcentaje no tendría contra qué resolverse. */}
                <div className="flex w-full flex-1 items-end justify-center">
                  <div
                    className={
                      b.esMejor
                        ? 'w-full max-w-[28px] rounded-t-[5px] bg-primary lg:rounded-t-md'
                        : 'w-full max-w-[28px] rounded-t-[5px] bg-accent lg:rounded-t-md'
                    }
                    style={{ height: `${alto}%` }}
                  />
                </div>
                <span
                  className={
                    b.esMejor
                      ? 'text-[10px] font-semibold text-foreground-soft'
                      : 'text-[10px] text-muted-foreground'
                  }
                >
                  {b.etiqueta}
                </span>
              </div>
            )
          })}
        </div>
        {pie && <p className="text-[11px] text-muted-foreground">{pie}</p>}
        {/* Las barras son puro color y alto relativo: sin esto, quien no ve
            el gráfico se queda sin el monto de cada día — mismo principio
            que la lista sr-only de Anillo (components/anillo.tsx). */}
        <ul className="sr-only">
          {barras.map((b) => (
            <li key={b.dia}>{`${b.etiqueta}: ${formatear(b.monto)}, ${b.ventas} ventas`}</li>
          ))}
        </ul>
      </div>
    </section>
  )
}

/** Un `Anillo` que cambia de diámetro por breakpoint sin tocar el componente
 *  congelado de Task 6 —que sólo acepta un número fijo—: se monta dos veces,
 *  una por tamaño, y CSS decide cuál se ve. `display:none` saca del árbol de
 *  accesibilidad al que no corresponde, así que la lista sr-only de Anillo no
 *  se anuncia dos veces. */
function AnilloResponsivo({
  gajos, centro, movil, escritorio,
}: { gajos: Gajo[]; centro: { valor: string; rotulo: string }; movil: number; escritorio: number }) {
  return (
    <>
      <div className="lg:hidden">
        <Anillo gajos={gajos} centro={centro} diametro={movil} />
      </div>
      <div className="hidden shrink-0 lg:block">
        <Anillo gajos={gajos} centro={centro} diametro={escritorio} />
      </div>
    </>
  )
}

/** La leyenda vertical de gajos del anillo de medios —era compartida con
 *  "Ventas por categoría" hasta que ese panel pasó a lista de barras
 *  (2026-12-14)—. A la derecha del anillo en escritorio, por eso ocupa el
 *  ancho que sobra (`lg:flex-1`) y no todo. El punto de color repite `COLORES_DEL_ANILLO` en el mismo
 *  orden que `arcosDe` —el gajo `i` del anillo y la fila `i` de la leyenda
 *  son el mismo color. */
function Leyenda({ gajos }: { gajos: Gajo[] }) {
  return (
    <ul className="flex w-full min-w-0 flex-col gap-[10px] lg:w-auto lg:flex-1">
      {gajos.map((g, i) => (
        <li key={g.rotulo} className="flex items-center justify-between gap-3 text-[12px]">
          <span className="flex min-w-0 items-center gap-[7px] text-foreground">
            <span
              aria-hidden="true"
              className="size-[8px] shrink-0 rounded-full"
              style={{ backgroundColor: COLORES_DEL_ANILLO[i % COLORES_DEL_ANILLO.length] }}
            />
            <span className="truncate">{g.rotulo}</span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            <span className="text-muted-foreground">{g.porcentaje}%</span>
            <span className={`${estilos.archivo} font-semibold text-foreground`}>{g.monto}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}

/**
 * Cómo entró la plata (design/arandano.pen): un anillo por medio de pago, ya
 * en la moneda elegida —`composicion` es UNA pila (`ComposicionPorMoneda.ars`
 * o `.usd`), no las dos—. Los medios de pago son a lo sumo cuatro
 * (`lib/ventas/medios.ts`), así que nunca hace falta `repartirEnGajos`: caben
 * los cuatro sin agrupar cola.
 */
export function AnilloDeMedios({
  composicion, moneda,
}: { composicion: Composicion; moneda: MonedaElegida }) {
  const formatear = formateadorDe(moneda)
  const { barras, total } = composicion
  const porcentajes = porcentajesQueSuman100(barras.map((b) => Number(b.monto)), Number(total))
  const gajos: Gajo[] = barras.map((b, i) => ({
    rotulo: ROTULO_MEDIO[b.medio],
    monto: formatear(b.monto),
    porcentaje: porcentajes[i],
  }))

  return (
    <section className="flex flex-col overflow-hidden rounded-2xl border bg-card">
      <EncabezadoDePanel titulo="Cómo entró la plata" />
      {/* Anillo y leyenda lado a lado en escritorio (Juice, 2026-12-14): el
          panel ya no es una columna angosta de ancho fijo sino 5/12 de la
          fila, y apilados dejaban la mitad del ancho vacía. */}
      <div className="flex flex-1 flex-col items-center gap-[18px] p-[14px] lg:flex-row lg:gap-6 lg:p-[18px]">
        {gajos.length > 0 ? (
          <>
            <AnilloResponsivo
              gajos={gajos}
              // Abreviado, como la maqueta (nodo `UeW8u`: "$ 8,41 M"): el
              // número completo no entra en el hueco del anillo y se desborda
              // sobre los gajos.
              centro={{ valor: abreviarImporte(total, moneda === 'usd' ? 'USD' : 'ARS'), rotulo: 'cobrado' }}
              movil={148}
              escritorio={168}
            />
            <Leyenda gajos={gajos} />
          </>
        ) : (
          <p className="py-4 text-center text-[12px] text-muted-foreground">
            Sin cobros en el período.
          </p>
        )}
      </div>
    </section>
  )
}

/**
 * Ventas por categoría: una fila por rama del árbol —ya recortada a cinco por
 * `repartirEnGajos`, que corre en `page.tsx` porque necesita sumar `Decimal`
 * para agregar la cola "Otros"—, cada una con su importe, su porcentaje y una
 * barra de ese porcentaje. `porCategoria` llega ya en la moneda elegida y con
 * los importes como `string` (la misma convención que `FilaDeTop.importe`):
 * este componente sólo formatea.
 *
 * Era un anillo hasta el rediseño con Juice (2026-12-14). Lo reemplazó una
 * lista de barras porque al lado de "Cómo entró la plata" había dos anillos
 * en la misma pantalla, y porque los nombres de rama son largos ("Fundas y
 * protectores") y en la leyenda de un anillo se truncaban. La barra mide el
 * porcentaje sobre el total —es una composición, suma 100—, a diferencia de
 * la de "Lo que más se vendió", que mide contra el primero.
 */
export function VentasPorCategoria({
  porCategoria, total, mayor, moneda,
}: {
  porCategoria: { rotulo: string; importe: string }[]
  /** La suma EXACTA de `porCategoria` (`Decimal`, ya en `string`) — se recibe
   *  hecha en vez de re-sumarse acá en float. `page.tsx` ya la tiene: es la
   *  misma suma que arma `sumaPorRama` antes de convertir a `string`, y
   *  volver a sumarla acá con `Number()` es exactamente lo que el docblock de
   *  `porcentajesQueSuman100` pide no hacer (Minor 1 de la review de esta
   *  task). `AnilloDeMedios`, al lado, ya seguía esta regla con
   *  `composicion.total`. */
  total: string
  /** El gajo más grande, resuelto en `page.tsx` con `gajoMasGrande` sobre los
   *  `Decimal` originales. Desde que el panel es una lista ya no se dibuja en
   *  ningún centro: decide sólo si hubo ventas (`null` sin ventas). */
  mayor: { rotulo: string; importe: string } | null
  moneda: MonedaElegida
}) {
  const formatear = formateadorDe(moneda)
  const porcentajes = porcentajesQueSuman100(porCategoria.map((c) => Number(c.importe)), Number(total))

  return (
    <section className="flex flex-col overflow-hidden rounded-2xl border bg-card">
      <EncabezadoDePanel titulo="Ventas por categoría" />
      {mayor ? (
        <ul className="flex flex-col gap-[15px] p-[14px] lg:p-[18px]">
          {porCategoria.map((c, i) => (
            <li key={c.rotulo} className="flex flex-col gap-[6px]">
              <div className="flex items-baseline justify-between gap-3 text-[13px]">
                <span className="truncate font-medium text-foreground">{c.rotulo}</span>
                <span className="flex shrink-0 items-baseline gap-2">
                  <span className={`${estilos.archivo} font-semibold text-foreground`}>
                    {formatear(c.importe)}
                  </span>
                  <span className="w-[34px] text-right text-[12px] text-muted-foreground">
                    {porcentajes[i]}%
                  </span>
                </span>
              </div>
              <div aria-hidden="true" className="h-[7px] rounded-full bg-accent">
                <div className="h-full rounded-full bg-primary" style={{ width: `${porcentajes[i]}%` }} />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="p-[14px] text-center text-[12px] text-muted-foreground lg:p-[18px]">
          Todavía no se vendió nada.
        </p>
      )}
    </section>
  )
}

/**
 * "Lo que más se vendió" como tabla —Artículo, Cant., Total—, la composición
 * de Juice (2026-12-14): las tres magnitudes quedan alineadas en columnas y
 * se comparan de un vistazo hacia abajo, cosa que la fila suelta de antes no
 * permitía.
 *
 * La barra proporcional al PRIMERO (no al total — `topDeArticulos` ya lo
 * documenta: es un ranking, no una composición) se queda, debajo del nombre:
 * Juice no la dibujaba, y es lo único que deja ver de un golpe cuánto le saca
 * el primero al resto.
 */
export function TopDeArticulos({
  filas, moneda,
}: { filas: FilaDeTop[]; moneda: MonedaElegida }) {
  const formatear = formateadorDe(moneda)
  return (
    <section className="flex flex-col overflow-hidden rounded-2xl border bg-card">
      <EncabezadoDePanel
        titulo="Lo que más se vendió"
        // "Ver inventario →" (Pieza 4 del spec, design/arandano.pen): faltaba
        // en código, en el plan y en docs/correcciones-pendientes-del-pen.md
        // por igual (review final de rama). Mismas clases que ya usa
        // "Exportar CSV →" en app/(app)/inventario/formularios.tsx —el único
        // precedente de un link de acción con flecha en el repo—, no una
        // decisión nueva de estilo.
        nota={
          <Link href="/inventario" className="shrink-0 text-[12px] font-semibold text-primary hover:underline">
            Ver inventario →
          </Link>
        }
      />
      {filas.length > 0 ? (
        <div className="p-[14px] lg:p-[18px]">
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-[10px] font-bold tracking-[0.8px] text-muted-foreground uppercase">
                <th className="border-b pb-[10px] text-left font-bold">Artículo</th>
                <th className="w-[64px] border-b pb-[10px] text-right font-bold">Cant.</th>
                <th className="w-[112px] border-b pb-[10px] text-right font-bold">Total</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((f, i) => {
                const esPrimero = i === 0
                return (
                  <tr key={i} className="border-b last:border-b-0">
                    <td className="py-[11px] pr-3">
                      <div className="flex items-center gap-[10px]">
                        <span
                          className={
                            'flex size-[22px] shrink-0 items-center justify-center rounded-md text-[11px] font-semibold ' +
                            (esPrimero ? 'bg-accent text-primary' : 'bg-muted text-muted-foreground')
                          }
                        >
                          {i + 1}
                        </span>
                        <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
                          <span className="truncate text-[13px] font-medium text-foreground">{f.nombre}</span>
                          <div aria-hidden="true" className="h-[5px] rounded-full bg-muted">
                            <div
                              className={esPrimero ? 'h-full rounded-full bg-primary' : 'h-full rounded-full'}
                              style={
                                esPrimero
                                  ? { width: `${f.ancho}%` }
                                  : { width: `${f.ancho}%`, backgroundColor: 'var(--marca-soft)' }
                              }
                            />
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-[11px] text-right text-[12px] text-muted-foreground tabular-nums">
                      {f.unidades} u.
                    </td>
                    <td className={`${estilos.archivo} py-[11px] text-right text-[13px] font-semibold text-foreground tabular-nums`}>
                      {formatear(f.importe)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="p-[14px] text-center text-[12px] text-muted-foreground lg:p-[18px]">
          Todavía no se vendió nada.
        </p>
      )}
    </section>
  )
}
