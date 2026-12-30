import { describe, expect, it } from 'vitest'
import { pareceCodigo, NO_PUEDO_RESPONDER } from '@/lib/bot/tema'
import { esCastellano } from '@/lib/bot/idioma'

describe('pareceCodigo', () => {
  describe('deja pasar respuestas de negocio', () => {
    it.each([
      'Sí, la tenemos. Sale $15.000 y hay stock.',
      'El iPhone 15 Pro (256 GB) sale $1.800.000.',
      'Abrimos de lunes a viernes de 9:30 a 18:00.',
      'Tenemos el Cable USB-C to Lightning, sale $12.000 👍',
      'El cambio de pantalla (con garantía de 3 meses) sale $180.000.',
      'Sí, tenemos placas Arduino Uno para programar, salen $35.000.',
      'Estamos en Av. Corrientes 1234, local 5 = a media cuadra del subte.',
      'Genial. Sigue una persona del local para cerrarlo.',
      NO_PUEDO_RESPONDER,
    ])('%s', (texto) => {
      expect(pareceCodigo(texto)).toBe(false)
    })
  })

  describe('frena código', () => {
    it.each([
      '```python\nprint("hola")\n```',
      'Usá `console.log(x)` para verlo.',
      'def sumar(a, b):\n    return a + b',
      'function sumar(a, b) { return a + b }',
      'const total = precios.reduce((a, b) => a + b, 0)',
      'Podés hacerlo así: console.log("hola")',
      'import pandas as pd\ndf = pd.read_csv("x.csv")',
      'SELECT nombre FROM clientes WHERE id = 1',
      '<div class="caja">Hola</div>',
      '#include <stdio.h>\nint main() { return 0; }',
      'for (let i = 0; i < 10; i++) {',
      'public static void main(String[] args) {',
    ])('%s', (texto) => {
      expect(pareceCodigo(texto)).toBe(true)
    })
  })

  it('la negativa es exactamente la frase pedida, y es castellano', () => {
    expect(NO_PUEDO_RESPONDER).toBe('No puedo responder esto.')
    expect(esCastellano(NO_PUEDO_RESPONDER)).toBe(true)
  })
})
