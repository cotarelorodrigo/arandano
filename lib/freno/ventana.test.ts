import { describe, it, expect } from 'vitest'
import { TOPE_ANTES_DE_PODAR, claveDeIp, crearFreno } from './ventana'

const HORA = 60 * 60 * 1000

describe('crearFreno', () => {
  it('deja pasar hasta el máximo y corta el siguiente', () => {
    const freno = crearFreno({ maximo: 3, ventanaMs: HORA })
    for (let i = 0; i < 3; i++) {
      expect(freno.bloqueado('ip', 1_000)).toBe(false)
      freno.registrar('ip', 1_000)
    }
    expect(freno.bloqueado('ip', 1_000)).toBe(true)
  })

  it('revertir devuelve el cupo tomado', () => {
    const freno = crearFreno({ maximo: 1, ventanaMs: HORA })
    freno.registrar('ip', 1_000)
    expect(freno.bloqueado('ip', 1_000)).toBe(true)
    freno.revertir('ip', 1_000)
    expect(freno.bloqueado('ip', 1_000)).toBe(false)
  })

  it('la ventana vence y vuelve a dejar pasar', () => {
    const freno = crearFreno({ maximo: 1, ventanaMs: HORA })
    freno.registrar('ip', 1_000)
    expect(freno.bloqueado('ip', 1_000 + HORA + 1)).toBe(false)
  })

  // Dos frenos son dos cubos: el de la landing no le gasta el cupo al del
  // registro, y al revés.
  it('cada freno tiene su propio cubo', () => {
    const a = crearFreno({ maximo: 1, ventanaMs: HORA })
    const b = crearFreno({ maximo: 1, ventanaMs: HORA })
    a.registrar('ip', 1_000)
    expect(a.bloqueado('ip', 1_000)).toBe(true)
    expect(b.bloqueado('ip', 1_000)).toBe(false)
  })

  // Una rotación de IPs no puede hacer crecer el Map sin techo: pasado el
  // tope, el próximo registro barre las ventanas vencidas.
  it('pasado el tope, poda las ventanas vencidas y conserva las vivas', () => {
    const freno = crearFreno({ maximo: 1, ventanaMs: HORA })
    for (let i = 0; i <= TOPE_ANTES_DE_PODAR; i++) freno.registrar(`vieja-${i}`, 1_000)
    freno.registrar('viva', 1_000 + HORA - 1)
    expect(freno.tamanio()).toBe(TOPE_ANTES_DE_PODAR + 2)

    freno.registrar('nueva', 1_000 + HORA + 1)
    expect(freno.tamanio()).toBe(2)
    expect(freno.bloqueado('viva', 1_000 + HORA + 1)).toBe(true)
  })

  it('la clave sale de la IP del request, y sin IP es la misma para todos', () => {
    expect(claveDeIp(new Headers({ 'x-forwarded-for': '200.1.2.3' }))).toContain('200.1.2.3')
    expect(claveDeIp(new Headers())).toBe(claveDeIp(new Headers()))
  })
})
