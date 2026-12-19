import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant } from './datos'
import { ErrorFiscal, type CodigoErrorFiscal } from '@/lib/facturacion/errores'

// Import DINÁMICO de todo lo que arrastre lib/db.ts: ese módulo construye su
// Pool AL IMPORTARSE, leyendo DATABASE_URL, que no está seteada globalmente.
let configuracionFiscal: typeof import('@/lib/facturacion/configuracion').configuracionFiscal
let guardarConfiguracionFiscal: typeof import('@/lib/facturacion/configuracion').guardarConfiguracionFiscal
let avisarDelegacion: typeof import('@/lib/facturacion/configuracion').avisarDelegacion
let puedeFacturar: typeof import('@/lib/facturacion/configuracion').puedeFacturar

let owner: Client
let local: string
let otroLocal: string
let localRi: string
let localVacio: string

// CUIT sintéticos con dígito verificador válido. Ninguno es real.
const CUIT = '20123456786'
const CUIT_RI = '30500000127'

async function codigoDe(promesa: Promise<unknown>): Promise<CodigoErrorFiscal | 'NO_LANZO'> {
  try {
    await promesa
    return 'NO_LANZO'
  } catch (e) {
    if (e instanceof ErrorFiscal) return e.codigo
    throw e
  }
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ configuracionFiscal, guardarConfiguracionFiscal, avisarDelegacion, puedeFacturar } = await import(
    '@/lib/facturacion/configuracion'
  ))
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  local = await crearTenant(owner, 'fiscal-uno')
  otroLocal = await crearTenant(owner, 'fiscal-dos')
  localRi = await crearTenant(owner, 'fiscal-ri')
  localVacio = await crearTenant(owner, 'fiscal-vacio')
})

afterAll(async () => {
  await owner.query(`DELETE FROM configuraciones_fiscales WHERE tenant_id = ANY($1)`, [
    [local, otroLocal, localRi, localVacio],
  ])
  await owner.query(`DELETE FROM tenants WHERE id = ANY($1)`, [
    [local, otroLocal, localRi, localVacio],
  ])
  await owner.end()
})

describe('guardarConfiguracionFiscal', () => {
  it('un local sin configurar devuelve null', async () => {
    expect(await configuracionFiscal(local)).toBeNull()
  })

  it('guarda el CUIT normalizado y nace sin verificar', async () => {
    const c = await guardarConfiguracionFiscal({
      tenantId: local,
      cuit: '20-12345678-6',
      condicion: 'MONOTRIBUTO',
      puntoDeVenta: '3',
    })
    expect(c).toMatchObject({
      cuit: CUIT,
      condicion: 'MONOTRIBUTO',
      puntoDeVenta: 3,
      alicuotaPorDefecto: null,
      estado: 'SIN_VERIFICAR',
      verificadaEn: null,
      delegacionAvisadaEn: null,
      ultimoError: null,
    })
    expect(await configuracionFiscal(local)).toMatchObject({ cuit: CUIT, puntoDeVenta: 3 })
  })

  it.each(['0', 'abc', '100000', '', '3.5', '-1'])('rechaza el punto de venta "%s"', async (pv) => {
    expect(
      await codigoDe(
        guardarConfiguracionFiscal({ tenantId: local, cuit: CUIT, condicion: 'MONOTRIBUTO', puntoDeVenta: pv }),
      ),
    ).toBe('PUNTO_DE_VENTA_INVALIDO')
  })

  it('rechaza un CUIT inválido', async () => {
    expect(
      await codigoDe(
        guardarConfiguracionFiscal({ tenantId: local, cuit: '20123456785', condicion: 'MONOTRIBUTO', puntoDeVenta: '3' }),
      ),
    ).toBe('CUIT_INVALIDO')
  })

  it('un monotributista con alícuota: se ignora y queda null', async () => {
    const c = await guardarConfiguracionFiscal({
      tenantId: local,
      cuit: CUIT,
      condicion: 'MONOTRIBUTO',
      puntoDeVenta: '3',
      alicuotaPorDefecto: '21',
    })
    expect(c.alicuotaPorDefecto).toBeNull()
  })
})

describe('responsable inscripto', () => {
  const ri = { cuit: CUIT_RI, condicion: 'RESPONSABLE_INSCRIPTO' as const, puntoDeVenta: '1' }

  it('sin alícuota por defecto se rechaza', async () => {
    expect(
      await codigoDe(guardarConfiguracionFiscal({ tenantId: localRi, ...ri, soloFacturaOrdinaria: true })),
    ).toBe('ALICUOTA_INVALIDA')
  })

  it.each(['22', 'abc', '-21'])('la alícuota "%s" no existe y se rechaza', async (a) => {
    expect(
      await codigoDe(
        guardarConfiguracionFiscal({ tenantId: localRi, ...ri, alicuotaPorDefecto: a, soloFacturaOrdinaria: true }),
      ),
    ).toBe('ALICUOTA_INVALIDA')
  })

  it('si emite Factura M o A con leyenda no se guarda nada', async () => {
    expect(
      await codigoDe(
        guardarConfiguracionFiscal({ tenantId: localRi, ...ri, alicuotaPorDefecto: '21', soloFacturaOrdinaria: false }),
      ),
    ).toBe('FAMILIA_NO_SOPORTADA')
    expect(await configuracionFiscal(localRi)).toBeNull()
  })

  it('sin contestar la pregunta de Factura A tampoco se guarda', async () => {
    expect(
      await codigoDe(guardarConfiguracionFiscal({ tenantId: localRi, ...ri, alicuotaPorDefecto: '21' })),
    ).toBe('FAMILIA_NO_SOPORTADA')
  })

  it('con alícuota y Factura A común, guarda', async () => {
    const c = await guardarConfiguracionFiscal({
      tenantId: localRi,
      ...ri,
      alicuotaPorDefecto: '10.5',
      soloFacturaOrdinaria: true,
    })
    expect(c).toMatchObject({ condicion: 'RESPONSABLE_INSCRIPTO', alicuotaPorDefecto: '10.5' })
  })
})

describe('un CUIT, un local', () => {
  it('otro local no puede cargar un CUIT que ya está en uso, y el mensaje no dice de quién es', async () => {
    try {
      await guardarConfiguracionFiscal({
        tenantId: otroLocal,
        cuit: CUIT,
        condicion: 'MONOTRIBUTO',
        puntoDeVenta: '1',
      })
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(ErrorFiscal)
      expect((e as ErrorFiscal).codigo).toBe('CUIT_EN_USO')
      expect((e as ErrorFiscal).message).not.toContain('fiscal-uno')
    }
    expect(await configuracionFiscal(otroLocal)).toBeNull()
  })

  it('un local no ve la configuración de otro', async () => {
    expect(await configuracionFiscal(otroLocal)).toBeNull()
    expect((await configuracionFiscal(local))?.cuit).toBe(CUIT)
  })
})

describe('qué ediciones vuelven a "sin verificar"', () => {
  async function marcarVerificada(tenantId: string) {
    await owner.query(
      `UPDATE configuraciones_fiscales
          SET estado = 'VERIFICADA', verificada_en = now(), delegacion_avisada_en = now(),
            delegacion_aceptada_en = now()
        WHERE tenant_id = $1`,
      [tenantId],
    )
  }

  it('cambiar sólo la alícuota conserva la verificación', async () => {
    await marcarVerificada(localRi)
    const c = await guardarConfiguracionFiscal({
      tenantId: localRi,
      cuit: CUIT_RI,
      condicion: 'RESPONSABLE_INSCRIPTO',
      puntoDeVenta: '1',
      alicuotaPorDefecto: '21',
      soloFacturaOrdinaria: true,
    })
    expect(c.estado).toBe('VERIFICADA')
    expect(c.verificadaEn).not.toBeNull()
    expect(c.alicuotaPorDefecto).toBe('21')
  })

  it('cambiar el punto de venta la pierde', async () => {
    await marcarVerificada(local)
    const c = await guardarConfiguracionFiscal({
      tenantId: local,
      cuit: CUIT,
      condicion: 'MONOTRIBUTO',
      puntoDeVenta: '4',
    })
    expect(c).toMatchObject({
      estado: 'SIN_VERIFICAR',
      verificadaEn: null,
      delegacionAvisadaEn: null,
      puntoDeVenta: 4,
    })
  })

  it('cambiar el CUIT la pierde', async () => {
    await marcarVerificada(local)
    const c = await guardarConfiguracionFiscal({
      tenantId: local,
      cuit: '27000000014',
      condicion: 'MONOTRIBUTO',
      puntoDeVenta: '4',
    })
    expect(c).toMatchObject({
      estado: 'SIN_VERIFICAR',
      verificadaEn: null,
      cuit: '27000000014',
      delegacionAceptadaEn: null,
    })
  })

  it('cambiar el CUIT borra la confirmación de Arándano; cambiar sólo el punto de venta no', async () => {
    // Arranca de un CUIT conocido: los casos de arriba dejan el que quedó.
    await guardarConfiguracionFiscal({ tenantId: local, cuit: CUIT, condicion: 'MONOTRIBUTO', puntoDeVenta: '4' })
    await marcarVerificada(local)
    const sinCuit = await guardarConfiguracionFiscal({
      tenantId: local,
      cuit: CUIT,
      condicion: 'MONOTRIBUTO',
      puntoDeVenta: '5',
    })
    expect(sinCuit.delegacionAceptadaEn).toBeInstanceOf(Date)
    const conCuit = await guardarConfiguracionFiscal({
      tenantId: local,
      cuit: '27000000014',
      condicion: 'MONOTRIBUTO',
      puntoDeVenta: '5',
    })
    expect(conCuit.delegacionAceptadaEn).toBeNull()
  })
})

describe('avisarDelegacion', () => {
  it('deja la fecha del aviso', async () => {
    await avisarDelegacion(local)
    expect((await configuracionFiscal(local))?.delegacionAvisadaEn).toBeInstanceOf(Date)
  })

  // Hallazgo de la review final: el dueño toca Verificar antes de delegar y
  // queda guardado "Falta que delegues…". Delega, toca "Ya delegué", y la
  // pantalla le seguía mostrando ese error en rojo al lado de "recibimos tu
  // aviso", en cada recarga, durante toda la espera.
  it('borra el error de una verificación anterior: ya no dice la verdad', async () => {
    await owner.query(
      `UPDATE configuraciones_fiscales SET ultimo_error = 'Falta que delegues el servicio.' WHERE tenant_id = $1`,
      [local],
    )
    await avisarDelegacion(local)
    expect((await configuracionFiscal(local))?.ultimoError).toBeNull()
  })

  it('sin configuración, no hay nada que avisar', async () => {
    expect(await codigoDe(avisarDelegacion(localVacio))).toBe('SIN_CONFIGURAR')
  })
})

describe('puedeFacturar', () => {
  const base = {
    cuit: CUIT,
    condicion: 'MONOTRIBUTO',
    puntoDeVenta: 1,
    alicuotaPorDefecto: null,
    estado: 'VERIFICADA',
    delegacionAvisadaEn: null,
    delegacionAceptadaEn: new Date(),
    verificadaEn: new Date(),
    ultimoError: null,
  } as const

  it('sólo con las dos cosas: verificada y confirmada por Arándano', () => {
    expect(puedeFacturar(null)).toBe(false)
    expect(puedeFacturar({ ...base, estado: 'SIN_VERIFICAR' })).toBe(false)
    expect(puedeFacturar({ ...base, delegacionAceptadaEn: null })).toBe(false)
    expect(puedeFacturar(base)).toBe(true)
  })
})
