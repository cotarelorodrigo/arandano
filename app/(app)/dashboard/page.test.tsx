import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import Dashboard, {
  Tile, ChipDeDelta, SegmentadoDeRango, monedaEfectiva, pieDelCostoDelStock, tileDelCostoDelStock,
} from './page'
import { Prisma } from '@/generated/prisma/client'
import { formatearPrecio, formatearDolares } from '@/lib/formato/mostrar'
import { SelectorDeMonedaElegida } from '@/components/selector-de-moneda-elegida'

// Sólo para el bloque de funciones por plan, al final: el resto del archivo
// prueba piezas puras de la página y no pasa por ninguno de estos tres.
const exigirDuenio = vi.fn()
vi.mock('@/lib/auth/sesion', () => ({ exigirDuenio: () => exigirDuenio() }))
const funcionesDelRequest = vi.fn()
vi.mock('@/lib/planes/del-request', () => ({
  funcionesDelRequest: (...a: unknown[]) => funcionesDelRequest(...a),
}))
const prismaParaTenant = vi.fn()
vi.mock('@/lib/tenant/prisma', async (original) => ({
  ...(await original<typeof import('@/lib/tenant/prisma')>()),
  prismaParaTenant: (...a: unknown[]) => prismaParaTenant(...a),
}))

// La decisión de invertir el tile —qué magnitud es "el número grande" cuando
// el período sólo cobró dólares— es la regla real, y vive en `soloEnDolares`
// (lib/dashboard/metricas.ts), con su propia cobertura en metricas.test.ts.
// Acá hubo un caso que decía protegerla pasándole `valor="US$ 4.120"` ya
// resuelto directo a `Tile` y afirmando que no aparecía '$ 0,00' —una cadena
// que esa fixture nunca podía producir—: ejercitaba la PRESENTACIÓN de un
// resultado ya decidido, nunca la decisión (octavo test hueco del ciclo,
// review final de rama). Se borra en vez de repetirse: `Tile` es un
// componente de presentación puro y `en pesos: el número grande y el dólar
// al pie` ya prueba que renderiza lo que se le pasa.
describe('el tile de marca', () => {
  it('en pesos: el número grande y el dólar al pie', () => {
    const html = renderToStaticMarkup(
      <Tile rotulo="TOTAL DEL PERÍODO" valor="$ 8.412.900"
        pie="US$ 4.120 aparte" delta={{ porcentaje: 18.4, sube: true }} marca />,
    )
    expect(html).toContain('$ 8.412.900')
    expect(html).toContain('US$ 4.120 aparte')
    expect(html).toContain('+18,4%')
  })
})

describe('el chip de delta', () => {
  it('el signo decide el ícono y el color', () => {
    expect(renderToStaticMarkup(<ChipDeDelta delta={{ porcentaje: 9.1, sube: true }} />))
      .toContain('+9,1%')
    expect(renderToStaticMarkup(<ChipDeDelta delta={{ porcentaje: -2.3, sube: false }} />))
      // Menos tipográfico (U+2212), no guion: es lo que dibuja la maqueta.
      .toContain('−2,3%')
  })

  it('sin delta no dibuja nada', () => {
    expect(renderToStaticMarkup(<ChipDeDelta delta={null} />)).toBe('')
  })
})

describe('el segmentado de rango', () => {
  // Antes, este caso sólo afirmaba que 'aria-current="page"' aparecía EN
  // ALGÚN LUGAR del HTML y que el href de "Hoy" existía — pasaría igual si
  // SegmentadoDeRango marcara TODOS los chips como activos, o marcara el
  // chip equivocado. Lo que hay que afirmar es que el ÚNICO chip con
  // aria-current es el que se pidió como activo, y que los otros tres son
  // links de verdad a su propio rango.
  it('marca el activo y linkea los otros tres', () => {
    const html = renderToStaticMarkup(
      <SegmentadoDeRango activo="estemes" href={(r) => `/dashboard?rango=${r}`} />,
    )

    const activo = html.match(/aria-current="page"[^>]*>([^<]*)</)
    expect(activo?.[1]).toBe('Este mes')
    expect(html.match(/aria-current="page"/g)).toHaveLength(1)

    expect(html).toContain('href="/dashboard?rango=hoy"')
    expect(html).toContain('href="/dashboard?rango=7dias"')
    expect(html).toContain('href="/dashboard?rango=esteanio"')
    // El activo no se linkea a sí mismo con el parámetro puesto de más.
    expect(html).not.toContain('href="/dashboard?rango=estemes"')
  })
})

// Critical de la review de Task 11: `hrefRango` arrastra `?moneda`, así que
// desde `/dashboard?moneda=usd` en un mes con dólares, un click en "Hoy" —un
// día sin ninguno— dejaba `hayDolares` en `false` para ese período: el
// selector no se dibujaba, y no quedaba en pantalla ningún control para
// volver a pesos mientras los tiles seguían mostrando pesos reales.
// `monedaEfectiva()` es el fallback: cae a la que sí tuvo actividad, sin
// tocar `?moneda` (la pedida, la que preserva el resto de la navegación).
describe('monedaEfectiva: los paneles nunca se quedan con la pila vacía', () => {
  it('?moneda=usd en un período sin dólares cae a "ars"', () => {
    expect(monedaEfectiva('usd', /* huboEnPesos */ true, /* huboEnDolares */ false)).toBe('ars')
  })

  it('un período que sólo tuvo dólares cae a "usd" aunque `?moneda` siga en su default', () => {
    expect(monedaEfectiva('ars', /* huboEnPesos */ false, /* huboEnDolares */ true)).toBe('usd')
  })

  it('si la moneda pedida ya tuvo actividad, no cambia nada', () => {
    expect(monedaEfectiva('usd', true, true)).toBe('usd')
    expect(monedaEfectiva('ars', true, true)).toBe('ars')
  })

  // Sin actividad en NINGUNA moneda —tenant nuevo, período sin ventas—, la
  // función igual cae a la otra: mismo comportamiento que ya tiene
  // `monedaEfectiva` en /ventas (nunca comparó contra la otra pila, sólo
  // preguntó si la pedida estaba vacía). Es inofensivo acá: con las dos
  // vacías, `hayDolares` también da `false`, el selector no se dibuja, y
  // cualquiera de las dos monedas que termine "mostrándose" pinta el mismo
  // "todavía no se vendió nada" en los tres paneles — no hay nada visible
  // que la elección pueda contradecir.
  it('sin actividad en ninguna moneda, cae igual —inofensivo: no hay selector ni datos que contradecir', () => {
    expect(monedaEfectiva('ars', false, false)).toBe('usd')
    expect(monedaEfectiva('usd', false, false)).toBe('ars')
  })

  // La prueba de que el Critical queda resuelto de verdad: sin el fallback,
  // este escenario deja a la persona sin selector Y sin datos. Con él, el
  // selector se dibuja (hayDolares del período sigue en `false`... pero acá
  // lo que importa es que `monedaMostrada` cae a 'ars', que es la moneda con
  // datos) y el panel de medios muestra la plata real en vez de "sin datos".
  it('con la moneda efectiva, el panel de medios resuelve a la pila que sí tiene barras', () => {
    const huboEnPesos = true
    const huboEnDolares = false
    const monedaMostrada = monedaEfectiva('usd', huboEnPesos, huboEnDolares)
    expect(monedaMostrada).toBe('ars')
    // Y el selector, si se dibujara, resaltaría la que está en pantalla —no
    // la pedida—: pasarle `moneda` en vez de `monedaMostrada` marcaría "US$"
    // como activo mientras el panel de al lado muestra pesos.
    const html = renderToStaticMarkup(
      <SelectorDeMonedaElegida hayDolares moneda={monedaMostrada} href={(m) => `/dashboard?moneda=${m}`} />,
    )
    const links = html.match(/<a [^>]*>[^<]*<\/a>/g) ?? []
    const linkArs = links.find((l) => l.endsWith('>$</a>'))
    const linkUsd = links.find((l) => l.endsWith('>US$</a>'))
    expect(linkArs, `no se encontró el link de $ en: ${html}`).toContain('aria-current="page"')
    expect(linkUsd, `no se encontró el link de US$ en: ${html}`).not.toContain('aria-current')
  })
})

// Task 12: "Exportar CSV" existe en DOS copias —el Topbar de escritorio
// (`acciones`) y la ranura de 38 px del teléfono (`controlMovil`)—, mismo
// patrón que ya documenta test/permisos-en-las-dos-copias.test.ts para otras
// pantallas. `Dashboard` (el default export) es un Server Component `async`
// que abre sesión y consulta Prisma, así que no se puede montar acá — el
// caso mira el FUENTE, como ya hacen los de /inventario y /formas-de-pago en
// ese archivo.
//
// Se cuenta en las DOS direcciones a propósito (Ruling de esta task): un
// `toContain` solo pasaría igual con una sola copia presente. Verificado a
// mano, borrando cada copia por separado, que los tres casos de abajo se
// ponen en rojo (ver task-12-report.md).
describe('/dashboard: "Exportar CSV" existe dos veces —Topbar y ranura del teléfono— con el mismo rango', () => {
  const FUENTE = readFileSync('app/(app)/dashboard/page.tsx', 'utf8')

  it('BotonDeExportar aparece exactamente dos veces', () => {
    expect([...FUENTE.matchAll(/<BotonDeExportar\b/g)]).toHaveLength(2)
  })

  it('una copia vive dentro de `acciones` (Topbar) y la otra dentro de `controlMovil` (teléfono)', () => {
    const accionesInicio = FUENTE.indexOf('acciones={')
    const controlMovilInicio = FUENTE.indexOf('controlMovil={')
    expect(accionesInicio, 'no se encontró el atributo acciones').toBeGreaterThan(-1)
    expect(controlMovilInicio, 'no se encontró el atributo controlMovil').toBeGreaterThan(-1)
    expect(FUENTE.slice(accionesInicio, controlMovilInicio)).toContain('<BotonDeExportar')
    expect(FUENTE.slice(controlMovilInicio)).toContain('<BotonDeExportar')
  })

  // Las dos copias tienen que exportar el MISMO período, no uno cada una: es
  // exactamente la clase de divergencia silenciosa que ya rompió "Anular
  // orden" en el merge del ciclo móvil (CLAUDE.md).
  it('las dos reciben rango={rango}', () => {
    // `\s+` y no un espacio literal: QA (2026-09-02) reformateó los
    // call sites a un atributo por línea al arreglar el bug de abajo, y un
    // espacio fijo hubiera dejado este caso en rojo por un cambio de
    // formato, no por una divergencia real.
    expect([...FUENTE.matchAll(/<BotonDeExportar\s+rango=\{rango\}/g)]).toHaveLength(2)
  })

  // QA (2026-09-02, Critical): `BotonDeExportar` pedía `children: (exportando)
  // => ReactNode` —un render prop—, y esta pantalla se lo pasaba en las DOS
  // copias: `page.tsx` es un Server Component `async`, y un Server
  // Component NO puede pasarle una función a un Client Component — sólo
  // elementos, que se serializan. React tira "Functions are not valid as a
  // child of Client Components" en TODO render, así que `/dashboard` daba
  // 500 siempre. Ninguno de los tres casos de arriba lo veía —miran
  // presencia y atributos, no la FORMA de `children`—, y tampoco `npm test`
  // en general, `tsc`, `lint` ni `npm run build`: recién lo vio abrir la
  // pantalla. La red general —que barre TODA `app/`, no sólo esta
  // pantalla— vive en test/servidor-llama-a-cliente.test.ts; este caso es
  // la instancia mínima atada a la fuente concreta que rompió.
  it('ninguna copia le pasa una función como children (el bug real: children era un render prop)', () => {
    // El componente pasó a ser autocerrado (`reposo`/`enCurso` como props),
    // así que ninguna apertura de <BotonDeExportar debería tener, como
    // primer hijo, una función de flecha — el patrón exacto que tiraba el
    // 500: `{(exportando) => ...}`. `[^>]*` (no `[^]*?`) a propósito: no
    // cruza un `>` literal, así que no se escapa de ESTA apertura hacia
    // contenido de otro componente más abajo en el archivo.
    expect(FUENTE).not.toMatch(/<BotonDeExportar\b[^>]*>\s*\{\s*\([^)]*\)\s*=>/)
  })
})

// `Dashboard` (el default export) es un Server Component `async` que abre
// sesión y consulta Prisma, así que no se puede montar acá — el caso mira el
// FUENTE, mismo patrón que el bloque de "Exportar CSV" de arriba y que
// app/(app)/usuarios/page.test.tsx.
//
// La pestaña escondida no es una defensa: `/dashboard` se alcanza tipeando la
// URL, y el layout del grupo sólo exige SESIÓN, no rol. Sin esta mitad, el
// cambio sería cosmético.
describe('el tile "Costo del stock" (ciclo del costo del stock)', () => {
  const FUENTE = readFileSync('app/(app)/dashboard/page.tsx', 'utf8')

  // Detrás de COSTOS, igual que "Margen": es el mismo permiso que ya tapa el
  // costo unitario del que sale este número.
  it('está detrás del permiso COSTOS', () => {
    expect(FUENTE).toMatch(/puedeCostos && \(\s*<Tile\s*\n\s*rotulo="Costo del stock"/)
  })

  // El número sale de la función compartida, no de una consulta escrita acá
  // adentro del Server Component —que ningún test podría llamar—.
  it('el número sale de valuacionDelTenant', () => {
    expect(FUENTE).toContain('valuacionDelTenant(prisma)')
  })

  // El pie sale de `pieDelCostoDelStock` y no de un literal escrito acá: lo que
  // dice, y que concuerde en número, lo afirma el describe de esa función más
  // abajo, llamándola. Un caso que buscara los literales en el FUENTE fallaría
  // siempre —la implementación los arma por interpolación— y diría menos.
  //
  // Desde el ciclo del costo en dólares (2026-10-18) el valor y el pie salen
  // juntos de `tileDelCostoDelStock`, que decide además qué moneda es el
  // número grande — por la misma razón: la decisión se prueba llamándola.
  it('el valor y el pie salen de tileDelCostoDelStock, no de literales en el JSX', () => {
    expect(FUENTE).toContain('const costoDelStock = tileDelCostoDelStock(valuacion)')
    expect(FUENTE).toContain('valor={costoDelStock.valor}')
    expect(FUENTE).toContain('pie={costoDelStock.pieBase}')
    expect(FUENTE).toContain('pieEnlace={costoDelStock.enlace}')
  })

  // Sin chip de variación: no hay período anterior contra el cual comparar una
  // foto de ahora. Ya hay precedente en esta misma fila (Ticket promedio y
  // Margen tampoco lo llevan).
  it('no lleva chip de variación', () => {
    const desde = FUENTE.indexOf('rotulo="Costo del stock"')
    expect(desde).toBeGreaterThan(-1)
    const bloque = FUENTE.slice(desde, desde + 400)
    expect(bloque).not.toContain('delta=')
  })

  it('renderiza el valor y el pie que se le pasan', () => {
    const html = renderToStaticMarkup(
      <Tile rotulo="Costo del stock" valor="$ 2.480.000" pie="al día de hoy · 12 artículos sin costo" />,
    )
    expect(html).toContain('$ 2.480.000')
    expect(html).toContain('al día de hoy · 12 artículos sin costo')
  })
})

describe('pieDelCostoDelStock', () => {
  it('sin faltantes, sólo dice de cuándo es el número', () => {
    expect(pieDelCostoDelStock(0)).toBe('al día de hoy')
  })

  it('con faltantes, concuerda en número', () => {
    expect(pieDelCostoDelStock(1)).toBe('al día de hoy · 1 artículo sin costo')
    expect(pieDelCostoDelStock(12)).toBe('al día de hoy · 12 artículos sin costo')
  })

  it('los dólares aparte van entre la fecha y los faltantes', () => {
    expect(pieDelCostoDelStock(2, 'US$ 1.350,00 aparte')).toBe(
      'al día de hoy · US$ 1.350,00 aparte · 2 artículos sin costo',
    )
  })
})

// Ciclo del costo en dólares (2026-10-18), decisión 6 del spec: las dos
// monedas nunca se suman —haría falta una cotización—, y el formato es el del
// tile de marca de esta misma fila: pesos de número grande, dólares "aparte"
// en el pie, e invertido cuando no hay ni un peso.
describe('tileDelCostoDelStock', () => {
  const d = (v: string) => new Prisma.Decimal(v)
  const CERO = d('0')

  it('sólo pesos: el número de siempre', () => {
    const t = tileDelCostoDelStock({ total: d('222000'), totalUsd: CERO, sinCosto: 0 })
    expect(t.valor).toBe(formatearPrecio('222000'))
    expect(t.pie).toBe('al día de hoy')
  })

  it('pesos y dólares: los dólares van aparte en el pie, sin sumarse', () => {
    const t = tileDelCostoDelStock({ total: d('222000'), totalUsd: d('1350'), sinCosto: 1 })
    expect(t.valor).toBe(formatearPrecio('222000'))
    expect(t.pie).toBe(`al día de hoy · ${formatearDolares('1350')} aparte · 1 artículo sin costo`)
  })

  // Un local que compra todo en dólares abriría el tile con "$ 0,00" de
  // titular y la plata real escondida en el pie: lo mismo que el tile de
  // marca ya rechazó (`soloEnDolares`).
  it('sólo dólares: invierte, y no queda nada aparte', () => {
    const t = tileDelCostoDelStock({ total: CERO, totalUsd: d('4500'), sinCosto: 0 })
    expect(t.valor).toBe(formatearDolares('4500'))
    expect(t.pie).toBe('al día de hoy')
  })

  it('sin nada: pesos en cero, como antes del ciclo', () => {
    const t = tileDelCostoDelStock({ total: CERO, totalUsd: CERO, sinCosto: 3 })
    expect(t.valor).toBe(formatearPrecio('0'))
    expect(t.pie).toBe('al día de hoy · 3 artículos sin costo')
  })
})

describe('el pie "N artículos sin costo" es un link al listado', () => {
  const d = (v: string) => new Prisma.Decimal(v)
  const html = (sinCosto: number) => {
    const t = tileDelCostoDelStock({ total: d('1000'), totalUsd: d('0'), sinCosto })
    return renderToStaticMarkup(
      <Tile rotulo="Costo del stock" valor={t.valor} pie={t.pieBase} pieEnlace={t.enlace} />,
    )
  }

  it('con faltantes, lleva a /inventario?costo=sin', () => {
    const h = html(12)
    expect(h).toMatch(/<a [^>]*href="\/inventario\?costo=sin"[^>]*>12 artículos sin costo<\/a>/)
    expect(h).toContain('al día de hoy · <a')
  })

  it('sin faltantes no hay link', () => {
    const h = html(0)
    expect(h).not.toContain('<a ')
    expect(h).toContain('al día de hoy')
  })

  it('el texto plano del pie no cambia', () => {
    const t = tileDelCostoDelStock({ total: d('1000'), totalUsd: d('0'), sinCosto: 2 })
    expect(t.pie).toBe('al día de hoy · 2 artículos sin costo')
  })
})

describe('/dashboard es sólo del dueño', () => {
  const FUENTE = readFileSync('app/(app)/dashboard/page.tsx', 'utf8')

  it('la página abre sesión con exigirDuenio', () => {
    expect(FUENTE).toContain('await exigirDuenio()')
  })

  // Las dos direcciones: sin esto, un `exigirSesion()` que quedara al lado del
  // `exigirDuenio()` —o en su lugar tras un refactor— pasaría el caso de
  // arriba en verde y dejaría entrar a cualquier sesión.
  it('y no queda ningún exigirSesion en la pantalla', () => {
    expect(FUENTE).not.toContain('exigirSesion')
  })
})

/**
 * Funciones por plan (Task 5): sin `reportes`, la pantalla dibuja el bloqueo
 * en lugar de los paneles, y no consulta nada de lo que los paneles muestran.
 * Las dos direcciones: sin la segunda, una página que se bloqueara siempre
 * pasaría la primera en verde.
 */
describe('/dashboard según el plan', () => {
  const SESION = { tenant: { id: 'tenant-1', nombre: 'Celulares Flor' }, usuario: { rol: 'DUENO' } }

  beforeEach(() => {
    vi.clearAllMocks()
    exigirDuenio.mockResolvedValue(SESION)
  })

  async function render() {
    const { SidebarProvider } = await import('@/components/ui/sidebar')
    const elemento = await Dashboard({ searchParams: Promise.resolve({}) })
    return renderToStaticMarkup(<SidebarProvider>{elemento}</SidebarProvider>)
  }

  it('sin reportes: el bloqueo con el plan que los tiene, y ninguna consulta de los paneles', async () => {
    funcionesDelRequest.mockResolvedValue({
      tiene: (f: string) => f !== 'reportes',
      disponibleEn: (f: string) => (f === 'reportes' ? 'Negocio' : null),
    })
    const html = await render()
    expect(html).toContain('data-bloqueo-de-plan')
    expect(html).toContain('El tablero de reportes está disponible en el plan Negocio.')
    // La pantalla es sólo del dueño, así que el link va siempre.
    expect(html).toContain('href="/suscripcion"')
    expect(html).not.toContain('Exportar')
    expect(prismaParaTenant, 'se consultaron los paneles sin reportes en el plan').not.toHaveBeenCalled()
    expect(funcionesDelRequest).toHaveBeenCalledWith(SESION.tenant)
  })

  it('con reportes: sigue a las consultas de los paneles', async () => {
    funcionesDelRequest.mockResolvedValue({ tiene: () => true, disponibleEn: () => null })
    prismaParaTenant.mockImplementation(() => {
      throw new Error('SIGUIO_A_LOS_PANELES')
    })
    await expect(render()).rejects.toThrow('SIGUIO_A_LOS_PANELES')
  })
})

// La composición de Juice (2026-12-14), fijada en el fuente porque el render
// de la página entera necesita sesión y base: dos filas cruzadas —ancho y
// angosto alternados— y la fila de tiles con anchos proporcionales.
describe('/dashboard: la composición de los paneles y los tiles', () => {
  const FUENTE = readFileSync('app/(app)/dashboard/page.tsx', 'utf8')

  it('arriba las barras (7) con cómo entró la plata (5); abajo categorías (5) con el ranking (7)', () => {
    const arriba = FUENTE.indexOf('lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]')
    const abajo = FUENTE.indexOf('lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]')
    expect(arriba, 'falta la fila de arriba').toBeGreaterThan(-1)
    expect(abajo, 'falta la fila de abajo').toBeGreaterThan(arriba)
    const enOrden = ['<VentasPorDia', '<AnilloDeMedios', '<VentasPorCategoria', '<TopDeArticulos']
      .map((p) => FUENTE.indexOf(p))
    expect(enOrden).toEqual([...enOrden].sort((a, b) => a - b))
    expect(enOrden[1]).toBeLessThan(abajo)
    expect(enOrden[2]).toBeGreaterThan(abajo)
  })

  it('los tiles no son iguales: el de marca es el más ancho y "Ticket promedio" el más angosto', () => {
    expect(FUENTE).toContain("'lg:grid-cols-[1.35fr_1fr_0.95fr_1fr_1.15fr]'")
    // Sin COSTOS quedan tres, con las proporciones de los tres primeros.
    expect(FUENTE).toContain("'lg:grid-cols-[1.35fr_1fr_0.95fr]'")
  })
})
