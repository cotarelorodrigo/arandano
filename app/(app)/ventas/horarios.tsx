import Link from 'next/link'
import { ROTULO_VISTA, VISTAS, type Horarios, type Vista } from '@/lib/ventas/horarios'
import estilos from './tipografia.module.css'

// La fila mide 180 px y la barra más alta llega a 150: el resto es el aire que
// necesitan el rótulo de 10 px y su gap de 8 para no empujarse fuera de la
// card, que tiene `overflow-hidden` — el mismo reparto que GraficoDeRotacion
// en /inventario. Hasta la composición de Juice (2026-12-14) eran 90 y 70
// (design/arandano.pen, nodo `EkGAz`), con el panel a todo el ancho; ahora
// comparte fila con "Cómo entró la plata" y el gráfico crece para ocupar el
// alto de esa card en vez de dejar un hueco arriba.
const ALTURA_FILA = 180
const ALTURA_MAXIMA_BARRA = 150

/** La bajada bajo el título: qué cuenta cada barra, según la vista. */
const BAJADA: Record<Vista, string> = {
  hora: 'ventas por hora del día',
  dia: 'ventas por día de la semana',
}

/**
 * Cuándo vende el local (design/arandano.pen, nodo `t93if9`): una barra por
 * hora del día o por día de la semana, sobre el mismo período que filtra el
 * resto de la pantalla.
 *
 * **El componente no calcula nada**: las barras, el pico y el pie vienen ya
 * resueltos por `agregarPorTiempo` (lib/ventas/horarios.ts). Es lo que impide
 * que el color de la barra más alta y el texto del pie discrepen entre sí.
 *
 * El segmentado son dos LINKS y no un control de cliente: el estado vive en
 * `?vista`, como los chips Hoy / 7 días / Este mes de esta misma pantalla y
 * como el `?tipo` de /inventario, así que el panel entero funciona sin
 * JavaScript y la vista elegida se puede compartir en una URL. El costo
 * aceptado es que cambiar de vista recarga la página.
 *
 * **La maqueta no lo dibuja en el teléfono** (`nwW2V` no tiene este panel).
 * Va igual, con el mismo tratamiento que "Cómo se movió" de `Móvil / Artículo
 * ficha`: es información, no un control cuyo destino haya que inventar —la
 * distinción que dejó escrita el ciclo móvil—. Anotado en
 * docs/correcciones-pendientes-del-pen.md.
 */
export function GraficoDeHorarios({
  horarios, vista, href,
}: { horarios: Horarios; vista: Vista; href: (v: Vista) => string }) {
  const maximo = Math.max(0, ...horarios.barras.map((b) => b.ventas))

  return (
    <section className="flex w-full flex-col overflow-hidden rounded-2xl border bg-card">
      <div className="flex items-center justify-between gap-3 border-b px-[14px] py-3 lg:px-[18px] lg:py-[13px]">
        <div className="flex min-w-0 flex-col gap-[2px]">
          <h2 className={`${estilos.tituloDeCard} text-foreground`}>Cuándo vende el local</h2>
          <p className="text-[11px] text-muted-foreground">{BAJADA[vista]}</p>
        </div>
        {/* El segmentado (nodo `YVCzu`): el activo se despega con fondo de
            card y sombra, el inactivo es transparente. `shadow-sm` de
            Tailwind en vez del `0 1 2 #17122114` literal de la maqueta, que
            sería un hex crudo fuera de components/ui. */}
        <div className="flex gap-[2px] rounded-[10px] bg-muted p-[3px]">
          {VISTAS.map((v) => (
            <Link
              key={v}
              href={href(v)}
              aria-current={v === vista ? 'page' : undefined}
              className={
                v === vista
                  ? 'rounded-lg bg-card px-[13px] py-[7px] text-[12px] font-semibold text-foreground shadow-sm'
                  : 'rounded-lg px-[13px] py-[7px] text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground'
              }
            >
              {ROTULO_VISTA[v]}
            </Link>
          ))}
        </div>
      </div>
      {/* `flex-1 justify-end`: al lado de "Cómo entró la plata" las dos
          cards miden lo mismo (la grilla las estira), y el gráfico se apoya
          sobre el piso de la suya en vez de colgar del título. */}
      <div className="flex flex-1 flex-col justify-end gap-3 p-[14px] lg:gap-[14px] lg:p-[18px]">
        {/* items-end y no h-full en cada columna: la fila mide alto fijo y
            cada columna ocupa el alto natural de su barra más su rótulo,
            alineada al piso, así todas comparten la misma línea de base.
            `overflow-x-auto` (Hallazgo 5 de la review final): un ítem
            `flex-1` no baja de su `min-width: auto`, o sea el ancho de su
            rótulo (~11 px para "23"), así que el ancho que N columnas
            necesitan de verdad es `17N − 6` (11 px de rótulo por columna más
            6 px de gap entre cada par, N−1 veces). A 390 px de viewport
            quedan ~334 px útiles adentro de esta card, así que entran hasta
            ~20 barras sin problema; con 21 o más —un local nocturno que
            vende a las 23 y a la 1 produce 23 barras (ver
            lib/ventas/horarios.test.ts)— la fila excedía el ancho de la card
            y el `overflow-hidden` del `<section>` recortaba las últimas
            horas SIN scroll y SIN aviso. Puesto acá, en la fila, y no en la
            card entera, deja que el teléfono la scrollee en vez de perder
            datos. En escritorio la card ocupa media fila desde la
            composición de Juice: a 1024 px de viewport puede quedar por
            debajo de esos ~385 px con 23 barras, y ahí la misma regla la
            deja scrollear en vez de recortar. */}
        <div className="flex items-end gap-[6px] overflow-x-auto" style={{ height: ALTURA_FILA }}>
          {horarios.barras.map((b) => (
            <div key={b.clave} className="flex flex-1 flex-col items-center gap-2">
              <div
                className={`w-full rounded-t-[6px] ${b.pico ? 'bg-primary' : 'bg-accent'}`}
                style={{
                  height: maximo > 0 ? Math.round((b.ventas / maximo) * ALTURA_MAXIMA_BARRA) : 0,
                }}
              />
              <span className="text-[10px] text-muted-foreground">{b.rotulo}</span>
            </div>
          ))}
        </div>
        <p className="text-[11px] leading-[1.4] text-muted-foreground">{horarios.pie}</p>
      </div>
    </section>
  )
}
