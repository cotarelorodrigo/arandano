import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { Client } from 'pg'
import { urlOwner, urlApp } from '@/test/postgres-efimero'
import { crearTenant } from '@/test/datos'
import { ErrorDeArca, type PuertoArca } from '@/lib/facturacion/puerto'

/**
 * Las tres actions de /facturacion, contra la base de verdad.
 *
 * Lo mockeado es la frontera, y nada más:
 * - `exigirDuenio`: acá se prueba que cada action LA LLAMA antes de tocar nada
 *   y que usa el tenant que ella devuelve. Que `exigirDuenio` rechace de verdad
 *   a un empleado con una sesión real ya lo prueban lib/auth/sesion.test.ts y
 *   app/(app)/usuarios/acciones.test.ts; repetir el login entero acá no
 *   agregaría una segunda prueba de eso, sólo una copia.
 * - `puertoArca`: ningún test del gate habla con ARCA.
 * - `next/cache`: `revalidatePath` explota fuera de un request de Next.
 */
const estado = vi.hoisted(() => ({
  tenantId: '',
  rechazar: false,
  arca: null as PuertoArca | null,
  env: {} as Record<string, string | undefined>,
  // Exento por default (acceso_hasta NULL): tiene todo sin consultar el plan.
  // Los casos de funciones por plan lo pasan a un local de Básico.
  accesoHasta: null as Date | null,
  planId: null as string | null,
}))

vi.mock('@/lib/auth/sesion', () => ({
  exigirDuenio: async () => {
    if (estado.rechazar) throw new Error('FORBIDDEN')
    return {
      tenant: { id: estado.tenantId, accesoHasta: estado.accesoHasta, planId: estado.planId },
      usuario: { rol: 'DUENO' },
    }
  },
}))
vi.mock('@/lib/facturacion/arca', () => ({ puertoArca: () => estado.arca }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

let guardar: typeof import('./acciones').guardar
let yaDelegue: typeof import('./acciones').yaDelegue
let verificar: typeof import('./acciones').verificar
let configuracionFiscal: typeof import('@/lib/facturacion/configuracion').configuracionFiscal

// Propio del test: acciones.ts es 'use server' y sólo exporta funciones async.
const INICIAL = { error: null, aviso: null }
const CUIT = '20222222223'

let owner: Client
let local: string
let ajeno: string
let planBasico: string
let planNegocio: string
let planProfesional: string

function formulario(campos: Record<string, string>): FormData {
  const f = new FormData()
  for (const [k, v] of Object.entries(campos)) f.set(k, v)
  return f
}

const arcaQueResponde: PuertoArca = { ultimoAutorizado: async () => 0 }
const arcaQueNoAutoriza: PuertoArca = {
  ultimoAutorizado: async () => {
    throw new ErrorDeArca('NO_AUTORIZADO', 'simulado')
  },
}

beforeAll(async () => {
  process.env.DATABASE_URL = urlApp()
  ;({ guardar, yaDelegue, verificar } = await import('./acciones'))
  ;({ configuracionFiscal } = await import('@/lib/facturacion/configuracion'))
  owner = new Client({ connectionString: urlOwner() })
  await owner.connect()
  local = await crearTenant(owner, 'fact-acciones')
  ajeno = await crearTenant(owner, 'fact-acciones-ajeno')
  const { rows } = await owner.query('SELECT clave, id FROM planes_comerciales')
  const planes = Object.fromEntries(rows.map((r) => [r.clave, r.id]))
  planBasico = planes.BASICO
  planNegocio = planes.NEGOCIO
  planProfesional = planes.PROFESIONAL
})

beforeEach(async () => {
  estado.tenantId = local
  estado.rechazar = false
  estado.arca = arcaQueResponde
  estado.accesoHasta = null
  estado.planId = null
  await owner.query(`DELETE FROM configuraciones_fiscales WHERE tenant_id = ANY($1)`, [[local, ajeno]])
})

afterAll(async () => {
  await owner.query(`DELETE FROM configuraciones_fiscales WHERE tenant_id = ANY($1)`, [[local, ajeno]])
  await owner.query(`DELETE FROM tenants WHERE id = ANY($1)`, [[local, ajeno]])
  await owner.end()
})

const DATOS = { cuit: '20-22222222-3', condicion: 'MONOTRIBUTO', puntoDeVenta: '5' }

describe('guardar', () => {
  it('guarda los datos del local de la sesión', async () => {
    const r = await guardar(INICIAL, formulario(DATOS))
    expect(r.error).toBeNull()
    expect(r.aviso).toMatch(/guardad/i)
    expect(await configuracionFiscal(local)).toMatchObject({ cuit: CUIT, puntoDeVenta: 5 })
  })

  it('ignora un tenantId que venga en el formulario: el local es el de la sesión', async () => {
    await guardar(INICIAL, formulario({ ...DATOS, tenantId: ajeno }))
    expect(await configuracionFiscal(ajeno)).toBeNull()
    expect((await configuracionFiscal(local))?.cuit).toBe(CUIT)
  })

  it('quien no es dueño no guarda nada', async () => {
    estado.rechazar = true
    await expect(guardar(INICIAL, formulario(DATOS))).rejects.toThrow('FORBIDDEN')
    expect(await configuracionFiscal(local)).toBeNull()
  })

  it('un dato inválido vuelve como error legible, no como excepción', async () => {
    const r = await guardar(INICIAL, formulario({ ...DATOS, cuit: '123' }))
    expect(r.error).toMatch(/CUIT/)
    expect(r.aviso).toBeNull()
  })

  it('una condición fiscal que no existe se rechaza sin guardar', async () => {
    const r = await guardar(INICIAL, formulario({ ...DATOS, condicion: 'CUALQUIERA' }))
    expect(r.error).toMatch(/condición/i)
    expect(await configuracionFiscal(local)).toBeNull()
  })

  it('un responsable inscripto que contesta "No" a Factura A común no se guarda', async () => {
    const r = await guardar(
      INICIAL,
      formulario({ ...DATOS, condicion: 'RESPONSABLE_INSCRIPTO', alicuotaPorDefecto: '21', facturaA: 'no' }),
    )
    expect(r.error).toMatch(/Factura M/)
    expect(await configuracionFiscal(local)).toBeNull()
  })

  it('un responsable inscripto con Factura A común y alícuota se guarda', async () => {
    const r = await guardar(
      INICIAL,
      formulario({ ...DATOS, condicion: 'RESPONSABLE_INSCRIPTO', alicuotaPorDefecto: '10.5', facturaA: 'si' }),
    )
    expect(r.error).toBeNull()
    expect(await configuracionFiscal(local)).toMatchObject({ alicuotaPorDefecto: '10.5' })
  })

  it('con la facturación apagada no se guarda nada', async () => {
    estado.arca = null
    const r = await guardar(INICIAL, formulario(DATOS))
    expect(r.error).toMatch(/no está disponible/)
    expect(await configuracionFiscal(local)).toBeNull()
  })
})

describe('yaDelegue', () => {
  it('deja el aviso para Arándano', async () => {
    await guardar(INICIAL, formulario(DATOS))
    const r = await yaDelegue()
    expect(r.error).toBeNull()
    expect((await configuracionFiscal(local))?.delegacionAvisadaEn).toBeInstanceOf(Date)
  })

  it('sin datos cargados, lo dice', async () => {
    const r = await yaDelegue()
    expect(r.error).toMatch(/datos fiscales/)
  })

  it('quien no es dueño no avisa nada', async () => {
    await guardar(INICIAL, formulario(DATOS))
    estado.rechazar = true
    await expect(yaDelegue()).rejects.toThrow('FORBIDDEN')
    expect((await configuracionFiscal(local))?.delegacionAvisadaEn).toBeNull()
  })
})

describe('verificar', () => {
  it('cuando ARCA contesta, queda verificada', async () => {
    await guardar(INICIAL, formulario(DATOS))
    const r = await verificar()
    expect(r.error).toBeNull()
    expect(r.aviso).toMatch(/verificad/i)
    expect((await configuracionFiscal(local))?.estado).toBe('VERIFICADA')
  })

  it('cuando ARCA no nos autoriza, devuelve el mensaje como error', async () => {
    await guardar(INICIAL, formulario(DATOS))
    estado.arca = arcaQueNoAutoriza
    const r = await verificar()
    expect(r.error).toMatch(/Falta que delegues/)
    expect((await configuracionFiscal(local))?.estado).toBe('SIN_VERIFICAR')
  })

  it('quien no es dueño no verifica', async () => {
    await guardar(INICIAL, formulario(DATOS))
    estado.rechazar = true
    await expect(verificar()).rejects.toThrow('FORBIDDEN')
    expect((await configuracionFiscal(local))?.estado).toBe('SIN_VERIFICAR')
  })

  it('con la facturación apagada, lo dice', async () => {
    await guardar(INICIAL, formulario(DATOS))
    estado.arca = null
    const r = await verificar()
    expect(r.error).toMatch(/no está disponible/)
  })
})

/**
 * Funciones por plan (Task 5): ARCA es desde Negocio. Un local de Básico ve
 * su configuración pero no puede iniciarla ni cambiarla — y eso lo corta cada
 * action, porque la pantalla de sólo lectura no impide un POST. Contra el
 * catálogo real de la base: la fila de Básico dice `arca = 0`.
 */
describe('sin ARCA en el plan', () => {
  function enBasico() {
    estado.accesoHasta = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    estado.planId = planBasico
  }

  it('guardar no inicia la configuración, y dice en qué plan está', async () => {
    enBasico()
    const r = await guardar(INICIAL, formulario(DATOS))
    expect(r.error).toMatch(/Facturar con ARCA va a estar disponible próximamente en el plan Negocio/)
    expect(r.aviso).toBeNull()
    expect(await configuracionFiscal(local)).toBeNull()
  })

  it('guardar no cambia una configuración que ya estaba', async () => {
    await guardar(INICIAL, formulario(DATOS))
    enBasico()
    const r = await guardar(INICIAL, formulario({ ...DATOS, puntoDeVenta: '9' }))
    expect(r.error).toMatch(/disponible próximamente en el plan Negocio/)
    expect((await configuracionFiscal(local))?.puntoDeVenta).toBe(5)
  })

  it('yaDelegue no deja el aviso', async () => {
    await guardar(INICIAL, formulario(DATOS))
    enBasico()
    const r = await yaDelegue()
    expect(r.error).toMatch(/disponible próximamente en el plan Negocio/)
    expect((await configuracionFiscal(local))?.delegacionAvisadaEn).toBeNull()
  })

  it('verificar no le pregunta a ARCA', async () => {
    await guardar(INICIAL, formulario(DATOS))
    enBasico()
    const ultimoAutorizado = vi.fn(async () => 0)
    estado.arca = { ultimoAutorizado }
    const r = await verificar()
    expect(r.error).toMatch(/disponible próximamente en el plan Negocio/)
    expect(ultimoAutorizado).not.toHaveBeenCalled()
    expect((await configuracionFiscal(local))?.estado).toBe('SIN_VERIFICAR')
  })

  // El gate de entorno sigue mandando primero: con la facturación apagada en
  // Arándano, el mensaje es ése, no el del plan.
  it('con la facturación apagada, el aviso es el del entorno', async () => {
    enBasico()
    estado.arca = null
    const r = await guardar(INICIAL, formulario(DATOS))
    expect(r.error).toMatch(/no está disponible en Arándano/)
  })
})

/**
 * ARA-4: ARCA está desde Negocio. El camino entero de la pantalla —guardar,
 * avisar la delegación y verificarla— con el catálogo real de la base y ARCA
 * simulado, para cada plan que la incluye y para la prueba gratis (sin plan).
 */
describe('con ARCA en el plan', () => {
  function enPlan(planId: string | null) {
    estado.accesoHasta = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    estado.planId = planId
  }

  it.each([
    ['Negocio', () => planNegocio],
    ['Profesional', () => planProfesional],
    ['la prueba gratis', () => null],
  ])('%s configura, avisa y verifica', async (_nombre, plan) => {
    enPlan(plan())
    expect(await guardar(INICIAL, formulario(DATOS))).toMatchObject({ error: null })
    expect(await yaDelegue()).toMatchObject({ error: null })
    const ultimoAutorizado = vi.fn(async () => 0)
    estado.arca = { ultimoAutorizado }
    expect(await verificar()).toMatchObject({ error: null })
    expect(ultimoAutorizado).toHaveBeenCalledTimes(1)
    expect((await configuracionFiscal(local))?.estado).toBe('VERIFICADA')
  })

  it('quien configuró en la prueba y paga Negocio sigue facturando sin volver a configurar', async () => {
    enPlan(null)
    await guardar(INICIAL, formulario(DATOS))
    await verificar()
    enPlan(planNegocio)
    expect((await configuracionFiscal(local))?.estado).toBe('VERIFICADA')
    expect(await verificar()).toMatchObject({ error: null })
  })

  it('bajar de Negocio a Básico lo corta sin borrar lo configurado, y volver a Negocio lo devuelve', async () => {
    enPlan(planNegocio)
    await guardar(INICIAL, formulario(DATOS))
    await verificar()
    enPlan(planBasico)
    expect((await verificar()).error).toMatch(/disponible próximamente en el plan Negocio/)
    expect((await configuracionFiscal(local))?.estado).toBe('VERIFICADA')
    enPlan(planNegocio)
    expect(await verificar()).toMatchObject({ error: null })
  })
})
