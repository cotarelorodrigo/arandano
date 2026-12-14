import { describe, it, expect } from 'vitest'
import { A_MEDIDA, MODULOS, PLANES, RUBROS, SECTORES, avisoDeRubro, loQueFalta, moduloPorClave, montoDeLista } from './datos'

/**
 * El contenido de la landing, probado como dato y no como marcado.
 *
 * Lo que más importa acá es la contradicción que este archivo hace imposible:
 * un rubro presentado como listo mientras la sección de módulos dice que el
 * módulo que necesita está En camino. Lo que le falta a cada rubro se deriva
 * de `MODULOS`, así que no se puede volver a escribir a mano.
 */
describe('los datos de la landing', () => {
  it('hay tres módulos y uno solo está construido', () => {
    expect(MODULOS).toHaveLength(3)
    expect(MODULOS.filter((modulo) => modulo.estado === 'Disponible')).toHaveLength(1)
    expect(moduloPorClave('ordenes').estado).toBe('Disponible')
  })

  it('hay doce rubros, y cinco funcionan con el núcleo solo', () => {
    expect(RUBROS).toHaveLength(12)
    expect(RUBROS.filter((rubro) => rubro.modulos.length === 0)).toHaveLength(5)
  })

  it('Gastronomía es un módulo, no un rubro de la fila', () => {
    expect(RUBROS.map((rubro) => rubro.titulo)).not.toContain('Gastronomía')
  })

  describe('lo que le falta a un rubro', () => {
    it('un rubro de núcleo solo no espera nada', () => {
      expect(loQueFalta([])).toEqual([])
      expect(avisoDeRubro([])).toBeNull()
    })

    it('un rubro de órdenes de trabajo funciona hoy, entero', () => {
      expect(avisoDeRubro(['ordenes'])).toBeNull()
    })

    it('el aviso nombra el módulo que falta', () => {
      expect(avisoDeRubro(['turnos'])).toBe('Turnos en camino')
      expect(avisoDeRubro(['turnos', 'ordenes'])).toBe('Turnos en camino')
    })

    it('las tarjetas con foto que esperan algo son Veterinaria y Gastronomía', () => {
      expect(SECTORES.filter((sector) => avisoDeRubro(sector.modulos)).map((sector) => sector.titulo)).toEqual([
        'Veterinaria',
        'Gastronomía',
      ])
    })
  })

  describe('los planes', () => {
    it('son tres, y se cruzan con la base por clave: el precio no vive acá', () => {
      expect(PLANES.map((plan) => plan.clave)).toEqual(['BASICO', 'NEGOCIO', 'PROFESIONAL'])
      for (const plan of PLANES) {
        expect(plan).not.toHaveProperty('precio')
        expect(plan).not.toHaveProperty('incluye')
      }
    })

    it('uno solo está destacado, y es Profesional', () => {
      expect(PLANES.filter((plan) => plan.destacado).map((plan) => plan.nombre)).toEqual(['Profesional'])
    })

    it('el monto de lista va agrupado, en pesos enteros y sin el signo', () => {
      expect(montoDeLista(79900)).toBe('79.900')
      expect(montoDeLista(124900)).toBe('124.900')
      expect(montoDeLista(79900)).not.toContain('$')
    })

    it('Premium enumera lo que da de verdad', () => {
      expect(A_MEDIDA.pregunta).toContain('usuarios ilimitados')
      expect(A_MEDIDA.pregunta).not.toContain('integraciones')
      expect(A_MEDIDA.pregunta).not.toMatch(/sucursal/i)
    })
  })
})
