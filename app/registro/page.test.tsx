import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { DIAS_DE_TRIAL } from '@/lib/suscripcion/acceso'

/**
 * La página de /registro: dónde existe, qué planes ofrece y con cuál arranca.
 * El contrato de las actions lo prueba acciones.test.ts contra la base.
 */

const tenantDelRequest = vi.fn()
vi.mock('@/lib/tenant/desde-request', () => ({
  tenantDelRequest: () => tenantDelRequest(),
}))

const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})
vi.mock('next/navigation', () => ({ notFound: () => notFound() }))

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-proto': 'https' }),
}))

// Mismo criterio que app/page.test.tsx: se mockea la lectura de precios y no
// la base, porque lo que la página decide es qué hace con lo que recibe.
const preciosDePlanes = vi.fn()
vi.mock('@/lib/suscripcion/precios', () => ({
  preciosDePlanes: (ahora: Date) => preciosDePlanes(ahora),
}))

const incluyeDePlanes = vi.fn()
vi.mock('@/lib/planes/para-precios', () => ({
  incluyeDePlanes: (ahora: Date) => incluyeDePlanes(ahora),
}))
const BOT = { texto: 'Bot de WhatsApp', proximamente: false }
const ARCA = { texto: 'Facturación ARCA', proximamente: true }

// acciones.ts es 'use server' y bajo vitest no hay servidor de Next.
vi.mock('./acciones', () => ({
  registrarse: vi.fn(),
  reenviarConfirmacion: vi.fn(),
  comprobarSubdominio: vi.fn(),
}))

const ID_PROFESIONAL = '33333333-3333-4333-8333-333333333333'
const PRECIOS = [
  { planId: '11111111-1111-4111-8111-111111111111', clave: 'BASICO', nombre: 'Básico', vigente: 24900, proximo: null },
  { planId: '22222222-2222-4222-8222-222222222222', clave: 'NEGOCIO', nombre: 'Negocio', vigente: 44900, proximo: null },
  { planId: ID_PROFESIONAL, clave: 'PROFESIONAL', nombre: 'Profesional', vigente: 89900, proximo: null },
]

async function render(plan?: string) {
  const { default: Registro } = await import('./page')
  return renderToStaticMarkup(await Registro({ searchParams: Promise.resolve(plan ? { plan } : {}) }))
}

const texto = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

/** El atributo aria-checked del botón de un plan. */
function planMarcado(html: string, id: string): string | undefined {
  const boton = html.match(new RegExp(`<button[^>]*data-plan="${id}"[^>]*>`))?.[0] ?? ''
  return boton.match(/aria-checked="(\w+)"/)?.[1]
}

/** El aria-checked de la opción "Probar N días gratis". */
function pruebaMarcada(html: string): string | undefined {
  const i = html.indexOf(`Probar ${DIAS_DE_TRIAL} días gratis`)
  const inicio = html.lastIndexOf('<button', i)
  return html.slice(inicio, i).match(/aria-checked="(\w+)"/)?.[1]
}

describe('/registro', () => {
  beforeEach(() => {
    vi.resetModules()
    tenantDelRequest.mockReset()
    notFound.mockClear()
    preciosDePlanes.mockReset()
    preciosDePlanes.mockResolvedValue(PRECIOS)
    incluyeDePlanes.mockReset()
    incluyeDePlanes.mockResolvedValue({ BASICO: [], NEGOCIO: [BOT, ARCA], PROFESIONAL: [ARCA] })
    process.env.DOMINIO_BASE = 'arandano.app'
  })

  it('404 en el host de un local: un negocio nuevo no nace adentro de otro', async () => {
    tenantDelRequest.mockResolvedValue({
      tipo: 'tenant',
      subdominio: 'flor',
      tenant: { id: 'x', nombre: 'Flor', estado: 'TRIAL', accesoHasta: null, planId: null, acceso: 'normal' },
    })
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(preciosDePlanes).not.toHaveBeenCalled()
  })

  it.each([
    [{ tipo: 'ajeno' }],
    [{ tipo: 'inexistente', subdominio: 'nadie' }],
    [{ tipo: 'reservado', subdominio: 'admin' }],
  ])('404 fuera del ápex: %o', async (resolucion) => {
    tenantDelRequest.mockResolvedValue(resolucion)
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
  })

  // scripts/smoke.sh decide que /registro sirve el formulario buscando este
  // campo: si se renombra, el smoke del deploy tiene que cambiar con él.
  it('cumple lo que el smoke test del deploy le exige a /registro', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    expect(await render()).toContain('name="nombreNegocio"')
    const smoke = readFileSync(path.join(process.cwd(), 'scripts/smoke.sh'), 'utf8')
    expect(smoke).toContain(`grep -q 'name="nombreNegocio"'`)
    expect(smoke).toMatch(/^\s+caso_registro_en_apex \\$/m)
    expect(smoke).toMatch(/^\s+caso_registro_no_existe_en_tenant \\$/m)
  })

  it('en el ápex muestra el formulario con los campos del spec', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const html = await render()
    const t = texto(html)
    for (const rotulo of [
      `Probá Arándano ${DIAS_DE_TRIAL} días gratis`,
      'Nombre del negocio',
      'Tu dirección',
      'Rubro',
      'Celulares / servicio técnico',
      'Otro comercio',
      'Tu nombre',
      'Mail',
      'Contraseña',
      'Cómo querés empezar',
      'Todo lo del plan Profesional, sin tarjeta.',
      'Cuota fija mensual en pesos, IVA incluido.',
      'Crear mi negocio',
    ]) {
      expect(t, rotulo).toContain(rotulo)
    }
    for (const nombre of ['nombreNegocio', 'subdominio', 'rubro', 'duenioNombre', 'email', 'clave', 'planId', 'sitio-web']) {
      expect(html, nombre).toContain(`name="${nombre}"`)
    }
    // El dominio de este entorno, no un arandano.app escrito en el marcado.
    expect(t).toContain('.arandano.app')
    // La contraseña arranca oculta y con el mínimo de Better Auth.
    const clave = html.match(/<input[^>]*name="clave"[^>]*>/)?.[0] ?? ''
    expect(clave).toContain('type="password"')
    expect(clave).toContain('minLength="8"')
    expect(html).toContain('placeholder="Mínimo 8 caracteres"')
  })

  it('los precios salen de la base, formateados como en la landing', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const t = texto(await render())
    expect(t).toContain('$ 24.900')
    expect(t).toContain('$ 44.900')
    expect(t).toContain('$ 89.900')
    expect(t).not.toContain('79.900') // el ejemplo de Juice
  })

  it('el recomendado es Negocio, y nadie es "el más elegido"', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const html = await render()
    const conInsignia = PRECIOS.filter((p) => {
      const boton = html.match(new RegExp(`<button[^>]*data-plan="${p.planId}"[\\s\\S]*?</button>`))?.[0] ?? ''
      return boton.includes('Recomendado')
    })
    expect(conInsignia.map((p) => p.clave)).toEqual(['NEGOCIO'])
    expect(texto(html)).not.toMatch(/más elegido/i)
  })

  it('ARCA dice "Próximamente" en Negocio y en Profesional, y nada más lleva la marca', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const html = await render()
    const marcas = PRECIOS.map((p) => {
      const boton = html.match(new RegExp(`<button[^>]*data-plan="${p.planId}"[\\s\\S]*?</button>`))?.[0] ?? ''
      return texto(boton).match(/\S+ \S+ Próximamente/g) ?? []
    })
    expect(marcas).toEqual([[], ['Facturación ARCA Próximamente'], ['Facturación ARCA Próximamente']])
    expect(texto(html).match(/Próximamente/g)).toHaveLength(2)
    expect(texto(html)).not.toMatch(/ARCA(?! Próximamente)/)
  })

  it('si el catálogo no se puede leer, los planes salen igual, sin nombrar ARCA', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    incluyeDePlanes.mockRejectedValue(new Error('la base no responde'))
    const { log } = await import('@/lib/observabilidad/log')
    const error = vi.spyOn(log, 'error').mockImplementation(() => {})
    const t = texto(await render())
    expect(t).toContain('$ 44.900')
    expect(t).not.toContain('ARCA')
    expect(error).toHaveBeenCalled()
  })

  it('sin ?plan arranca en la prueba gratis', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const html = await render()
    expect(pruebaMarcada(html)).toBe('true')
    expect(planMarcado(html, ID_PROFESIONAL)).toBe('false')
    expect(html).toMatch(/<input type="hidden" name="planId" value=""/)
  })

  it('?plan=<id> de un plan ofrecido lo preselecciona', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const html = await render(PRECIOS[1].planId)
    expect(pruebaMarcada(html)).toBe('false')
    expect(planMarcado(html, PRECIOS[1].planId)).toBe('true')
    expect(planMarcado(html, ID_PROFESIONAL)).toBe('false')
    expect(html).toContain(`name="planId" value="${PRECIOS[1].planId}"`)
  })

  it('?plan= que no es un plan ofrecido (apagado, inventado) se ignora', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    const html = await render('44444444-4444-4444-8444-444444444444')
    expect(pruebaMarcada(html)).toBe('true')
    expect(html).toMatch(/name="planId" value=""/)
  })

  it('si los precios no se pueden leer, sale igual con la prueba sola', async () => {
    tenantDelRequest.mockResolvedValue({ tipo: 'apex' })
    preciosDePlanes.mockRejectedValue(new Error('la base no responde'))
    const { log } = await import('@/lib/observabilidad/log')
    const error = vi.spyOn(log, 'error').mockImplementation(() => {})
    const html = await render(ID_PROFESIONAL)
    expect(texto(html)).toContain(`Probar ${DIAS_DE_TRIAL} días gratis`)
    expect(texto(html)).not.toContain('Empezar con un plan')
    expect(pruebaMarcada(html)).toBe('true')
    expect(error).toHaveBeenCalled()
  })
})

describe('el marcado y el CSS de Juice declaran lo mismo', () => {
  const css = readFileSync('app/registro/registro.module.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const declaradas = new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]))
  const fuentes = readdirSync('app/registro')
    .filter((archivo) => archivo.endsWith('.tsx') && !archivo.endsWith('.test.tsx'))
    .map((archivo) => readFileSync(path.join('app/registro', archivo), 'utf8'))
    .join('\n')

  // Bajo vitest el CSS Module es un proxy que contesta cualquier nombre: un
  // typo en c('auth-tittle') pasaría en verde y saldría sin estilo. Mismo
  // chequeo que app/sitio/landing.test.tsx.
  it('cada clase que pide el marcado existe en registro.module.css', () => {
    const pedidas = new Set<string>()
    for (const [, argumento] of fuentes.matchAll(/\bc\(([^)]*)\)/g)) {
      const sinInterpolar = argumento.replace(/\$\{[^}]*\}/g, ' ')
      for (const [, a, b, d] of sinInterpolar.matchAll(/'([^']*)'|`([^`]*)`|"([^"]*)"/g)) {
        for (const parte of (a ?? b ?? d).split(/\s+/)) if (parte) pedidas.add(parte)
      }
    }
    // Las de estado que entran por interpolación.
    for (const estado of ['is-active', 'is-selected', 'is-visible', 'is-error', 'is-checking', 'is-available', 'is-taken']) {
      pedidas.add(estado)
    }
    const faltan = [...pedidas].filter((clase) => !declaradas.has(clase))
    expect(faltan).toEqual([])
    expect(pedidas.size).toBeGreaterThan(40)
  })

  it('pinta con la paleta y la cara de la aplicación, sin fuentes de Google', () => {
    const crudo = readFileSync('app/registro/registro.module.css', 'utf8')
    expect(crudo).toContain('--font-display: var(--font-archivo)')
    expect(crudo).toContain('--accent-primary: #4A2AA5')
    expect(fuentes + crudo).not.toMatch(/fonts\.googleapis|fonts\.gstatic|tryjuice\.ai/)
  })
})
