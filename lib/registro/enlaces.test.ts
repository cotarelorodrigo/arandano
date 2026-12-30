import { describe, it, expect } from 'vitest'
import type { PiezasDeOrigen } from '@/lib/auth/origen'
import { linkDeEntrada, linkDeLogin } from './enlaces'

const DEV: PiezasDeOrigen = { protocolo: 'http', dominioBase: 'dev.arandano.app', puerto: ':3000' }
const PROD: PiezasDeOrigen = { protocolo: 'https', dominioBase: 'arandano.app', puerto: '' }
const PLAN = '33333333-3333-4333-8333-333333333333'

describe('linkDeEntrada', () => {
  it('sin nada que precargar es el login pelado del local', () => {
    expect(linkDeEntrada('flor', PROD, {})).toBe(linkDeLogin('flor', PROD))
    expect(linkDeEntrada('flor', PROD, {})).toBe('https://flor.arandano.app/login')
  })

  it('con el mail lo precarga, codificado', () => {
    const url = new URL(linkDeEntrada('flor', DEV, { email: 'flor+local@gmail.com' }))
    expect(url.origin).toBe('http://flor.dev.arandano.app:3000')
    expect(url.pathname).toBe('/login')
    expect(url.searchParams.get('email')).toBe('flor+local@gmail.com')
    expect(url.searchParams.has('siguiente')).toBe(false)
  })

  it('con plan agrega siguiente=/suscripcion?plan=<id>, que es lo único que /login acepta', () => {
    const url = new URL(linkDeEntrada('flor', PROD, { email: 'flor@gmail.com', planId: PLAN }))
    expect(url.searchParams.get('email')).toBe('flor@gmail.com')
    expect(url.searchParams.get('siguiente')).toBe(`/suscripcion?plan=${PLAN}`)
    // Codificado entero: el `?` y el `=` del siguiente no se mezclan con los del login.
    expect(url.search).toBe(`?email=flor%40gmail.com&siguiente=%2Fsuscripcion%3Fplan%3D${PLAN}`)
  })
})
