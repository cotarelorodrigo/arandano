import { describe, it, expect } from 'vitest'
import { MAXIMO_REGISTROS_POR_HORA, conFreno, registroBloqueado } from './limite'
import { envioBloqueado, registrarEnvio } from '@/lib/leads/limite'

const bien = async () => ({ ok: true as const })
const mal = async () => ({ ok: false as const, motivo: 'envio' as const, error: 'no salió' })

describe('freno del registro', () => {
  it('es de 5 por hora', () => {
    expect(MAXIMO_REGISTROS_POR_HORA).toBe(5)
  })

  it('deja pasar cinco y frena el sexto sin correr la operación', async () => {
    const clave = 'ip-registro-cinco'
    for (let i = 0; i < 5; i++) expect(await conFreno(clave, bien)).toEqual({ ok: true })
    let corrio = false
    const r = await conFreno(clave, async () => {
      corrio = true
      return { ok: true as const }
    })
    expect(corrio).toBe(false)
    expect(r).toMatchObject({ ok: false, motivo: 'freno' })
    expect(registroBloqueado(clave)).toBe(true)
  })

  it('un resultado no ok devuelve el cupo', async () => {
    const clave = 'ip-registro-revierte'
    for (let i = 0; i < 10; i++) expect(await conFreno(clave, mal)).toMatchObject({ ok: false, motivo: 'envio' })
    expect(registroBloqueado(clave)).toBe(false)
  })

  it('una excepción devuelve el cupo y se relanza', async () => {
    const clave = 'ip-registro-excepcion'
    for (let i = 0; i < 10; i++) {
      await expect(conFreno(clave, async () => { throw new Error('base caída') })).rejects.toThrow('base caída')
    }
    expect(registroBloqueado(clave)).toBe(false)
  })

  // Cubo propio: cinco registros desde una IP no le cierran la landing, y al revés.
  it('no comparte cubo con la landing', async () => {
    const clave = 'ip-registro-y-landing'
    for (let i = 0; i < 5; i++) await conFreno(clave, bien)
    expect(registroBloqueado(clave)).toBe(true)
    expect(envioBloqueado(clave)).toBe(false)

    const otra = 'ip-landing-y-registro'
    for (let i = 0; i < 5; i++) registrarEnvio(otra)
    expect(envioBloqueado(otra)).toBe(true)
    expect(registroBloqueado(otra)).toBe(false)
  })
})
