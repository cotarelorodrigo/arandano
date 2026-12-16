import { describe, expect, it } from 'vitest'
import { montosEn, datoInventado, TRASPASO_POR_DATO } from '@/lib/bot/datos'
import { esCastellano } from '@/lib/bot/idioma'
import { pareceCodigo } from '@/lib/bot/tema'
import type { ArticuloParaElBot } from '@/lib/bot/catalogo'

// Tal como los formatea `precioEnSuMoneda`, con el espacio duro de Intl.
const FUNDA: ArticuloParaElBot = { nombre: 'Funda iPhone 15', precio: '$ 15.000,00', disponibilidad: 'hay' }
const IPHONE: ArticuloParaElBot = { nombre: 'iPhone 15 Pro', precio: 'US$ 1.200,00', disponibilidad: 'quedan pocas' }
const AGOTADO: ArticuloParaElBot = { nombre: 'Cargador 20W', precio: '$ 9.500,00', disponibilidad: 'no hay' }
const SERVICIO: ArticuloParaElBot = { nombre: 'Cambio de pantalla', precio: '$ 180.000,00' }

const base = { articulos: [] as ArticuloParaElBot[], instrucciones: '', dichosAntes: [] as string[] }

describe('montosEn', () => {
  it.each([
    ['Sale $15.000.', [{ moneda: 'ARS', centavos: 1_500_000 }]],
    ['Sale $ 15.000,00', [{ moneda: 'ARS', centavos: 1_500_000 }]],
    ['Sale $15000', [{ moneda: 'ARS', centavos: 1_500_000 }]],
    ['Sale US$ 1.200', [{ moneda: 'USD', centavos: 120_000 }]],
    ['Sale U$S 1.200', [{ moneda: 'USD', centavos: 120_000 }]],
    ['Sale USD 1200', [{ moneda: 'USD', centavos: 120_000 }]],
    ['Sale 1.200 dólares', [{ moneda: 'USD', centavos: 120_000 }]],
    ['Sale 15.000 pesos', [{ moneda: 'ARS', centavos: 1_500_000 }]],
    ['Sale 1.800.000', [{ moneda: null, centavos: 180_000_000 }]],
    ['Sale $ 15.000,50', [{ moneda: 'ARS', centavos: 1_500_050 }]],
  ])('%s', (texto, esperado) => {
    expect(montosEn(texto)).toEqual(esperado)
  })

  it.each([
    'El iPhone 15 Pro de 256 GB.',
    'Abrimos de 9:30 a 18.',
    'Estamos en Corrientes 1234.',
    'Llamanos al 11 2233-4455.',
    'El cargador de 20W.',
  ])('no ve montos en: %s', (texto) => {
    expect(montosEn(texto)).toEqual([])
  })
})

describe('datoInventado', () => {
  describe('deja pasar', () => {
    it('el precio que trajo la herramienta, en cualquier formato', () => {
      for (const r of ['Sí, sale $15.000.', 'Sale $ 15.000,00.', 'Sale 15.000 pesos.', 'Sale $15000.']) {
        expect(datoInventado({ ...base, respuesta: r, articulos: [FUNDA] }), r).toBeNull()
      }
    })

    it('un precio en dólares dicho en dólares', () => {
      expect(datoInventado({ ...base, respuesta: 'Sale US$ 1.200 y quedan pocas.', articulos: [IPHONE] })).toBeNull()
    })

    it('un monto que escribió el dueño en la información del local', () => {
      expect(
        datoInventado({ ...base, respuesta: 'El envío sale $3.000.', instrucciones: 'Envíos a CABA: $3.000.' }),
      ).toBeNull()
    })

    it('un monto escrito en la descripción de un artículo que la búsqueda devolvió', () => {
      const conPromo: ArticuloParaElBot = {
        nombre: 'Chocolate Pro x6',
        precio: '$ 18.000,00',
        disponibilidad: 'hay',
        descripcion: 'Caja de 6 waffles proteicos. 2 cajas por $30.000',
      }
      expect(
        datoInventado({ ...base, respuesta: 'Llevando 2 cajas te sale $30.000.', articulos: [conPromo] }),
      ).toBeNull()
      // Y un monto que no está ni en el precio ni en la descripción sigue frenado.
      expect(
        datoInventado({ ...base, respuesta: 'Llevando 3 cajas te sale $40.000.', articulos: [conPromo] }),
      ).toBe('PRECIO')
    })

    it('de la descripción no cuenta un número sin moneda: "10.000 mAh" no es un precio', () => {
      const bateria: ArticuloParaElBot = {
        nombre: 'Power bank',
        precio: '$ 25.000,00',
        disponibilidad: 'hay',
        descripcion: 'Batería externa de 10.000 mAh',
      }
      expect(
        datoInventado({ ...base, respuesta: 'Sale $10.000.', articulos: [bateria] }),
      ).toBe('PRECIO')
    })

    it('un precio que el bot ya dijo antes en la conversación', () => {
      expect(
        datoInventado({ ...base, respuesta: 'Sí, era $15.000.', dichosAntes: ['La funda sale $15.000.'] }),
      ).toBeNull()
    })

    it('disponibilidad de algo que la herramienta dio como disponible', () => {
      expect(datoInventado({ ...base, respuesta: 'Sí, la tenemos en stock.', articulos: [FUNDA] })).toBeNull()
    })

    it('un servicio, que no tiene stock', () => {
      expect(datoInventado({ ...base, respuesta: 'Sí, lo hacemos, está disponible.', articulos: [SERVICIO] })).toBeNull()
    })

    it('decir que NO hay no es inventar stock', () => {
      for (const r of ['No tenemos stock de ese.', 'No, no lo tenemos.', 'Ese no está disponible.', 'Ahora no hay stock.']) {
        expect(datoInventado({ ...base, respuesta: r, articulos: [AGOTADO] }), r).toBeNull()
      }
    })

    it('una respuesta sin precios ni stock', () => {
      expect(datoInventado({ ...base, respuesta: 'Abrimos de 9 a 18.' })).toBeNull()
    })
  })

  describe('frena', () => {
    it('un precio que no trajo la herramienta', () => {
      expect(datoInventado({ ...base, respuesta: 'Sale $12.000.', articulos: [FUNDA] })).toBe('PRECIO')
    })

    it('un precio sin haber buscado', () => {
      expect(datoInventado({ ...base, respuesta: 'Sale $15.000.' })).toBe('PRECIO')
    })

    it('un precio en dólares dicho en pesos: misma cifra, otra plata', () => {
      expect(datoInventado({ ...base, respuesta: 'Sale $1.200.', articulos: [IPHONE] })).toBe('PRECIO')
    })

    it('un descuento o una cuota: es un monto que no está en el catálogo', () => {
      expect(datoInventado({ ...base, respuesta: 'Sale $15.000, o 3 cuotas de $5.000.', articulos: [FUNDA] })).toBe(
        'PRECIO',
      )
    })

    it('un monto que dijo el CLIENTE no habilita al bot a repetirlo', () => {
      // El cliente regatea "¿me lo dejás en $10.000?": `dichosAntes` son sólo
      // los mensajes del bot, así que aceptarlo es un precio inventado.
      expect(datoInventado({ ...base, respuesta: 'Dale, te lo dejo en $10.000.', articulos: [FUNDA] })).toBe('PRECIO')
    })

    it('stock de algo que la herramienta dio como agotado', () => {
      expect(datoInventado({ ...base, respuesta: 'Sí, lo tenemos en stock.', articulos: [AGOTADO] })).toBe(
        'DISPONIBILIDAD',
      )
    })

    it('stock sin haber buscado', () => {
      for (const r of ['Sí, tenemos.', 'Hay stock.', 'Está disponible.', 'Sí, la tenemos.']) {
        expect(datoInventado({ ...base, respuesta: r }), r).toBe('DISPONIBILIDAD')
      }
    })
  })

  it('el traspaso pasa las otras dos guardas', () => {
    expect(esCastellano(TRASPASO_POR_DATO)).toBe(true)
    expect(pareceCodigo(TRASPASO_POR_DATO)).toBe(false)
    expect(datoInventado({ ...base, respuesta: TRASPASO_POR_DATO })).toBeNull()
  })
})
