import { describe, expect, it } from 'vitest'
import { esCastellano, TRASPASO_POR_IDIOMA } from '@/lib/bot/idioma'

describe('esCastellano', () => {
  describe('deja pasar', () => {
    it.each([
      'Sí, la tenemos. Sale $15.000 y hay stock.',
      'No la encuentro en el catálogo. En el local te lo confirman.',
      'Genial. Sigue una persona del local para cerrarlo.',
      'Sí',
      '$15.000',
      // Nombres de artículo en inglés dentro de una oración en castellano: el
      // catálogo de un local de celulares está lleno de esto.
      'Sí, tenemos el Cable USB-C to Lightning de Apple, sale $12.000.',
      'La Funda Silicone Case with MagSafe para iPhone 15 Pro sale $25.000.',
      'Tenemos el Apple Watch Series 9 GPS. Sale $900.000 y hay disponibilidad.',
      'El cambio de pantalla del Galaxy S23 sale $180.000 👍',
    ])('%s', (texto) => {
      expect(esCastellano(texto)).toBe(true)
    })
  })

  describe('frena', () => {
    it.each([
      // El desvío conocido de los modelos de DeepSeek: se les cuela chino.
      'Sí, la tenemos. 价格是 $15.000.',
      '是的，我们有这个产品。',
      'Да, у нас есть этот товар.',
      'はい、在庫があります。',
      '네, 재고가 있습니다.',
      'نعم، لدينا هذا المنتج',
      // Otro idioma con alfabeto latino: el cliente escribió en inglés o en
      // portugués y el modelo lo siguió.
      'Yes, we have it in stock. It costs $15.000.',
      'Hi! Thanks for your message, the case is available.',
      'Sim, nós temos. Você pode passar no local, obrigado.',
      'Não temos esse produto, mas também vendemos capas.',
    ])('%s', (texto) => {
      expect(esCastellano(texto)).toBe(false)
    })
  })

  it('el traspaso que se manda en su lugar es castellano', () => {
    expect(esCastellano(TRASPASO_POR_IDIOMA)).toBe(true)
  })
})
