import { describe, it, expect } from 'vitest'
import { sugerirSubdominio } from './sugerir-subdominio'

describe('sugerirSubdominio', () => {
  it.each([
    ['Celulares Flor', 'celularesflor'],
    ['  Celulares   Flor  ', 'celularesflor'],
    ['Peluquería Ñandú', 'peluquerianandu'],
    ['ÁÉÍÓÚ äöü', 'aeiouaou'],
    ['Mundo-P-Cell', 'mundo-p-cell'],
    ['Waffles --- Pro', 'waffles-pro'],
    ['--Kiosco--', 'kiosco'],
    ['Flor & Cía. S.R.L.', 'florciasrl'],
    ['Local 24', 'local24'],
    ['😀🎉', ''],
    ['', ''],
  ])('%j → %j', (nombre, esperado) => {
    expect(sugerirSubdominio(nombre)).toBe(esperado)
  })

  it('se recorta al largo máximo de validarSubdominio, sin terminar en guión', () => {
    const largo = 'a'.repeat(62) + '-b' + 'c'.repeat(10)
    const sugerido = sugerirSubdominio(largo)
    expect(sugerido.length).toBeLessThanOrEqual(63)
    expect(sugerido.endsWith('-')).toBe(false)
    expect(sugerido).toBe('a'.repeat(62))
  })
})
