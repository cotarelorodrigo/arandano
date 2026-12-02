import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { firmaMercadoPagoValida } from './firma'

const SECRETO = 'secreto-de-prueba'
const AHORA = new Date('2026-12-02T12:00:00Z')
const TS = Math.floor(AHORA.getTime() / 1000)

function firmar(manifiesto: string, secreto = SECRETO) {
  return createHmac('sha256', secreto).update(manifiesto, 'utf8').digest('hex')
}

function caso(over: Partial<Parameters<typeof firmaMercadoPagoValida>[0]> = {}, ts = TS) {
  const v1 = firmar(`id:abc123;request-id:req-1;ts:${ts};`)
  return {
    xSignature: `ts=${ts},v1=${v1}` as string | null,
    xRequestId: 'req-1',
    dataId: 'abc123',
    secreto: SECRETO,
    ahora: AHORA,
    ...over,
  }
}

describe('firmaMercadoPagoValida', () => {
  it('acepta un header válido', () => {
    expect(firmaMercadoPagoValida(caso())).toBe(true)
  })

  it('tolera orden libre y espacios en el header', () => {
    const c = caso()
    const [ts, v1] = (c.xSignature ?? '').split(',')
    expect(firmaMercadoPagoValida({ ...c, xSignature: `${v1} , ${ts}` })).toBe(true)
  })

  it('rechaza si v1 cambia un carácter', () => {
    const c = caso()
    const firma = c.xSignature ?? ''
    const ultimo = firma.slice(-1)
    const xSignature = firma.slice(0, -1) + (ultimo === '0' ? '1' : '0')
    expect(firmaMercadoPagoValida({ ...c, xSignature })).toBe(false)
  })

  it('pasa el dataId a minúsculas', () => {
    expect(firmaMercadoPagoValida(caso({ dataId: 'ABC123' }))).toBe(true)
  })

  it('omite el segmento request-id si falta', () => {
    const v1 = firmar(`id:abc123;ts:${TS};`)
    expect(
      firmaMercadoPagoValida(caso({ xRequestId: null, xSignature: `ts=${TS},v1=${v1}` })),
    ).toBe(true)
  })

  it('rechaza header ausente o malformado sin tirar', () => {
    for (const xSignature of [null, 'basura', 'ts=1']) {
      expect(firmaMercadoPagoValida(caso({ xSignature }))).toBe(false)
    }
  })

  it('rechaza un v1 de otro largo sin tirar', () => {
    expect(firmaMercadoPagoValida(caso({ xSignature: `ts=${TS},v1=abc` }))).toBe(false)
  })

  it('rechaza con otro secreto', () => {
    expect(firmaMercadoPagoValida(caso({ secreto: 'otro' }))).toBe(false)
  })

  it('con tolerancia explícita: 601 s es viejo, 599 s no', () => {
    const viejo = TS - 601
    const fresco = TS - 599
    expect(firmaMercadoPagoValida(caso({ toleranciaSegundos: 600 }, viejo))).toBe(false)
    expect(firmaMercadoPagoValida(caso({ toleranciaSegundos: 600 }, fresco))).toBe(true)
  })

  it('sin tolerancia acepta un ts de hace 2 horas (reintentos de MP)', () => {
    expect(firmaMercadoPagoValida(caso({}, TS - 7200))).toBe(true)
  })

  it('interpreta un ts de 13 dígitos como milisegundos', () => {
    const ms = TS * 1000 - 599_000
    expect(firmaMercadoPagoValida(caso({ toleranciaSegundos: 600 }, ms))).toBe(true)
    expect(firmaMercadoPagoValida(caso({ toleranciaSegundos: 600 }, ms - 5000))).toBe(false)
  })
})
