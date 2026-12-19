import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from './postgres-efimero'
import { crearTenant } from './datos'
import { ErrorFiscal } from '@/lib/facturacion/errores'
import { ErrorDeArca, type FallaDeArca, type PuertoArca } from '@/lib/facturacion/puerto'

let configuracionFiscal: typeof import('@/lib/facturacion/configuracion').configuracionFiscal
let guardarConfiguracionFiscal: typeof import('@/lib/facturacion/configuracion').guardarConfiguracionFiscal
let avisarDelegacion: typeof import('@/lib/facturacion/configuracion').avisarDelegacion
let verificarDelegacion: typeof import('@/lib/facturacion/verificar').verificarDelegacion

let owner: Client
let mono: string
let ri: string
let vacio: string

const CUIT_MONO = '20111111112'
const CUIT_RI = '30700000016'

type Pedido = Parameters<PuertoArca['ultimoAutorizado']>[0]

/** Un ARCA de mentira: responde un número o falla como se le diga, y anota qué
 *  le pidieron. Es un doble del PUERTO propio, no de `facturas`. */
function arcaQue(responde: number | FallaDeArca): PuertoArca & { pedidos: Pedido[] } {
  const pedidos: Pedido[] = []
  return {
    pedidos,
    async ultimoAutorizado(e) {
      pedidos.push(e)
      if (typeof responde === 'number') return responde
      throw new ErrorDeArca(responde, `falla simulada: ${responde}`)
    },
  }
}

async function aceptar(tenantId: string) {
  await owner.query(
    `UPDATE configuraciones_fiscales SET delegacion_aceptada_en = now() WHERE tenant_id = $1`,
    [tenantId],
  )
}

async function marcarVerificada(tenantId: string) {
  await owner.query(
    `UPDATE configuraciones_fiscales
        SET estado = 'VERIFICADA', verificada_en = now(), ultimo_error = NULL
      WHERE tenant_id = $1`,
    [tenantId],
  )
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ configuracionFiscal, guardarConfiguracionFiscal, avisarDelegacion } = await import(
    '@/lib/facturacion/configuracion'
  ))
  ;({ verificarDelegacion } = await import('@/lib/facturacion/verificar'))
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  mono = await crearTenant(owner, 'verif-mono')
  ri = await crearTenant(owner, 'verif-ri')
  vacio = await crearTenant(owner, 'verif-vacio')
  await guardarConfiguracionFiscal({
    tenantId: ri,
    cuit: CUIT_RI,
    condicion: 'RESPONSABLE_INSCRIPTO',
    puntoDeVenta: '2',
    alicuotaPorDefecto: '21',
    soloFacturaOrdinaria: true,
  })
})

beforeEach(async () => {
  // Cada caso arranca de la misma fila: sin verificar, sin aviso, sin error.
  await owner.query(`DELETE FROM configuraciones_fiscales WHERE tenant_id = $1`, [mono])
  await guardarConfiguracionFiscal({
    tenantId: mono,
    cuit: CUIT_MONO,
    condicion: 'MONOTRIBUTO',
    puntoDeVenta: '7',
  })
})

afterAll(async () => {
  await owner.query(`DELETE FROM configuraciones_fiscales WHERE tenant_id = ANY($1)`, [[mono, ri, vacio]])
  await owner.query(`DELETE FROM tenants WHERE id = ANY($1)`, [[mono, ri, vacio]])
  await owner.end()
})

describe('verificarDelegacion: ARCA responde', () => {
  it('queda verificada, con fecha', async () => {
    await aceptar(mono)
    const r = await verificarDelegacion({ tenantId: mono, arca: arcaQue(0) })
    expect(r).toEqual({ estado: 'VERIFICADA' })
    expect(await configuracionFiscal(mono)).toMatchObject({ estado: 'VERIFICADA', ultimoError: null })
    expect((await configuracionFiscal(mono))?.verificadaEn).toBeInstanceOf(Date)
  })

  // Hallazgo de la review final: sin esto, un local verificado que más
  // adelante revoca la delegación leía "Ya recibimos tu aviso, falta Arándano"
  // —mentira: el que tiene que volver a delegar es él— y reaparecía primero en
  // `npm run delegaciones` con la fecha del aviso viejo.
  it('al verificar se da por cumplido el aviso "Ya delegué"', async () => {
    await aceptar(mono)
    await avisarDelegacion(mono)
    await verificarDelegacion({ tenantId: mono, arca: arcaQue(0) })
    expect((await configuracionFiscal(mono))?.delegacionAvisadaEn).toBeNull()
    const r = await verificarDelegacion({ tenantId: mono, arca: arcaQue('NO_AUTORIZADO') })
    expect(r.estado === 'SIN_VERIFICAR' && r.mensaje).toMatch(/Falta que delegues/)
  })

  it('ARCA contesta pero Arándano no confirmó: queda sin verificar y en la lista de Arándano', async () => {
    const r = await verificarDelegacion({ tenantId: mono, arca: arcaQue(0) })
    expect(r).toMatchObject({ estado: 'SIN_VERIFICAR', codigo: 'CONFIRMACION_FALTA' })
    const c = await configuracionFiscal(mono)
    expect(c).toMatchObject({ estado: 'SIN_VERIFICAR', verificadaEn: null, delegacionAceptadaEn: null })
    expect(c?.ultimoError).toBe(r.estado === 'SIN_VERIFICAR' ? r.mensaje : null)
    expect(c?.ultimoError).toMatch(/Arándano confirme/)
    // Aparece en `npm run delegaciones` aunque el dueño no haya tocado "Ya delegué".
    expect(c?.delegacionAvisadaEn).toBeInstanceOf(Date)
  })

  it('el aviso que ya tenía no se pisa al faltar la confirmación', async () => {
    await avisarDelegacion(mono)
    const antes = (await configuracionFiscal(mono))?.delegacionAvisadaEn
    await verificarDelegacion({ tenantId: mono, arca: arcaQue(0) })
    expect((await configuracionFiscal(mono))?.delegacionAvisadaEn).toEqual(antes)
  })

  it('ARCA contesta y Arándano confirmó: verificada', async () => {
    await aceptar(mono)
    expect(await verificarDelegacion({ tenantId: mono, arca: arcaQue(0) })).toEqual({ estado: 'VERIFICADA' })
    expect(await configuracionFiscal(mono)).toMatchObject({ estado: 'VERIFICADA', ultimoError: null })
  })

  it('le pregunta a ARCA por el CUIT y el punto de venta GUARDADOS, con Factura C para un monotributista', async () => {
    const arca = arcaQue(12)
    await verificarDelegacion({ tenantId: mono, arca })
    expect(arca.pedidos).toEqual([
      { cuitRepresentado: CUIT_MONO, puntoDeVenta: 7, tipoDeComprobante: 11 },
    ])
  })

  it('para un responsable inscripto pregunta por Factura B', async () => {
    const arca = arcaQue(0)
    await verificarDelegacion({ tenantId: ri, arca })
    expect(arca.pedidos).toEqual([
      { cuitRepresentado: CUIT_RI, puntoDeVenta: 2, tipoDeComprobante: 6 },
    ])
  })
})

describe('verificarDelegacion: ARCA dice que no estamos autorizados', () => {
  it('sin aviso previo: falta que el local delegue', async () => {
    const r = await verificarDelegacion({ tenantId: mono, arca: arcaQue('NO_AUTORIZADO') })
    expect(r).toMatchObject({ estado: 'SIN_VERIFICAR', codigo: 'DELEGACION_FALTA' })
    expect(r.estado === 'SIN_VERIFICAR' && r.mensaje).toMatch(/Falta que delegues/)
    const c = await configuracionFiscal(mono)
    expect(c?.estado).toBe('SIN_VERIFICAR')
    expect(c?.ultimoError).toMatch(/Falta que delegues/)
  })

  it('con el aviso "Ya delegué": falta la parte de Arándano', async () => {
    await avisarDelegacion(mono)
    const r = await verificarDelegacion({ tenantId: mono, arca: arcaQue('NO_AUTORIZADO') })
    expect(r.estado === 'SIN_VERIFICAR' && r.mensaje).toMatch(/Falta que Arándano acepte/)
  })

  it('una delegación revocada saca al local de "verificada"', async () => {
    await marcarVerificada(mono)
    await verificarDelegacion({ tenantId: mono, arca: arcaQue('NO_AUTORIZADO') })
    expect(await configuracionFiscal(mono)).toMatchObject({ estado: 'SIN_VERIFICAR', verificadaEn: null })
  })

})

// Medido contra homologación el 2026-11-30: con el ticket de acceso tomado por
// otro proceso, ARCA contesta un SOAP fault ("El CEE ya posee un TA válido")
// que no es ni "no autorizado" ni "no responde". No dice nada del local, así
// que no puede costarle la verificación ni decirle que no delegó.
describe('verificarDelegacion: ARCA contesta algo que no se sabe clasificar', () => {
  it('no deja verificado, y no le echa la culpa a la delegación', async () => {
    const r = await verificarDelegacion({ tenantId: mono, arca: arcaQue('OTRA') })
    expect(r).toMatchObject({ estado: 'SIN_VERIFICAR', codigo: 'ARCA_NO_RESPONDE' })
    expect(r.estado === 'SIN_VERIFICAR' && r.mensaje).toMatch(/error que no esperábamos/)
    expect(r.estado === 'SIN_VERIFICAR' && r.mensaje).not.toMatch(/deleg/i)
    expect(await configuracionFiscal(mono)).toMatchObject({ estado: 'SIN_VERIFICAR', ultimoError: null })
  })

  it('un local ya verificado sigue verificado', async () => {
    await marcarVerificada(mono)
    await verificarDelegacion({ tenantId: mono, arca: arcaQue('OTRA') })
    expect((await configuracionFiscal(mono))?.estado).toBe('VERIFICADA')
  })
})

describe('verificarDelegacion: ARCA no responde', () => {
  it('no le dice al local que no delegó', async () => {
    const r = await verificarDelegacion({ tenantId: mono, arca: arcaQue('NO_RESPONDE') })
    expect(r).toMatchObject({ estado: 'SIN_VERIFICAR', codigo: 'ARCA_NO_RESPONDE' })
    expect(r.estado === 'SIN_VERIFICAR' && r.mensaje).toMatch(/ARCA no está respondiendo/)
    expect((await configuracionFiscal(mono))?.ultimoError).toBeNull()
  })

  it('un local ya verificado sigue verificado', async () => {
    await marcarVerificada(mono)
    const r = await verificarDelegacion({ tenantId: mono, arca: arcaQue('NO_RESPONDE') })
    expect(r).toMatchObject({ codigo: 'ARCA_NO_RESPONDE' })
    expect((await configuracionFiscal(mono))?.estado).toBe('VERIFICADA')
  })
})

describe('verificarDelegacion: cuándo ni siquiera llama a ARCA', () => {
  it('con la facturación apagada', async () => {
    await expect(verificarDelegacion({ tenantId: mono, arca: null })).rejects.toMatchObject({
      codigo: 'FACTURACION_APAGADA',
    })
  })

  it('sin configuración fiscal', async () => {
    const arca = arcaQue(0)
    const intento = verificarDelegacion({ tenantId: vacio, arca })
    await expect(intento).rejects.toBeInstanceOf(ErrorFiscal)
    await expect(intento).rejects.toMatchObject({ codigo: 'SIN_CONFIGURAR' })
    expect(arca.pedidos).toEqual([])
  })
})
