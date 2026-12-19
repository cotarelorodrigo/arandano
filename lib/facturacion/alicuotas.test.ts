import { describe, it, expect } from 'vitest'
import { alicuotaDeTexto } from './alicuotas'
import { discriminaIva } from './configuracion'

describe('alicuotaDeTexto', () => {
  it('acepta la coma y el punto, y devuelve el valor canónico', () => {
    expect(alicuotaDeTexto('10,5')).toBe('10.5')
    expect(alicuotaDeTexto(' 21 ')).toBe('21')
    expect(alicuotaDeTexto('2.5')).toBe('2.5')
  })

  it('rechaza lo que ARCA no tiene, con null', () => {
    expect(alicuotaDeTexto('19')).toBeNull()
    expect(alicuotaDeTexto('')).toBeNull()
    expect(alicuotaDeTexto(undefined)).toBeNull()
  })
})

describe('discriminaIva', () => {
  it('sólo el responsable inscripto lo discrimina; sin configurar, no', () => {
    expect(discriminaIva(null)).toBe(false)
    expect(discriminaIva({ condicion: 'MONOTRIBUTO' })).toBe(false)
    expect(discriminaIva({ condicion: 'RESPONSABLE_INSCRIPTO' })).toBe(true)
  })
})
