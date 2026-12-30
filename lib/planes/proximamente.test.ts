import { describe, it, expect } from 'vitest'
import { INTERRUPTORES } from './funciones'
import { dondeEstaDisponible, esProxima } from './proximamente'

describe('lo que se anuncia como "Próximamente"', () => {
  // Cuando exista la emisión, 'arca' sale de la lista y esto cambia con ella.
  // Hasta entonces, que nadie la saque —ni sume otra— sin darse cuenta.
  it('es sólo ARCA: el resto de las funciones sí está disponible', () => {
    expect(INTERRUPTORES.filter(esProxima)).toEqual(['arca'])
  })

  it('una clave que no conoce no lleva la marca', () => {
    expect(esProxima('usuarios')).toBe(false)
  })
})

describe('dondeEstaDisponible', () => {
  it('ARCA va a estar; el bot ya está', () => {
    expect(dondeEstaDisponible('arca', 'Facturar con ARCA', 'Negocio')).toBe(
      'Facturar con ARCA va a estar disponible próximamente en el plan Negocio.',
    )
    expect(dondeEstaDisponible('bot', 'El bot de WhatsApp', 'Negocio')).toBe(
      'El bot de WhatsApp está disponible en el plan Negocio.',
    )
  })

  it('sin plan que la incluya, no promete ninguno', () => {
    expect(dondeEstaDisponible('arca', 'Facturar con ARCA', null)).toBe('Facturar con ARCA no está incluido en tu plan.')
  })
})
