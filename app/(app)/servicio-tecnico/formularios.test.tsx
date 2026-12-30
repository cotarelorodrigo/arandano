// Whitebox sobre el render estático de PanelEstado, FichaDeOrden y
// FormularioDiagnostico (Task 4 del rediseño): renderToStaticMarkup, mismo
// criterio que app/(app)/inventario/formularios.test.tsx. formularios.tsx
// sólo importa TIPOS de ./acciones (EstadoServicio), nunca las funciones en
// sí, así que no hace falta mockear nada — se pasa una acción falsa como prop,
// igual que nuevo/formularios.test.tsx.
import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { SidebarProvider } from '@/components/ui/sidebar'
import { Prisma } from '@/generated/prisma/client'
import {
  PanelEstado,
  PasoDeCobro,
  CardPlata,
  FichaDeOrden,
  FormularioDiagnostico,
  textoDeAntiguedad,
} from './formularios'
import { datosDeCardPlata } from './[id]/page'
import { NOMBRE_ESTADO } from '@/lib/ordenes-de-trabajo/estados'
import { formatearPrecio } from '@/lib/formato/mostrar'

const accionFalsa = async () => ({ error: null, aviso: null })

describe('textoDeAntiguedad', () => {
  it('0 días es "hoy", sin la palabra "hace" — eso ya lo dice el rótulo de arriba', () => {
    expect(textoDeAntiguedad(0)).toBe('hoy')
  })

  it('1 día es singular', () => {
    expect(textoDeAntiguedad(1)).toBe('1 día')
  })

  it('el ejemplo de la maqueta: "6 días", sin "hace" adelante', () => {
    expect(textoDeAntiguedad(6)).toBe('6 días')
    expect(textoDeAntiguedad(6)).not.toContain('hace')
  })
})

describe('PanelEstado (Task 4 del rediseño: el paño "ESTADO ACTUAL")', () => {
  function render(siguientes: ('LISTO' | 'PRESUPUESTADO' | 'SIN_REPARACION' | 'RECHAZADO' | 'APROBADO')[]) {
    return renderToStaticMarkup(
      <PanelEstado
        accion={accionFalsa}
        ordenId="o-1"
        estado="EN_REPARACION"
        siguientes={siguientes}
        nombres={NOMBRE_ESTADO}
        diasEnEstado={6}
        cobro={null}
      />,
    )
  }

  it('muestra el estado actual y su tiempo transcurrido', () => {
    const html = render(['LISTO', 'PRESUPUESTADO', 'SIN_REPARACION'])
    expect(html).toContain('En reparación')
    expect(html).toContain('6 días')
    expect(html).toContain('ESTADO ACTUAL')
    expect(html).toContain('HACE')
  })

  // El requisito explícito del brief: los botones son EXACTAMENTE las
  // transiciones que se le pasan (que en la pantalla real vienen de
  // transicionesDisponibles/TRANSICIONES) — ni de más ni de menos. La
  // maqueta muestra "Rechazado" para EN_REPARACION; el grafo real no lo
  // incluye ahí, y este test verifica que el componente no lo inventa por su
  // cuenta si no viene en `siguientes`.
  it('los botones son exactamente las transiciones que se le pasan, ni una de más', () => {
    const siguientes = ['LISTO', 'PRESUPUESTADO', 'SIN_REPARACION'] as const
    const html = render([...siguientes])
    for (const s of siguientes) {
      expect(html, `falta el botón ${s}`).toContain(NOMBRE_ESTADO[s])
    }
    // "Rechazado" es justamente lo que la maqueta dibuja para EN_REPARACION y
    // el grafo real NO ofrece ahí (decisión 2 del ciclo): no puede aparecer
    // como botón si no vino en `siguientes`.
    expect(html).not.toContain('Rechazado')
  })

  it('recorre distintos conjuntos de transiciones, no uno solo', () => {
    const soloUno = render(['APROBADO'])
    expect(soloUno).toContain('Aprobado')
    expect(soloUno).not.toContain('Listo')
    expect(soloUno).not.toContain('Presupuestado')

    const dos = render(['RECHAZADO', 'SIN_REPARACION'])
    expect(dos).toContain('Rechazado')
    expect(dos).toContain('Sin reparación')
    expect(dos).not.toContain('Aprobado')
  })

  // El caso central de la Task 4: una orden anulada no ofrece NINGUNA
  // transición — ni "MOVER A", ni un solo botón.
  it('sin transiciones (orden anulada), no hay "MOVER A" ni ningún botón, sólo el aviso', () => {
    const html = render([])
    expect(html).not.toContain('MOVER A')
    expect(html).not.toContain('name="hasta"')
    expect(html).toContain('Esta orden no se puede mover más.')
  })

  it('el primer botón es el camino PRINCIPAL (sólido); el resto es fantasma (translúcido)', () => {
    const html = render(['LISTO', 'PRESUPUESTADO', 'SIN_REPARACION'])
    const posListo = html.indexOf('>Listo<')
    const desdeListo = html.lastIndexOf('<button', posListo)
    const botonListo = html.slice(desdeListo, html.indexOf('</button>', posListo))
    expect(botonListo).toContain('var(--marca-foreground)')
    expect(botonListo).not.toContain('color-mix')

    const posPresupuestado = html.indexOf('>Presupuestado<')
    const desdePresupuestado = html.lastIndexOf('<button', posPresupuestado)
    const botonPresupuestado = html.slice(desdePresupuestado, html.indexOf('</button>', posPresupuestado))
    expect(botonPresupuestado).toContain('color-mix')
  })

  it('el nota de validación del servidor está siempre presente cuando hay transiciones', () => {
    const html = render(['LISTO'])
    expect(html).toContain('esconder un botón no es una validación')
  })

  // Hallazgo C1 de la review final: el campo de nota había desaparecido y con
  // él el único escritor de EventoOrden.nota. Sin este caso, el defecto no
  // ponía nada en rojo (grep confirmó que ningún test cubría `name="nota"`).
  it('trae el campo de nota, único escritor de EventoOrden.nota', () => {
    const html = render(['LISTO'])
    expect(html).toContain('name="nota"')
    expect(html).toContain('Nota (opcional)')
  })

  it('sin transiciones (orden anulada), tampoco hay campo de nota: no hay a qué evento atarla', () => {
    const html = render([])
    expect(html).not.toContain('name="nota"')
  })

  // Task 9 del ciclo móvil (design/arandano.pen, frame `B3noN`, nodo
  // `W8tnTz` "Transiciones"): los botones se apilan uno debajo del otro en
  // el teléfono, a 44px de alto (h-11) — y quedan como hoy en escritorio
  // (lado a lado si entran, 40px de alto).
  it('los botones de transición se apilan en el teléfono a 44px, y quedan lado a lado a 40px en escritorio', () => {
    const html = render(['LISTO', 'PRESUPUESTADO', 'SIN_REPARACION'])
    expect(html).toMatch(/class="flex flex-col gap-2 lg:flex-row lg:flex-wrap"/)

    const posListo = html.indexOf('>Listo<')
    const desdeListo = html.lastIndexOf('<button', posListo)
    const botonListo = html.slice(desdeListo, html.indexOf('</button>', posListo))
    expect(botonListo).toContain('h-11')
    expect(botonListo).toContain('lg:h-10')
    expect(botonListo).toContain('w-full')
    expect(botonListo).toContain('lg:w-auto')
  })
})

describe('FichaDeOrden (Task 4 del rediseño: Topbar de la ficha)', () => {
  // FichaDeOrden renderiza <Encabezado> (Task 1 del ciclo del shell móvil),
  // que sin `atras` renderiza el SidebarTrigger de shadcn — y ése llama a
  // useSidebar(), que tira si no hay un SidebarProvider como ancestro. Mismo
  // motivo que ya documentó components/shell/encabezado.test.tsx.
  function render(opts: { anulada?: boolean; puedeAnular?: boolean } = {}) {
    return renderToStaticMarkup(
      <SidebarProvider>
        <FichaDeOrden
          titulo="Orden #221 · Samsung A54"
          subtitulo="Ingresó el 29/07/2026 · hace 23 días en el local"
          ordenId="o-1"
          anulada={opts.anulada ?? false}
          puedeAnular={opts.puedeAnular ?? true}
          accionAnular={accionFalsa}
          columnaIzquierda={<div>cuerpo izquierdo</div>}
          columnaDerecha={<div>bitácora</div>}
        />
      </SidebarProvider>,
    )
  }

  it('"Reimprimir ticket" siempre está y apunta al ticket de ESTA orden', () => {
    const html = render()
    expect(html).toMatch(/href="\/servicio-tecnico\/o-1\/ticket"[^>]*>[\s\S]*?Reimprimir ticket/)
  })

  it('con el permiso y la orden viva, ve "Anular orden"', () => {
    const html = render({ puedeAnular: true, anulada: false })
    expect(html).toContain('Anular orden')
  })

  it('sin el permiso NO ve "Anular orden", aunque la orden esté viva', () => {
    const html = render({ puedeAnular: false, anulada: false })
    expect(html).not.toContain('Anular orden')
  })

  it('una orden YA anulada no ofrece anularla de nuevo, ni con el permiso', () => {
    const html = render({ puedeAnular: true, anulada: true })
    expect(html).not.toContain('Anular orden')
  })

  it('el <form> invisible de anular sólo existe cuando el botón puede aparecer', () => {
    expect(render({ puedeAnular: true, anulada: false })).toContain('id="form-anular-orden"')
    expect(render({ puedeAnular: false, anulada: false })).not.toContain('id="form-anular-orden"')
    expect(render({ puedeAnular: true, anulada: true })).not.toContain('id="form-anular-orden"')
  })

  it('las dos columnas del cuerpo se renderizan', () => {
    const html = render()
    expect(html).toContain('cuerpo izquierdo')
    expect(html).toContain('bitácora')
  })

  // Hallazgo M5 de la review final: "Anular orden" quedaba pegado a
  // "Reimprimir ticket" —el botón que más se aprieta acá— y disparaba la
  // acción irreversible con un solo click. El primer render tiene que ser un
  // botón que ARMA la confirmación, no uno que ya está atado al <form> de
  // anular: si alguien revirtiera el mecanismo a un submit directo, este caso
  // tiene que quedar en rojo.
  it('"Anular orden" arma la confirmación en vez de anular con un solo click', () => {
    const html = render({ puedeAnular: true, anulada: false })
    const inicio = html.indexOf('Anular orden')
    expect(inicio).toBeGreaterThan(-1)
    const desde = html.lastIndexOf('<button', inicio)
    const cierre = html.indexOf('>', desde)
    const etiqueta = html.slice(desde, cierre)
    expect(etiqueta).toContain('type="button"')
    expect(etiqueta).not.toContain(`form="${'form-anular-orden'}"`)
    // Sin confirmar todavía: ni "Sí, anular" ni "Cancelar" aparecen.
    expect(html).not.toContain('Sí, anular')
    expect(html).not.toContain('>Cancelar<')
  })

  // Task 9 del ciclo móvil (design/arandano.pen, frame `B3noN`).
  it('vuelve a /servicio-tecnico desde la ranura izquierda del teléfono', () => {
    const html = render()
    // La etiqueta se extrae y DESPUÉS se afirma el href, en vez de un
    // regex que fije el orden de los atributos: desde que <Encabezado>
    // navega con `Link` de Next (hallazgo I3 de la review final), el href
    // sale último y no primero. Mismo mecanismo que ya usaba
    // components/shell/encabezado.test.tsx para la variante <button>.
    const volver = html.match(/<a[^>]*aria-label="Volver"[^>]*>/)?.[0]
    expect(volver, `no se encontró la flecha de volver en: ${html}`).toBeTruthy()
    expect(volver).toContain('href="/servicio-tecnico"')
  })

  it('las dos columnas del cuerpo pasan a flex-col lg:flex-row en el teléfono', () => {
    const html = render()
    expect(html).toMatch(/class="flex flex-col gap-3 lg:flex-row lg:items-start lg:gap-4"/)
  })

  /**
   * Corrección del coordinador tras el reporte de la Task 9: el frame
   * `B3noN` (Orden ficha) dibuja el ícono `printer` como `accionMovil` con
   * tono `suave` en el Topbar del teléfono — no una ranura vacía. Sin esto,
   * "Reimprimir ticket" desaparecía bajo 1024px sin reaparecer en ningún
   * otro lado: una capacidad perdida, no una simplificación.
   */
  it('la ranura derecha del teléfono es "Reimprimir ticket" (printer, tono suave)', () => {
    const html = render()
    // Sin fijar el orden de los atributos, por lo mismo que la flecha de
    // volver de acá arriba: `Link` de Next emite el href al final.
    const ranura = html.match(/<a[^>]*aria-label="Reimprimir ticket"[^>]*>/)?.[0]
    expect(ranura, `no se encontró la ranura de reimprimir en: ${html}`).toBeTruthy()
    expect(ranura).toContain('href="/servicio-tecnico/o-1/ticket"')
    expect(ranura, 'tono "suave": la maqueta la pinta con --muted').toMatch(
      /class="[^"]*bg-muted text-foreground[^"]*"/,
    )
  })

  /**
   * Corrección del coordinador: `B3noN` también baja "Anular orden" al
   * cuerpo (nodo `Jq2Rf`, 46px de alto, ancho completo) — el Topbar lo sigue
   * mostrando en escritorio (`hidden lg:flex`, sin cambios), pero bajo
   * 1024px esa acción no reaparecía en ningún lado. Mismo componente
   * `BotonAnular`, mismo mecanismo de confirmación en dos pasos: sólo se le
   * suma una className de tamaño para esta segunda instancia.
   */
  it('"Anular orden" se duplica al final del cuerpo en el teléfono, a 46px de alto', () => {
    const html = render({ puedeAnular: true, anulada: false })
    const apariciones = [...html.matchAll(/Anular orden/g)]
    expect(apariciones).toHaveLength(2)

    const ultima = html.lastIndexOf('Anular orden')
    const desde = html.lastIndexOf('<button', ultima)
    const boton = html.slice(desde, html.indexOf('</button>', ultima))
    expect(boton).toContain('h-[46px]')
    // Conserva el lenguaje visual destructivo: no es un botón nuevo desde
    // cero, es la MISMA instancia de BotonAnular con otro tamaño.
    expect(boton).toContain('border-destructive')
    expect(boton).toContain('text-destructive')
  })

  it('el bloque del cuerpo es lg:hidden: en escritorio sigue viviendo sólo en el Topbar', () => {
    const html = render({ puedeAnular: true, anulada: false })
    expect(html).toMatch(/class="flex gap-\[10px\] lg:hidden"/)
  })

  /**
   * El riesgo propio del merge con el ciclo de permisos (2026-08-26): las DOS
   * copias del botón —Topbar (`hidden lg:flex`) y cuerpo del teléfono
   * (`lg:hidden`)— tienen que estar gobernadas por la MISMA expresión,
   * `seOfreceAnular` (el permiso `ORDENES_ANULAR` Y que la orden no esté ya
   * anulada). El ciclo de permisos convirtió la guarda cuando existía una
   * sola copia; el ciclo móvil agregó la segunda.
   *
   * Los conteos, y no un `not.toContain`, son lo que hace que este caso
   * detecte gatear UNA sola: con la guarda mal puesta en el cuerpo daría 1 en
   * vez de 0 (y 1 en vez de 2 si estuviera mal la del Topbar).
   */
  it('las DOS copias de "Anular orden" las gobierna la misma expresión', () => {
    const cuenta = (opts: { anulada: boolean; puedeAnular: boolean }) =>
      [...render(opts).matchAll(/Anular orden/g)].length

    expect(cuenta({ puedeAnular: true, anulada: false }), 'con permiso y orden viva: las dos').toBe(2)
    expect(cuenta({ puedeAnular: false, anulada: false }), 'sin permiso: ninguna').toBe(0)
    expect(cuenta({ puedeAnular: true, anulada: true }), 'orden ya anulada: ninguna').toBe(0)
  })
})

describe('FormularioDiagnostico (Task 4 del rediseño: fila diagnóstico + presupuesto)', () => {
  // Hallazgo I2 de la review final: `montoEstimado` viaja YA FORMATEADO desde
  // el llamador ([id]/page.tsx, CardFallaYDiagnostico) — el texto exacto de la
  // maqueta ("145.000,00", nodo `XuSfC`), no el `String(Decimal)` crudo que
  // decimal.js poda a "145000". Antes este caso pasaba "145000" como prop y
  // comprobaba que "145000" apareciera: una aserción que bendecía el formato
  // crudo en vez de probar el formato de verdad. Este componente no formatea
  // nada por su cuenta —eso lo prueba `[id]/page.test.tsx` sobre
  // `CardFallaYDiagnostico`, que es donde vive `montoSinSigno(formatearPrecio(
  // ...))`—; lo único que le toca a éste es no arruinar lo que ya le llega
  // formateado.
  it('trae los valores ya cargados, con el presupuesto en el formato que le pasa el llamador', () => {
    const html = renderToStaticMarkup(
      <FormularioDiagnostico
        accion={accionFalsa}
        ordenId="o-1"
        diagnostico="Módulo roto"
        montoEstimado="145.000,00"
      />,
    )
    expect(html).toContain('Módulo roto')
    expect(html).toContain('value="145.000,00"')
    expect(html).not.toContain('value="145000"')
    expect(html).toContain('Guardar diagnóstico')
  })

  // Barrido final del cierre del rediseño (hallazgo M1): estos dos rótulos
  // usaban el <Label> pelado de shadcn mientras el resto de la pantalla
  // (Nombre, Teléfono en FormularioRecepcion) ya pagaba la maqueta —
  // 11px/600/--foreground-soft. Ver nuevo/formularios.test.tsx para el
  // mismo caso sobre los otros siete rótulos de esta pantalla.
  it('"Diagnóstico del técnico" y "Presupuesto" pagan el mismo tratamiento que el resto de la pantalla', () => {
    const html = renderToStaticMarkup(
      <FormularioDiagnostico accion={accionFalsa} ordenId="o-1" diagnostico="" montoEstimado="" />,
    )
    for (const rotulo of ['Diagnóstico del técnico', 'Presupuesto']) {
      const inicio = html.lastIndexOf('<label', html.indexOf(`>${rotulo}<`))
      const cierre = html.indexOf('>', inicio)
      expect(inicio, `no se encontró el <label> de "${rotulo}"`).toBeGreaterThan(-1)
      expect(
        html.slice(inicio, cierre),
        `el rótulo "${rotulo}" no paga text-[11px] font-semibold text-foreground-soft`,
      ).toContain('text-[11px] font-semibold text-foreground-soft')
    }
  })

  // Hallazgo M2: el campo "Presupuesto" heredaba el h-8 (32px) por default de
  // shadcn Input; design/arandano.pen (frame `App / Orden ficha`, nodo
  // `XVOe5`) lo mide a 40px, verificado en vivo con el MCP de Pencil.
  it('"Presupuesto" mide 40px (h-10), no el h-8 por default de shadcn', () => {
    const html = renderToStaticMarkup(
      <FormularioDiagnostico accion={accionFalsa} ordenId="o-1" diagnostico="" montoEstimado="" />,
    )
    const inicio = html.lastIndexOf('<input', html.indexOf('name="montoEstimado"'))
    const cierre = html.indexOf('/>', inicio)
    expect(inicio).toBeGreaterThan(-1)
    expect(html.slice(inicio, cierre)).toContain('h-10')
  })
})

/** El botón (`<button …>…</button>`) cuyo texto visible es `texto`. */
function boton(html: string, texto: string): string {
  const pos = html.indexOf(`${texto}</button>`)
  expect(pos, `no se encontró el botón "${texto}"`).toBeGreaterThan(-1)
  return html.slice(html.lastIndexOf('<button', pos), pos)
}

describe('PanelEstado: el paso de cobro al entregar (ganancia por orden)', () => {
  function render(siguientes: ('ENTREGADO' | 'LISTO' | 'EN_REPARACION')[], cobro: { precarga: string } | null) {
    return renderToStaticMarkup(
      <PanelEstado
        accion={accionFalsa}
        ordenId="o-1"
        estado="LISTO"
        siguientes={siguientes}
        nombres={NOMBRE_ESTADO}
        diasEnEstado={2}
        cobro={cobro}
      />,
    )
  }

  // Con COSTOS, "Entregado" no entrega: abre el paso (en el cliente). Si el
  // botón siguiera siendo el submit, un click entregaría sin preguntar.
  it('con cobro, "Entregado" es un botón que abre el paso, no el submit que entrega', () => {
    const html = render(['ENTREGADO'], { precarga: '40.000,00' })
    expect(html).not.toMatch(/<button[^>]*type="submit"[^>]*name="hasta"[^>]*value="ENTREGADO"/)
    expect(boton(html, 'Entregado')).toContain('type="button"')
    expect(html).not.toContain('name="montoCobrado"')
  })

  it('sin cobro (sin COSTOS), "Entregado" es el submit de siempre y no hay campo de cobro', () => {
    const html = render(['ENTREGADO'], null)
    const b = boton(html, 'Entregado')
    expect(b).toContain('type="submit"')
    expect(b).toContain('name="hasta"')
    expect(b).toContain('value="ENTREGADO"')
    expect(html).not.toContain('montoCobrado')
  })

  // Enter en la nota dispara el PRIMER submit del <form>. Con Entregado
  // convertido en type="button", desde LISTO (['ENTREGADO', 'EN_REPARACION'])
  // ese primer submit pasaba a ser "En reparación": Enter devolvía la orden
  // al taller. Desde SIN_REPARACION (['ENTREGADO'] solo) no quedaba ningún
  // submit y Enter mandaba el form sin `hasta`.
  it('con cobro, el primer submit del form es uno deshabilitado sin transición: Enter no mueve la orden', () => {
    for (const siguientes of [['ENTREGADO', 'EN_REPARACION'], ['ENTREGADO']] as const) {
      const html = render([...siguientes], { precarga: '40.000,00' })
      const form = html.slice(html.indexOf('<form'))
      const primero = form.match(/<button[^>]*type="submit"[^>]*>/)?.[0]
      expect(primero, `sin submit con ${siguientes}`).toBeDefined()
      // ` disabled=""` el atributo, no la clase `disabled:opacity-50`.
      expect(primero).toContain(' disabled=""')
      expect(primero).not.toContain('name="hasta"')
    }
  })

  it('sin cobro, el primer submit sigue siendo la primera transición (Enter entrega, como antes)', () => {
    const html = render(['ENTREGADO', 'EN_REPARACION'], null)
    const form = html.slice(html.indexOf('<form'))
    const primero = form.match(/<button[^>]*type="submit"[^>]*>/)?.[0]
    expect(primero).toContain('value="ENTREGADO"')
    expect(primero).not.toContain(' disabled=""')
  })

  it('con cobro pero sin Entregado entre las transiciones, no aparece el campo de cobro', () => {
    const html = render(['LISTO'], { precarga: '40.000,00' })
    expect(html).not.toContain('montoCobrado')
    expect(boton(html, 'Listo')).toContain('type="submit"')
  })
})

describe('PasoDeCobro (el paso abierto)', () => {
  it('pregunta cuánto se cobró, con el monto precargado, y confirma la entrega', () => {
    const html = renderToStaticMarkup(<PasoDeCobro precarga="40.000,00" pendiente={false} />)
    expect(html).toContain('¿Cuánto cobraste?')
    const inicio = html.lastIndexOf('<input', html.indexOf('name="montoCobrado"'))
    expect(inicio).toBeGreaterThan(-1)
    expect(html.slice(inicio, html.indexOf('/>', inicio))).toContain('value="40.000,00"')
    const b = boton(html, 'Confirmar entrega')
    expect(b).toContain('type="submit"')
    expect(b).toContain('name="hasta"')
    expect(b).toContain('value="ENTREGADO"')
  })

  it('sin precarga, el campo nace vacío (entregar sin cobrar es válido)', () => {
    const html = renderToStaticMarkup(<PasoDeCobro precarga="" pendiente={false} />)
    const inicio = html.lastIndexOf('<input', html.indexOf('name="montoCobrado"'))
    expect(html.slice(inicio, html.indexOf('/>', inicio))).toContain('value=""')
  })
})

describe('CardPlata (ganancia por orden)', () => {
  const D = (v: string) => new Prisma.Decimal(v)

  function render(opts: {
    costo: string | null
    montoCobrado: string | null
    montoEstimado?: string | null
    entregada: boolean
    anulada?: boolean
  }) {
    const datos = datosDeCardPlata({
      costo: opts.costo === null ? null : D(opts.costo),
      montoCobrado: opts.montoCobrado === null ? null : D(opts.montoCobrado),
      montoEstimado: opts.montoEstimado ? D(opts.montoEstimado) : null,
    })
    return renderToStaticMarkup(
      <CardPlata
        accion={accionFalsa}
        ordenId="o-1"
        {...datos}
        entregada={opts.entregada}
        anulada={opts.anulada ?? false}
      />,
    )
  }

  it('entregada con los dos montos: muestra la ganancia y ninguna frase de "Falta"', () => {
    const html = render({ costo: '28000', montoCobrado: '40000', entregada: true })
    expect(html).toContain('>Plata<')
    expect(html).toContain(formatearPrecio('12000'))
    expect(html).not.toContain('Falta')
    // Los campos nacen con lo cargado, en el formato del resto de la pantalla.
    expect(html).toContain('value="28.000,00"')
    expect(html).toContain('value="40.000,00"')
    expect(html).toContain('name="costo"')
    expect(html).toContain('name="montoCobrado"')
    expect(boton(html, 'Guardar')).toContain('type="submit"')
  })

  it('sin entregar: no hay campo de cobrado, se muestra el presupuesto como referencia', () => {
    const html = render({ costo: '28000', montoCobrado: null, montoEstimado: '145000', entregada: false })
    expect(html).not.toContain('montoCobrado')
    expect(html).toContain(`Presupuesto: ${formatearPrecio('145000')}`)
    // El costo sí se carga en cualquier estado.
    expect(html).toContain('name="costo"')
  })

  // Antes de entregar no existe el campo de cobrado: pedirlo en la fila de la
  // ganancia mandaba a buscar algo que la card no ofrece.
  it('sin entregar y sin costo: pide el costo, no lo cobrado', () => {
    const html = render({ costo: null, montoCobrado: null, entregada: false })
    expect(html).toContain('Falta cargar el costo')
    expect(html).not.toContain('cobrado')
  })

  it('sin entregar con costo: la ganancia se calcula al entregar', () => {
    const html = render({ costo: '28000', montoCobrado: null, entregada: false })
    expect(html).toContain('Se calcula al entregar')
    expect(html).not.toContain('Falta')
  })

  it('entregada sin costo: dice qué falta y no inventa una ganancia', () => {
    const html = render({ costo: null, montoCobrado: '40000', entregada: true })
    expect(html).toContain('Falta cargar el costo')
    expect(html).not.toContain(formatearPrecio('40000'))
  })

  it('la ganancia negativa se muestra negativa', () => {
    const html = render({ costo: '15000', montoCobrado: '10000', entregada: true })
    expect(html).toContain(formatearPrecio('-5000'))
  })

  it('anulada: sólo lectura, sin ningún campo ni botón de guardar', () => {
    const html = render({ costo: '28000', montoCobrado: '40000', entregada: true, anulada: true })
    expect(html).not.toContain('<input')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('Guardar')
    // Pero los montos se siguen viendo.
    expect(html).toContain(formatearPrecio('28000'))
    expect(html).toContain(formatearPrecio('12000'))
  })
})

// La composición de Juice (2026-12-14, `gen_UND0o3Uj338qE3chI7Pampni`): el
// paño a todo el ancho arriba, columnas proporcionales, y adentro del paño la
// nota en la misma fila que los botones. Sólo escritorio.
describe('/servicio-tecnico/[id]: la composición de Juice', () => {
  function ficha() {
    return renderToStaticMarkup(
      <SidebarProvider>
        <FichaDeOrden
          titulo="Orden #221 · Samsung A54"
          subtitulo="Ingresó el 29/07/2026"
          ordenId="o-1"
          anulada={false}
          puedeAnular
          accionAnular={accionFalsa}
          cabecera={<div>paño</div>}
          columnaIzquierda={<div>cuerpo izquierdo</div>}
          columnaDerecha={<div>bitácora</div>}
        />
      </SidebarProvider>,
    )
  }

  it('la cabecera va antes y fuera de las dos columnas: el teléfono la sigue leyendo primero', () => {
    const html = ficha()
    const pano = html.indexOf('paño')
    const columnas = html.indexOf('class="flex flex-col gap-3 lg:flex-row lg:items-start lg:gap-4"')
    expect(pano).toBeGreaterThan(-1)
    expect(columnas).toBeGreaterThan(pano)
  })

  it('las columnas son proporcionales (1.45 / 1), no la bitácora fija en 380 px', () => {
    const html = ficha()
    expect(html).toContain('lg:min-w-0 lg:flex-[1.45] lg:gap-4"><div>cuerpo izquierdo')
    expect(html).toContain('lg:min-w-0 lg:flex-1 lg:gap-4"><div>bitácora')
    expect(html).not.toContain('lg:w-[380px]')
  })

  it('en el paño, una línea separa el estado de "MOVER A" y la nota comparte fila con los botones', () => {
    const html = renderToStaticMarkup(
      <PanelEstado
        accion={accionFalsa}
        ordenId="o-1"
        estado="EN_REPARACION"
        siguientes={['LISTO', 'PRESUPUESTADO', 'SIN_REPARACION']}
        nombres={NOMBRE_ESTADO}
        diasEnEstado={3}
        cobro={null}
      />,
    )
    expect(html).toContain('lg:border-b lg:border-[color-mix(in_srgb,var(--marca-foreground)_20%,transparent)] lg:pb-4')
    const fila = html.indexOf('class="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-end"')
    const nota = html.indexOf('name="nota"')
    const botones = html.indexOf('class="flex flex-col gap-2 lg:flex-row lg:flex-wrap"')
    expect(fila).toBeGreaterThan(-1)
    expect(nota).toBeGreaterThan(fila)
    expect(botones).toBeGreaterThan(nota)
    // Lo que no se tomó: el paño sigue en --marca y el principal sigue siendo el primero.
    expect(html).toContain('background-color:var(--marca)')
  })
})
