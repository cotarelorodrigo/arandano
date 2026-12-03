import { describe, it, expect } from 'vitest'
import type { ReactElement } from 'react'
import { AvisosDeCobro } from './aviso-de-cobro'

describe('las franjas de cobro', () => {
  // Dos recortes programados de la MISMA función (p. ej. usuarios 15 → 10 en
  // enero y 10 → 5 en marzo) llegan con el mismo rótulo: la key no puede ser
  // sólo el rótulo, o React avisa de keys duplicadas y puede reciclar una
  // franja por la otra. Se miran las keys del árbol y no un warning: el render
  // del servidor no chequea keys duplicadas, y este repo no corre tests con DOM.
  it('dos recortes de la misma función con fechas distintas no comparten key', () => {
    const arbol = AvisosDeCobro({
      rol: 'DUENO',
      ahora: new Date('2026-12-10T12:00:00Z'),
      avisos: [
        { tipo: 'recorte', rotulo: 'Hasta {n} usuarios', valor: 10, desde: new Date('2027-01-01T03:00:00Z') },
        { tipo: 'recorte', rotulo: 'Hasta {n} usuarios', valor: 5, desde: new Date('2027-03-01T03:00:00Z') },
      ],
    }) as ReactElement<{ children: ReactElement[] }>
    const keys = arbol.props.children.map((hijo) => hijo.key)
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
  })
})
