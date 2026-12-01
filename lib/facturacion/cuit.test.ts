import { describe, it, expect } from 'vitest'
import { normalizarCuit, mostrarCuit } from './cuit'
import { ErrorFiscal } from './errores'

// 20123456786 es el CUIT de muestra de la documentación de `facturas`. Acá no
// va nunca un CUIT real.
describe('normalizarCuit', () => {
  it('acepta el CUIT con guiones y lo deja en 11 dígitos', () => {
    expect(normalizarCuit('20-12345678-6')).toBe('20123456786')
  })

  it('acepta espacios alrededor y en el medio', () => {
    expect(normalizarCuit(' 20 12345678 6 ')).toBe('20123456786')
  })

  it('rechaza un dígito verificador que no corresponde', () => {
    expect(() => normalizarCuit('20123456785')).toThrow(/CUIT/)
  })

  it('rechaza 10 dígitos', () => {
    expect(() => normalizarCuit('2012345678')).toThrow(/CUIT/)
  })

  it('rechaza el vacío', () => {
    expect(() => normalizarCuit('')).toThrow(/CUIT/)
  })

  it('rechaza letras aunque haya 11 dígitos entre ellas', () => {
    expect(() => normalizarCuit('20a12345678b6')).toThrow(/CUIT/)
  })

  it('el rechazo es un ErrorFiscal con código CUIT_INVALIDO', () => {
    try {
      normalizarCuit('1')
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(ErrorFiscal)
      expect((e as ErrorFiscal).codigo).toBe('CUIT_INVALIDO')
    }
  })
})

describe('mostrarCuit', () => {
  it('lo escribe con guiones', () => {
    expect(mostrarCuit('20123456786')).toBe('20-12345678-6')
  })
})
