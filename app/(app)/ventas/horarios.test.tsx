import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { GraficoDeHorarios } from './horarios'
import { agregarPorTiempo } from '@/lib/ventas/horarios'

const href = (v: string) => `/ventas?desde=2026-08-21&hasta=2026-08-21&vista=${v}`

/**
 * Extrae, en orden (de la primera hora a la última), la clase de color y el
 * alto en px de cada barra — para poder asertar CUÁL barra pinta con qué color
 * y CUÁNTO mide, en vez de sólo "el string bg-primary aparece en algún lado del
 * html". Si una mutación pintara siempre la última barra, o fijara una altura
 * equivocada, los números no coincidirían.
 */
function barrasDe(html: string): { clase: string; alto: number }[] {
  const re = /<div class="w-full rounded-t-\[6px\] (bg-primary|bg-accent)" style="height:(\d+)(?:px)?"><\/div>/g
  return [...html.matchAll(re)].map((m) => ({ clase: m[1], alto: Number(m[2]) }))
}

// Distribución no uniforme con el pico NO al final: hora 15 (1 venta), hora 18
// (2 ventas, el pico), hora 19 (1 venta). Máximo = 2. Si una mutación pintara
// siempre la última barra (19) en lugar de mirar b.pico (18), fallaría.
const CON_PICO = agregarPorTiempo(
  [
    new Date('2026-08-21T18:00:00Z'), // 15 en zona Argentina
    new Date('2026-08-21T21:00:00Z'), // 18 en zona Argentina
    new Date('2026-08-21T21:30:00Z'), // 18 en zona Argentina (es el pico, 2 ventas)
    new Date('2026-08-21T22:00:00Z'), // 19 en zona Argentina
  ],
  'hora',
)

describe('GraficoDeHorarios', () => {
  it('dibuja el título, rótulos reales y el pie', () => {
    const html = renderToStaticMarkup(
      <GraficoDeHorarios horarios={CON_PICO} vista="hora" href={href} />,
    )
    expect(html).toContain('Cuándo vende el local')
    // Afirmar rótulos reales: 15, 18, 19 deben estar en el HTML
    expect(html).toContain('>15<')
    expect(html).toContain('>18<')
    expect(html).toContain('>19<')
    expect(html).toContain('El pico es a las 18 h, con 2 ventas.')
  })

  it('cada barra mide proporcional a sus ventas, con el pico en --primary', () => {
    const html = renderToStaticMarkup(
      <GraficoDeHorarios horarios={CON_PICO} vista="hora" href={href} />,
    )
    const barras = barrasDe(html)
    // Máximo = 2 ventas (hora 18), así que (barra más alta de 150 px desde
    // la composición de Juice, 2026-12-14; antes 70):
    // Hora 15 (1 venta) = round(1/2*150) = 75
    // Hora 18 (2 ventas, pico) = round(2/2*150) = 150
    // Hora 19 (1 venta) = round(1/2*150) = 75
    expect(barras).toHaveLength(5) // 15, 16, 17, 18, 19
    expect(barras.map((b) => b.alto)).toEqual([75, 0, 0, 150, 75])
    expect(barras.map((b) => b.clase)).toEqual([
      'bg-accent', 'bg-accent', 'bg-accent', 'bg-primary', 'bg-accent',
    ])
  })

  it('el segmentado marca el link de la vista activa (hora) con aria-current', () => {
    const html = renderToStaticMarkup(
      <GraficoDeHorarios horarios={CON_PICO} vista="hora" href={href} />,
    )
    // El link de "Hora" debe tener aria-current="page"; el de "Día" no.
    // Buscar que ambos links existen con sus vistas respectivas:
    expect(html).toContain('vista=hora')
    expect(html).toContain('vista=dia')
    // Extractar los dos links y verificar cuál tiene aria-current:
    const linkHora = html.match(/<a[^>]*href="[^"]*vista=hora[^"]*"[^>]*>/)
    const linkDia = html.match(/<a[^>]*href="[^"]*vista=dia[^"]*"[^>]*>/)
    expect(linkHora).toBeTruthy()
    expect(linkDia).toBeTruthy()
    // El link activo (hora) debe tener aria-current="page"
    expect(linkHora![0]).toContain('aria-current="page"')
    // El link inactivo (día) NO debe tener aria-current
    expect(linkDia![0]).not.toContain('aria-current')
  })

  it('una hora sin ventas renderiza barra de altura cero, no la omite', () => {
    // El fixture tiene horas 15, 18, 19 con ventas; 16 y 17 sin ventas.
    // Cada una debe renderizar con height:0.
    const html = renderToStaticMarkup(
      <GraficoDeHorarios horarios={CON_PICO} vista="hora" href={href} />,
    )
    const coincidencias = (html.match(/height:0/g) ?? []).length
    // Horas 16 y 17 tienen altura cero, así que debe haber al menos 2
    expect(coincidencias).toBeGreaterThanOrEqual(2)
  })

  // Hallazgo 10 de la review final: `maximo > 0 ? … : 0` (la guarda contra
  // dividir por cero cuando NINGUNA barra tuvo ventas) no la ejercitaba
  // ningún test a nivel de COMPONENTE — sólo el caso vacío de
  // `lib/ventas/horarios.test.ts`, que prueba `agregarPorTiempo` sola y
  // nunca llega a renderizar `GraficoDeHorarios` con ese resultado.
  it('un período sin ventas no divide por cero: 12 barras en cero, sin pico', () => {
    const vacio = agregarPorTiempo([], 'hora')
    const html = renderToStaticMarkup(
      <GraficoDeHorarios horarios={vacio} vista="hora" href={href} />,
    )
    expect(html).toContain('Todavía no hubo ventas en este período.')
    const barras = barrasDe(html)
    // 9 a 20: la franja que dibuja la maqueta cuando el período no tuvo una
    // sola venta (agregarPorTiempo, HORA_DESDE_VACIO/HORA_HASTA_VACIO).
    expect(barras).toHaveLength(12)
    expect(barras.every((b) => b.alto === 0 && b.clase === 'bg-accent')).toBe(true)
  })
})

// La composición de Juice (2026-12-14): bajada bajo el título que dice qué
// cuenta cada barra según la vista, y el gráfico apoyado en el piso de la
// card, que ahora comparte fila con "Cómo entró la plata".
describe('GraficoDeHorarios: la composición de Juice', () => {
  it('la bajada sigue a la vista: por hora del día o por día de la semana', () => {
    const porHora = renderToStaticMarkup(<GraficoDeHorarios horarios={CON_PICO} vista="hora" href={href} />)
    expect(porHora).toContain('ventas por hora del día')
    const porDia = renderToStaticMarkup(
      <GraficoDeHorarios horarios={agregarPorTiempo([], 'dia')} vista="dia" href={href} />,
    )
    expect(porDia).toContain('ventas por día de la semana')
  })

  it('el cuerpo se apoya en el piso de la card (flex-1 justify-end) y la fila mide 180 px', () => {
    const html = renderToStaticMarkup(<GraficoDeHorarios horarios={CON_PICO} vista="hora" href={href} />)
    expect(html).toContain('flex flex-1 flex-col justify-end')
    expect(html).toContain('height:180px')
  })
})
