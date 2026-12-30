import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { Landing } from './landing'
import { MODULOS, RUBROS, type PreciosDeLista } from './datos'
import type { LineaDePlan } from '@/lib/planes/proximamente'
import { DIAS_DE_TRIAL } from '@/lib/suscripcion/acceso'

vi.mock('./acciones', () => ({ enviarLead: vi.fn() }))

const BASE = { protocolo: 'https', dominio: 'arandano.app', puerto: '' } as const
const PRECIOS: PreciosDeLista = {
  BASICO: { monto: 24900, planId: 'id-basico' },
  NEGOCIO: { monto: 44900, planId: 'id-negocio' },
  PROFESIONAL: { monto: 79900, planId: 'id-profesional' },
}
/** Los montos con un id inventado: los casos de precio sólo miran el número. */
const montos = (m: Record<string, number>): PreciosDeLista =>
  Object.fromEntries(Object.entries(m).map(([clave, monto]) => [clave, { monto, planId: `id-${clave}` }]))
const lineas = (...textos: string[]): LineaDePlan[] => textos.map((texto) => ({ texto, proximamente: false }))
const ARCA: LineaDePlan = { texto: 'Facturación ARCA', proximamente: true }
const INCLUYE = {
  BASICO: lineas('3 usuarios', 'Ventas, stock y caja', 'Catálogo público'),
  NEGOCIO: [...lineas('5 usuarios', 'Todo lo del Básico', 'Bot de WhatsApp', 'Reportes'), ARCA],
  PROFESIONAL: [...lineas('15 usuarios', 'Todo lo del Negocio'), ARCA],
}

function html({
  whatsapp = '5491155555555',
  precios = PRECIOS,
  incluye = INCLUYE as Partial<typeof INCLUYE>,
} = {}) {
  return renderToStaticMarkup(<Landing base={BASE} whatsapp={whatsapp} precios={precios} incluye={incluye} />)
}

/** El texto visible, sin etiquetas: el titular viaja partido en tres líneas. */
const texto = (markup: string) => markup.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ')

describe('la landing', () => {
  it('abre con el titular, entero para quien lo lee de corrido', () => {
    const h1 = html().match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? ''
    expect(texto(h1).trim()).toBe('Todo el local en un solo lugar')
  })

  it('las secciones van en el orden de Juice', () => {
    const salida = texto(html())
    const orden = [
      'Todo el local en un solo lugar',
      'Gestioná tu negocio',
      'Antes dependías de la memoria',
      'Cobrá y vendé',
      'Zapatillas',
      'Y si tu negocio',
      'Arándano se adapta a tu negocio',
      'Todo lo que tu negocio',
      '¿Cuánto cuesta?',
      'Probalo con tu',
      'Arándano, Buenos Aires',
    ]
    const posiciones = orden.map((fragmento) => salida.indexOf(fragmento))
    for (const [i, posicion] of posiciones.entries()) expect(posicion, orden[i]).toBeGreaterThan(-1)
    expect(posiciones).toEqual([...posiciones].sort((a, b) => a - b))
  })

  // Desde el repintado con la paleta de la app (2026-12-14) la landing usa
  // Archivo, la cara de la aplicación, que app/layout.tsx ya carga para todas
  // las rutas: DM Sans se fue, con su archivo y su preload.
  it('usa la tipografía de la aplicación, no DM Sans', () => {
    const css = readFileSync('app/sitio/landing.module.css', 'utf8')
    expect(css).toContain('--font-display: var(--font-archivo)')
    expect(css).not.toMatch(/dm.?sans/i)
    expect(existsSync('app/fuentes/dm-sans-latin-var.woff2')).toBe(false)
  })

  // La misma razón: el sitio y la app son una sola marca. Sin el coral ni el
  // crema de la primera versión de Juice; el acento es el violeta primario.
  it('pinta con la paleta de la aplicación, no con el coral y el crema', () => {
    const css = readFileSync('app/sitio/landing.module.css', 'utf8')
    for (const viejo of ['#e45d4a', '#ff604a', '#f8f4ec', '#e6634e']) expect(css.toLowerCase()).not.toContain(viejo)
    expect(css).toContain('--accent-primary: #4A2AA5')
    expect(css).toContain('--accent-brand: #2A1760')
    expect(css).toContain('--bg-page: #F6F5F9')
  })

  it('no filtra el cartel de un tenant', () => {
    expect(html()).not.toContain('data-testid="tenant-nombre"')
  })

  it('ningún id se repite en el documento', () => {
    const ids = [...html().matchAll(/\sid="([^"]+)"/g)].map((coincidencia) => coincidencia[1])
    expect(new Set(ids).size, `ids repetidos: ${ids.join(', ')}`).toBe(ids.length)
  })

  // scripts/smoke.sh decide que el ápex sirve la landing buscando este campo
  // en el HTML. El formulario vive en un diálogo que arranca cerrado: tiene
  // que estar en el HTML del servidor igual, no montarse recién al abrirse.
  it('cumple lo que el smoke test del deploy le exige al ápex', () => {
    const salida = html()
    expect(salida.match(/name="contacto"/g)).toHaveLength(1)
    const smoke = readFileSync(path.join(process.cwd(), 'scripts/smoke.sh'), 'utf8')
    expect(smoke).toContain(`grep -q 'name="contacto"'`)
  })

  // El registro público (spec 2026-12-19-registro-publico-design) es el
  // camino principal: cada invitación a probar es un LINK a /registro, que
  // anda sin JavaScript. El formulario de contacto queda de secundario.
  it('el camino principal lleva al registro', () => {
    const salida = html()
    const prueba = `Probar ${DIAS_DE_TRIAL} días gratis`
    expect(salida.match(new RegExp(`<a href="/registro" [^>]*>${prueba}</a>`, 'g'))).toHaveLength(2)
    expect(salida).toMatch(/<a href="\/registro" [^>]*>¡Empezá gratis!<\/a>/)
    expect(texto(salida).match(/¡Empezá gratis!/g)).toHaveLength(1)
  })

  it('el formulario de contacto queda de secundario', () => {
    const salida = texto(html())
    // El link del Cierre y el título del diálogo que abre.
    expect(salida.match(/¿Preferís que te contactemos\?/g)).toHaveLength(2)
    // Sólo el botón del diálogo: ya no es la invitación del Cierre.
    expect(salida.match(/Que me escriban/g)).toHaveLength(1)
  })

  // Una sola fuente para la duración de la prueba: si DIAS_DE_TRIAL cambia,
  // la landing cambia con él. Un "7 días" escrito a mano es el que quedó
  // diciendo 5 cuando la prueba pasó a 7.
  it('los días de prueba salen de DIAS_DE_TRIAL', () => {
    // Y el registro, que es a donde lleva: las dos pantallas dicen lo mismo.
    for (const archivo of [
      'app/sitio/landing.tsx',
      'app/sitio/formulario.tsx',
      'app/registro/formulario.tsx',
      'app/registro/page.tsx',
    ]) {
      const fuente = readFileSync(archivo, 'utf8')
      expect(fuente, archivo).not.toMatch(/\d+ días gratis/)
    }
    expect(texto(html())).toContain(`Te damos ${DIAS_DE_TRIAL} días gratis`)
  })
})

describe('los hechos que Juice no podía saber', () => {
  // Las sucursales no existen en la app (spec 2026-12-03-funciones-por-plan,
  // decisión 8; Ruling 12).
  it('no dice "sucursal" en ninguna parte', () => {
    expect(html()).not.toMatch(/sucursal/i)
  })

  it.each([
    ['Historias', 'el menú no lleva a páginas que no existen'],
    ['Blog', 'el menú no lleva a páginas que no existen'],
    ['B2B', 'no hay módulo de ventas B2B'],
    ['AFIP', 'ARCA, no AFIP'],
    ['Nike', 'el stock de ejemplo no muestra marcas ajenas'],
    ['AirPods', 'el stock de ejemplo no muestra marcas ajenas'],
    ['en el momento', 'el alta la hace una persona: no hay plazo que prometer'],
    ['en unos minutos', 'el alta la hace una persona: no hay plazo que prometer'],
    ['proveedor', 'la app no tiene proveedores'],
    ['integraciones', 'Premium no ofrece integraciones'],
    ['Instagram', 'no hay cuenta de Instagram, ni bot de Instagram'],
    ['Facebook', 'no hay cuenta de Facebook'],
    ['LinkedIn', 'no hay cuenta de LinkedIn'],
  ])('no dice "%s": %s', (palabra) => {
    expect(texto(html())).not.toContain(palabra)
  })

  it('el bot no promete turnos, que llegan con un módulo En camino', () => {
    expect(texto(html())).not.toMatch(/consultas y turnos/)
  })

  it('órdenes de trabajo no promete mandar el presupuesto por WhatsApp', () => {
    expect(texto(html())).not.toContain('mandáselo al cliente por WhatsApp')
  })

  it('la marca es el personaje de Arándano, no un ícono inventado', () => {
    const encabezado = html().match(/<header[\s\S]*?<\/header>/)?.[0] ?? ''
    expect(encabezado).toContain('viewBox="18 23 164 164"')
    expect(encabezado).not.toContain('#e6634e')
  })
})

describe('módulos y rubros salen del dato', () => {
  it('cada módulo muestra su estado', () => {
    const salida = texto(html())
    for (const modulo of MODULOS) expect(salida).toContain(`${modulo.titulo}${modulo.estado}`)
  })

  it('la fila de íconos son los doce rubros, cada uno con su nombre y su dibujo', () => {
    const salida = html()
    const titulos = [...salida.matchAll(/title="([^"]+)"><svg/g)].map((coincidencia) => coincidencia[1])
    expect(titulos).toEqual(RUBROS.map((rubro) => rubro.titulo))
    // Un ícono que falta en el mapa deja el <svg> vacío sin avisar.
    expect(salida).not.toMatch(/stroke-linejoin="round" aria-hidden="true"><\/svg>/)
  })

  it('un rubro que espera un módulo lo dice en su tarjeta', () => {
    const salida = texto(html())
    expect(salida).toContain('Turnos en camino')
    expect(salida).toContain('Gastronomía en camino')
    expect(salida).not.toContain('Órdenes de trabajo en camino')
  })
})

describe('¿Cuánto cuesta?', () => {
  it('cotiza el precio que recibe, no uno escrito en el código', () => {
    const salida = texto(html({ precios: montos({ BASICO: 26900, NEGOCIO: 44900, PROFESIONAL: 89900 }) }))
    expect(salida).toContain('$ 26.900')
    expect(salida).toContain('$ 89.900')
    expect(salida).not.toContain('24.900')
    expect(salida).not.toContain('79.900')
  })

  it('un plan sin precio no se ofrece', () => {
    const salida = texto(html({ precios: montos({ BASICO: 24900, PROFESIONAL: 79900 }) }))
    expect(salida).toContain('Básico')
    expect(salida).not.toContain('El local con equipo')
  })

  it('lista lo que incluye cada plan según el catálogo, no la lista de Juice', () => {
    const salida = texto(html())
    for (const linea of INCLUYE.NEGOCIO) expect(salida).toContain(linea.texto)
    expect(salida).not.toContain('Reportes de ventas y stock')
    expect(salida).not.toContain('Hasta 3 usuarios')
  })

  // El id es el de `planes`, el mismo que /registro valida contra los que
  // ofrece: un id que no conoce lo ignora y deja elegido "Probar gratis".
  it('cada tarjeta empieza el registro con su plan elegido', () => {
    const salida = html()
    const links = [...salida.matchAll(/<a href="([^"]+)" [^>]*>Empezar con este plan<\/a>/g)].map((m) => m[1])
    expect(links).toEqual(['/registro?plan=id-basico', '/registro?plan=id-negocio', '/registro?plan=id-profesional'])
    expect(texto(salida)).not.toMatch(/Probar \d+ días gratis.*Probar \d+ días gratis.*Probar \d+ días gratis/)
  })

  // Con el texto y no sólo con el reloj o el color: es lo que lee un lector de
  // pantalla. Y sin la tilde, que quiere decir "ya lo tenés".
  it('ARCA dice "Próximamente" en Negocio y en Profesional, y ningún otro renglón', () => {
    const tarjetas = html().split(/<div class="[^"]*plan-wrap[^"]*">/).slice(1)
    const renglones = tarjetas.map((t) => [...t.matchAll(/<li>[\s\S]*?<\/li>/g)].map((m) => m[0]))
    const marcados = renglones.map((r) => r.filter((li) => li.includes('Próximamente')).map((li) => texto(li).trim()))
    expect(marcados).toEqual([[], ['Facturación ARCA Próximamente'], ['Facturación ARCA Próximamente']])
    for (const li of renglones.flat()) {
      expect(li.includes('points="20 6 9 17 4 12"'), li).toBe(!li.includes('Próximamente'))
    }
  })

  it('la tarjeta de ARCA de "Todo lo que tu negocio necesita" también, y las otras dos no', () => {
    const titulos = [...html().matchAll(/<h3 class="[^"]*product-title[^"]*">([\s\S]*?)<\/h3>/g)].map((m) => texto(m[1]))
    expect(titulos).toEqual(['Catálogo público', 'Facturación ARCA Próximamente', 'Bot de WhatsApp'])
  })

  it('nada de la portada invita a facturar hoy', () => {
    const salida = texto(html())
    expect(salida).not.toMatch(/emití|facturá/i)
    // Cada mención de ARCA que es un nombre de función va con su marca.
    expect(salida.match(/Facturación ARCA(?! Próximamente)/g)).toBeNull()
  })

  it('un plan sin entrada en el catálogo sale con la lista vacía, sin romper', () => {
    expect(() => html({ incluye: {} })).not.toThrow()
  })

  // En el título del plan, y no sólo "cerca": Juice la dibujó suelta debajo de
  // la tarjeta, y quedaba a la misma distancia de la siguiente, como si fuera
  // el rótulo de Profesional.
  it('el recomendado es Negocio, y nadie es "el más elegido"', () => {
    const salida = html()
    const titulos = [...salida.matchAll(/<h3 class="[^"]*plan-name[^"]*">([\s\S]*?)<\/h3>/g)].map((m) => texto(m[1]))
    expect(titulos).toEqual(['Básico', 'Negocio RECOMENDADO', 'Profesional'])
    // Y en ningún otro lado: ni repetida ni suelta entre tarjetas.
    expect(texto(salida).match(/recomendado/gi)).toHaveLength(1)
    expect(texto(html())).not.toMatch(/más elegido/i)
  })

  it('sin precios (la base no respondió) quedan el título y Premium', () => {
    const salida = texto(html({ precios: {} }))
    expect(salida).toContain('¿Cuánto cuesta?')
    expect(salida).toContain('Escribinos y lo armamos a medida')
    expect(salida).not.toContain('RECOMENDADO')
  })
})

describe('WhatsApp', () => {
  it('con número, el pie lleva a wa.me', () => {
    expect(html()).toContain('href="https://wa.me/5491155555555"')
  })

  it('sin número, no hay ningún wa.me roto', () => {
    expect(html({ whatsapp: '' })).not.toContain('wa.me')
  })
})

describe('el marcado y el CSS de Juice declaran lo mismo', () => {
  const css = readFileSync('app/sitio/landing.module.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const declaradas = new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((coincidencia) => coincidencia[1]))
  const fuentes = readdirSync('app/sitio')
    .filter((archivo) => archivo.endsWith('.tsx') && !archivo.endsWith('.test.tsx'))
    .map((archivo) => readFileSync(path.join('app/sitio', archivo), 'utf8'))
    .join('\n')

  // Bajo vitest el CSS Module es un proxy que contesta cualquier nombre, así
  // que un typo en c('hero-tittle') pasaría en verde y saldría sin estilo.
  it('cada clase que pide el marcado existe en landing.module.css', () => {
    const pedidas = new Set<string>()
    // El argumento entero de cada c(...): sin las interpolaciones ${...} (las
    // clases de estado van explícitas abajo), cada literal que quede.
    for (const [, argumento] of fuentes.matchAll(/\bc\(([^)]*)\)/g)) {
      const sinInterpolar = argumento.replace(/\$\{[^}]*\}/g, ' ')
      for (const [, a, b, d] of sinInterpolar.matchAll(/'([^']*)'|`([^`]*)`|"([^"]*)"/g)) {
        for (const parte of (a ?? b ?? d).split(/\s+/)) {
          if (parte && !parte.endsWith('-')) pedidas.add(parte)
        }
      }
    }
    for (const sufijo of ['ok', 'low', 'out']) pedidas.add(`dot-${sufijo}`)
    for (const estado of ['is-active', 'is-open', 'is-live', 'is-featured', 'is-loaded', 'is-visible']) {
      pedidas.add(estado)
    }
    const faltan = [...pedidas].filter((clase) => !declaradas.has(clase))
    expect(faltan).toEqual([])
    expect(pedidas.size).toBeGreaterThan(80)
  })

  it('cada foto que pide la página está en public/', () => {
    const rutas = new Set(
      [...(fuentes + readFileSync('app/sitio/datos.ts', 'utf8') + readFileSync('app/sitio/muestra.ts', 'utf8')).matchAll(
        /['"](\/sitio\/[\w-]+\.jpg)['"]/g,
      )].map((coincidencia) => coincidencia[1]),
    )
    expect(rutas.size).toBe(30)
    for (const ruta of rutas) expect(existsSync(path.join('public', ruta)), ruta).toBe(true)
  })

  it('no apunta a imágenes ni fuentes de Juice ni de Google', () => {
    expect(fuentes + readFileSync('app/sitio/landing.module.css', 'utf8')).not.toMatch(
      /tryjuice\.ai|fonts\.googleapis|fonts\.gstatic/,
    )
  })
})
