import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { AvisoDeLimite, textoDelCupo } from './cupo'

/**
 * `Usuarios` (el default export de page.tsx) es un Server Component async que
 * abre sesión con `exigirDuenio()` y consulta Prisma — este repo no tiene el
 * arnés para montarlo fuera de un request real (mismo criterio que
 * app/(app)/ventas/page.test.tsx e inventario/page.test.tsx). Leer el FUENTE
 * como texto es lo que ya usan esos dos archivos para cablear algo que ni
 * jsdom ni una sesión real de este repo pueden ejercitar.
 *
 * I3 de la review final del cierre: el Topbar de esta pantalla no tenía el
 * botón "Agregar persona" que design/arandano.pen dibuja (nodo `tr89h`,
 * consultado en vivo), sin que ninguna nota declarara por qué. Este test ata
 * las dos mitades del cableado —el botón en page.tsx y el ancla que lo
 * recibe en formularios.tsx— para que un futuro refactor que rompa cualquiera
 * de los dos lo note.
 */
describe('el botón "Agregar persona" del Topbar (I3 de la review final)', () => {
  const fuentePagina = readFileSync('app/(app)/usuarios/page.tsx', 'utf8')
  const fuenteFormularios = readFileSync('app/(app)/usuarios/formularios.tsx', 'utf8')

  it('page.tsx pasa `acciones` al <Encabezado>, con el botón apuntando a #alta', () => {
    expect(fuentePagina).toContain('acciones={')
    expect(fuentePagina).toContain('href="#alta"')
    expect(fuentePagina).toContain('Agregar persona')
  })

  it('el href="#alta" tiene un destino real: la card de Alta lleva id="alta"', () => {
    expect(fuenteFormularios).toContain('<CardConEncabezado id="alta" titulo="Agregar a alguien">')
  })
})

/**
 * Task 10 del ciclo móvil (frame `NIyHG`): el mismo botón de arriba gana su
 * ranura en el teléfono. `Usuarios` es un Server Component async (no se puede
 * montar sin sesión ni Prisma reales, ver el comentario de arriba de todo),
 * así que esto se verifica sobre el FUENTE — mismo criterio que ya usan
 * inventario/page.test.tsx y servicio-tecnico/page.test.tsx para su propio
 * `accionMovil`.
 */
describe('el Encabezado gana su accionMovil en el teléfono (Task 10)', () => {
  const fuente = readFileSync('app/(app)/usuarios/page.tsx', 'utf8')

  it('user-plus a #alta, tono acción', () => {
    const inicio = fuente.indexOf('accionMovil={')
    expect(inicio).toBeGreaterThan(-1)
    const bloque = fuente.slice(inicio, inicio + 300)
    expect(bloque).toContain('icono: UserPlus')
    expect(bloque).toContain("href: '#alta'")
    expect(bloque).toContain("tono: 'accion'")
  })
})

/**
 * Funciones por plan, Task 4: el contador de usuarios y el aviso de límite.
 * Viven en un componente propio (cupo.tsx) justamente para poder rendirlos
 * acá: la página no se monta fuera de un request (ver arriba de todo).
 */
describe('el cupo de usuarios del plan', () => {
  it('el contador dice "4 de 5 usuarios"', () => {
    expect(textoDelCupo(4, 5)).toBe('4 de 5 usuarios')
    expect(textoDelCupo(1, 3)).toBe('1 de 3 usuarios')
  })

  it('debajo del límite no hay aviso', () => {
    expect(renderToStaticMarkup(<AvisoDeLimite activos={4} limite={5} planConMas="Profesional" />)).toBe('')
  })

  it('en el límite: el mensaje y "Disponible en <plan>" con link a /suscripcion', () => {
    const html = renderToStaticMarkup(<AvisoDeLimite activos={5} limite={5} planConMas="Profesional" />)
    expect(html).toContain('Tu plan permite 5 usuarios.')
    expect(html).toMatch(/<a[^>]*href="\/suscripcion"[^>]*>[^<]*Disponible en Profesional/)
  })

  it('por encima del límite también avisa', () => {
    // 10 de 5: el plan que se ofrece es uno que dé más de 10 (Profesional,
    // 15), no el siguiente al límite (page.tsx lo pide contra los activos).
    const html = renderToStaticMarkup(<AvisoDeLimite activos={10} limite={5} planConMas="Profesional" />)
    expect(html).toContain('Tu plan permite 5 usuarios.')
    expect(html).toContain('Disponible en Profesional')
  })

  it('si ningún plan tiene más, sólo el límite: sin link a ningún lado', () => {
    const html = renderToStaticMarkup(<AvisoDeLimite activos={15} limite={15} planConMas={null} />)
    expect(html).toContain('Tu plan permite 15 usuarios.')
    expect(html).not.toContain('Disponible en')
    expect(html).not.toContain('/suscripcion')
  })

  it('page.tsx cuenta los activos, pide el plan con más y usa los dos', () => {
    const fuente = readFileSync('app/(app)/usuarios/page.tsx', 'utf8')
    expect(fuente).toContain('funcionesDelRequest(sesion.tenant)')
    expect(fuente).toContain("limite('usuarios')")
    // Contra los activos: con 10 de 5, un plan de 5 no le sirve de nada.
    expect(fuente).toContain("planConMasDe('usuarios', activos)")
    expect(fuente).toContain('textoDelCupo(')
    expect(fuente).toContain('<AvisoDeLimite')
  })
})

// La composición de Juice (2026-12-14, `gen_XQtb-Dg4_CVwIvI992RxYf2Y`).
describe('el aviso del límite: la composición de Juice', () => {
  it('en escritorio, el límite a la izquierda y la salida a la derecha', () => {
    const html = renderToStaticMarkup(<AvisoDeLimite activos={5} limite={5} planConMas="Profesional" />)
    expect(html).toContain('lg:flex lg:items-center lg:justify-between')
    expect(html).toMatch(/<span>Tu plan permite 5 usuarios\.<\/span>/)
    // La salida sigue siendo la de siempre, sin el "Ver plan Profesional" de Juice.
    expect(html).toContain('Disponible en Profesional')
    expect(html).not.toContain('Ver plan')
  })
})
