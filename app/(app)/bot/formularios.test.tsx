import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { CuerpoBot, clasesDePastilla, type VistaDelBot } from './formularios'

const clases = (...args: Parameters<typeof clasesDePastilla>) => clasesDePastilla(...args).split(' ')

/**
 * El segmentado del modo, en sus dos momentos: en reposo (`OiQLY`, nodo
 * `DE1zR`) y con la confirmación de «Todos» armada (variante `Gmg0q`, entradas
 * 26 y 38 de docs/correcciones-pendientes-del-pen.md).
 *
 * Se prueba la función de clases y no el componente: lo armado es estado de
 * cliente (`useState`), así que un render del servidor nunca lo vería.
 */
describe('las pastillas del modo del bot', () => {
  it('en reposo, la elegida va en card y semibold, y ninguna se pinta de ámbar', () => {
    for (const m of ['APAGADO', 'PRUEBA', 'TODOS'] as const) {
      const c = clases(m, false)
      expect(c).toContain('data-[state=on]:bg-card')
      expect(c).toContain('data-[state=on]:font-semibold')
      expect(c).toContain('data-[state=on]:text-foreground')
      expect(c).not.toContain('bg-warn-soft')
      expect(c).not.toContain('text-warn')
    }
  })

  it('con «Todos» armado, «Todos» se pinta con el par --warn/--warn-soft, en semibold', () => {
    const c = clases('TODOS', true)
    expect(c).toContain('bg-warn-soft')
    expect(c).toContain('text-warn')
    expect(c).toContain('font-semibold')
    expect(c).not.toContain('text-muted-foreground')
    // Sin esto el hover del Toggle (`hover:bg-muted hover:text-foreground`)
    // le saca el ámbar justo a la pastilla que se está por tocar.
    expect(c).toContain('hover:bg-warn-soft')
    expect(c).toContain('hover:text-warn')
  })

  it('con «Todos» armado, la del modo actual conserva el fondo pero apaga el texto', () => {
    const c = clases('PRUEBA', true)
    expect(c).toContain('data-[state=on]:bg-card')
    expect(c).not.toContain('data-[state=on]:font-semibold')
    expect(c).not.toContain('data-[state=on]:text-foreground')
    expect(c).toContain('text-muted-foreground')
    expect(c).toContain('font-medium')
    expect(c).not.toContain('bg-warn-soft')
  })
})

// La composición de Juice (2026-12-14, `gen_eIknMN8K6FuRcpQClnkN84WI`): lo que
// se tomó, sobre los tokens. Sólo presentación: ni el modo, ni las acciones, ni
// quién ve qué cambian.
describe('/bot: la composición de Juice', () => {
  const CONECTADO: VistaDelBot = {
    conectado: true,
    numeroVisible: '+54 9 11 2233-4455',
    conectadoEn: '12/11/2026',
    modo: 'PRUEBA',
    numerosDePrueba: [{ id: 'n1', digitos: '1122334455', ultimoMensajeEn: null }],
    aQueSeDedica: 'una waflería',
    instrucciones: '',
    respuestasDelMes: 184,
    sinRespuestaEnPrueba: 0,
    topeMensual: 1000,
    esDuenio: true,
    kapsoListo: true,
    modeloListo: true,
    numeros: [],
    enElPlan: true,
    planConBot: null,
  }
  const html = renderToStaticMarkup(<CuerpoBot vista={CONECTADO} />)

  it('"El número": número y Desconectar en una línea en escritorio; en el teléfono, el botón al final', () => {
    expect(html).toContain('contents lg:flex lg:items-start lg:justify-between lg:gap-4')
    expect(html).toMatch(/<button[^>]*class="[^"]*order-last self-start lg:order-none[^"]*"[^>]*>Desconectar<\/button>/)
    // La aclaración, en su paño tenue (sólo escritorio).
    expect(html).toMatch(/class="[^"]*lg:rounded-lg lg:bg-muted[^"]*">Seguís usando WhatsApp/)
  })

  it('la leyenda del modo va en el mismo paño tenue', () => {
    const leyendas = html.match(/<p class="[^"]*lg:bg-muted[^"]*" aria-live="polite">/g)
    expect(leyendas).toHaveLength(1)
  })

  it('los números de prueba, en una lista plana en escritorio', () => {
    expect(html).toContain('divide-y rounded-md border lg:rounded-none lg:border-x-0 lg:border-b-0')
  })

  it('"Qué contesta": lo que sí, en el color del texto; lo que no, aparte', () => {
    expect(html).toContain('lg:gap-[11px] lg:text-foreground')
    expect(html).toMatch(/class="[^"]*lg:border-t lg:pt-4">No toma pedidos/)
  })

  it('sin conectar, la invitación lleva el ícono en un cuadro de acento y NO un segundo botón de conexión', () => {
    const sin = renderToStaticMarkup(
      <CuerpoBot vista={{ ...CONECTADO, conectado: false, numeroVisible: null, conectadoEn: null, numerosDePrueba: [] }} />,
    )
    expect(sin).toMatch(/<div aria-hidden="true" class="[^"]*bg-accent text-primary[^"]*"><svg/)
    expect(sin).toContain('Conectá el WhatsApp del local')
    // El disparador sigue sólo en el encabezado, en sus dos copias.
    expect(sin).not.toContain('Conectar mi WhatsApp')
  })

  it('el número no cambia de tamaño ni de fuente, y "Desconectar" no va en rojo', () => {
    expect(html).toContain('<p class="text-base font-semibold text-foreground">+54 9 11 2233-4455</p>')
    const desconectar = html.match(/<button[^>]*>Desconectar<\/button>/)?.[0] ?? ''
    expect(desconectar).toContain('Desconectar')
    expect(desconectar).not.toMatch(/bg-destructive|text-destructive/)
  })
})
