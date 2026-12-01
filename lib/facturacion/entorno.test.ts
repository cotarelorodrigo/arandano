import { describe, it, expect } from 'vitest'
import { entornoArca } from './entorno'

const PEM_CERT = '-----BEGIN CERTIFICATE-----\nCERTIFICADO-SECRETO\n-----END CERTIFICATE-----'
const PEM_CLAVE = '-----BEGIN RSA PRIVATE KEY-----\nCLAVE-SECRETA\n-----END RSA PRIVATE KEY-----'
const base = {
  ARCA_TAX_ID: '20123456786',
  ARCA_ENVIRONMENT: 'test',
  ARCA_CERTIFICATE_PEM: PEM_CERT,
  ARCA_PRIVATE_KEY_PEM: PEM_CLAVE,
  ARANDANO_STACK: 'dev',
}

describe('entornoArca: falla cerrado', () => {
  it('con las cuatro variables, está habilitada', () => {
    expect(entornoArca(base)).toEqual({
      habilitada: true,
      cuitDeArandano: '20123456786',
      ambiente: 'test',
      certificadoPem: PEM_CERT,
      clavePrivadaPem: PEM_CLAVE,
    })
  })

  it.each(['ARCA_TAX_ID', 'ARCA_ENVIRONMENT', 'ARCA_CERTIFICATE_PEM', 'ARCA_PRIVATE_KEY_PEM'])(
    'sin %s (vacía, en blanco o ausente) está apagada',
    (k) => {
      expect(entornoArca({ ...base, [k]: '' }).habilitada).toBe(false)
      expect(entornoArca({ ...base, [k]: '   ' }).habilitada).toBe(false)
      expect(entornoArca({ ...base, [k]: undefined }).habilitada).toBe(false)
    },
  )

  it('sin nada está apagada', () => {
    expect(entornoArca({}).habilitada).toBe(false)
  })

  it('un ambiente que no es test ni production la apaga', () => {
    expect(entornoArca({ ...base, ARCA_ENVIRONMENT: 'prod' }).habilitada).toBe(false)
  })

  it('un CUIT de Arándano inválido la apaga', () => {
    expect(entornoArca({ ...base, ARCA_TAX_ID: '20123456785' }).habilitada).toBe(false)
  })

  it('acepta el CUIT de Arándano con guiones', () => {
    const e = entornoArca({ ...base, ARCA_TAX_ID: '20-12345678-6' })
    expect(e.habilitada && e.cuitDeArandano).toBe('20123456786')
  })
})

describe('entornoArca: production sólo en el stack prod', () => {
  it.each(['dev', 'stage', 'ensayo', undefined, ''])(
    'production con ARANDANO_STACK=%s se niega, y no en silencio',
    (stack) => {
      expect(() =>
        entornoArca({ ...base, ARCA_ENVIRONMENT: 'production', ARANDANO_STACK: stack }),
      ).toThrow(/producci[oó]n/i)
    },
  )

  it('production en el stack prod está habilitada', () => {
    const e = entornoArca({ ...base, ARCA_ENVIRONMENT: 'production', ARANDANO_STACK: 'prod' })
    expect(e.habilitada && e.ambiente).toBe('production')
  })

  it('test en el stack prod está permitido', () => {
    expect(entornoArca({ ...base, ARANDANO_STACK: 'prod' }).habilitada).toBe(true)
  })
})

describe('entornoArca: los PEM no se filtran', () => {
  it('ni el motivo de apagado ni el error los contienen', () => {
    const apagada = entornoArca({ ...base, ARCA_ENVIRONMENT: 'raro' })
    expect(JSON.stringify(apagada)).not.toContain('SECRET')
    try {
      entornoArca({ ...base, ARCA_ENVIRONMENT: 'production' })
      expect.unreachable()
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('SECRET')
    }
  })
})
