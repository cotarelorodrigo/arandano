import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { CuerpoFacturacion, puedeGuardar, PASOS_DE_DELEGACION } from './cuerpo'
import type { ConfiguracionFiscalDelLocal } from '@/lib/facturacion/configuracion'

// Las actions son 'use server' y arrastran la base: acá sólo importa qué se
// dibuja, así que se reemplazan por funciones vacías.
vi.mock('./acciones', () => ({
  guardar: async () => ({ error: null, aviso: null }),
  yaDelegue: async () => ({ error: null, aviso: null }),
  verificar: async () => ({ error: null, aviso: null }),
}))

const CUIT_DE_ARANDANO = '20123456786'

function config(c: Partial<ConfiguracionFiscalDelLocal> = {}): ConfiguracionFiscalDelLocal {
  return {
    cuit: '20222222223',
    condicion: 'MONOTRIBUTO',
    puntoDeVenta: 5,
    alicuotaPorDefecto: null,
    estado: 'SIN_VERIFICAR',
    delegacionAvisadaEn: null,
    verificadaEn: null,
    ultimoError: null,
    ...c,
  }
}

function html(props: Partial<Parameters<typeof CuerpoFacturacion>[0]> = {}) {
  return renderToStaticMarkup(
    <CuerpoFacturacion
      disponible
      configuracion={null}
      cuitDeArandano={CUIT_DE_ARANDANO}
      enHomologacion={false}
      arcaEnElPlan
      planConArca={null}
      {...props}
    />,
  )
}

describe('con la facturación apagada', () => {
  it('dice que no está disponible y no dibuja ni un campo ni un paso', () => {
    const h = html({ disponible: false, cuitDeArandano: null, configuracion: config() })
    expect(h).toContain('La facturación electrónica todavía no está disponible en Arándano.')
    expect(h).not.toContain('<input')
    expect(h).not.toContain('<button')
    expect(h).not.toContain('Administrador de Relaciones')
  })
})

describe('un local sin configurar', () => {
  it('ve el formulario y el chip "Sin configurar", pero no los pasos de la delegación', () => {
    const h = html()
    expect(h).toContain('Sin configurar')
    expect(h).toContain('name="cuit"')
    expect(h).toContain('name="puntoDeVenta"')
    expect(h).not.toContain('Administrador de Relaciones')
    expect(h).not.toContain('Ya delegué')
  })

  it('no trae ninguna condición fiscal elegida: se pregunta, no se infiere', () => {
    const h = html()
    expect(h).toContain('name="condicion" value=""')
  })
})

describe('un local configurado y sin verificar', () => {
  it('ve los cinco pasos, con el CUIT de Arándano escrito con guiones', () => {
    const h = html({ configuracion: config() })
    expect(h).toContain('Sin verificar')
    expect(PASOS_DE_DELEGACION).toHaveLength(5)
    expect(h.match(/<li/g)).toHaveLength(5)
    expect(h).toContain('20-12345678-6')
    expect(h).toContain('Administrador de Relaciones')
    expect(h).toContain('Ya delegué')
    expect(h).toContain('Verificar')
  })

  it('trae sus datos cargados en el formulario', () => {
    const h = html({ configuracion: config() })
    expect(h).toContain('value="20-22222222-3"')
    expect(h).toContain('name="condicion" value="MONOTRIBUTO"')
  })

  it('muestra el último error de la verificación', () => {
    const h = html({ configuracion: config({ ultimoError: 'Falta que delegues el servicio.' }) })
    expect(h).toContain('Falta que delegues el servicio.')
  })

  it('aclara qué tipo de punto de venta sirve', () => {
    const h = html({ configuracion: config() })
    expect(h).toContain('Web Services')
    expect(h).toContain('Comprobantes en línea')
  })

  it('en homologación avisa que no se delega: se autoriza en WSASS', () => {
    expect(html({ configuracion: config(), enHomologacion: true })).toContain('WSASS')
    expect(html({ configuracion: config(), enHomologacion: false })).not.toContain('WSASS')
  })
})

describe('un local verificado', () => {
  it('lo dice, y ya no le pide delegar', () => {
    const h = html({
      configuracion: config({ estado: 'VERIFICADA', verificadaEn: new Date('2026-11-30T15:00:00Z') }),
    })
    expect(h).toContain('Verificada')
    expect(h).not.toContain('Ya delegué')
    // Puede volver a verificar: es como se entera de que algo se rompió.
    expect(h).toContain('Verificar')
  })
})

describe('los campos de responsable inscripto', () => {
  it('un monotributista no ve alícuota ni la pregunta de Factura A', () => {
    const h = html({ configuracion: config() })
    expect(h).not.toContain('name="alicuotaPorDefecto"')
    expect(h).not.toContain('Factura A común')
  })

  it('un responsable inscripto ve las dos, con su alícuota', () => {
    const h = html({
      configuracion: config({ condicion: 'RESPONSABLE_INSCRIPTO', alicuotaPorDefecto: '10.5' }),
    })
    expect(h).toContain('name="alicuotaPorDefecto" value="10.5"')
    expect(h).toContain('Factura A común')
  })
})

// Hallazgo de la review final. Desde React 19 un <form action> resetea sus
// campos NO controlados después de cada envío, también cuando la action
// devuelve un error: el dueño tipeaba un CUIT con un dígito mal y leía "Ese
// CUIT no es válido" arriba de un campo vacío (o, editando, arriba del CUIT
// guardado, que es válido). El repo ya pagó esta lección en /vender, /inventario
// y /login. `renderToStaticMarkup` no puede ver un reset, así que esto se ata
// sobre el fuente: ningún campo del formulario fiscal es no controlado.
describe('el formulario no pierde lo tipeado cuando el guardado rebota', () => {
  it('ningún campo usa defaultValue', async () => {
    const { readFileSync } = await import('node:fs')
    const fuente = readFileSync('app/(app)/facturacion/cuerpo.tsx', 'utf8')
    expect(fuente).not.toMatch(/defaultValue=/)
    expect(fuente).toMatch(/name="cuit"[\s\S]{0,200}value=\{cuit\}/)
    expect(fuente).toMatch(/name="puntoDeVenta"[\s\S]{0,200}value=\{puntoDeVenta\}/)
  })
})

describe('puedeGuardar', () => {
  it('sin condición elegida, no', () => {
    expect(puedeGuardar('', '')).toBe(false)
  })

  it('quien no es responsable inscripto no necesita contestar lo de Factura A', () => {
    expect(puedeGuardar('MONOTRIBUTO', '')).toBe(true)
    expect(puedeGuardar('EXENTO', '')).toBe(true)
    expect(puedeGuardar('NO_ALCANZADO', '')).toBe(true)
  })

  it('un responsable inscripto sólo con "Sí"', () => {
    expect(puedeGuardar('RESPONSABLE_INSCRIPTO', 'si')).toBe(true)
    expect(puedeGuardar('RESPONSABLE_INSCRIPTO', 'no')).toBe(false)
    expect(puedeGuardar('RESPONSABLE_INSCRIPTO', '')).toBe(false)
  })
})

/**
 * Funciones por plan (Task 5): ARCA apagado en el plan. La configuración se ve
 * pero no se inicia ni se cambia (spec 2026-12-03, decisión 11). Lo que lo
 * hace valer son las actions (acciones.test.ts); esto es lo que el dueño ve.
 */
describe('sin ARCA en el plan', () => {
  it('sin configurar: el bloqueo con el plan que lo tiene, y ningún formulario que iniciar', () => {
    const h = html({ arcaEnElPlan: false, planConArca: 'Profesional' })
    expect(h).toContain('data-bloqueo-de-plan')
    expect(h).toContain('Facturar con ARCA está disponible en el plan Profesional.')
    // La pantalla es sólo del dueño: el link va siempre.
    expect(h).toContain('href="/suscripcion"')
    expect(h).not.toContain('name="cuit"')
    expect(h).not.toContain('<button')
  })

  it('configurado: los datos se ven, en un formulario apagado, sin botones para guardar ni verificar', () => {
    const h = html({ arcaEnElPlan: false, planConArca: 'Profesional', configuracion: config() })
    expect(h).toContain('data-bloqueo-de-plan')
    expect(h).toContain('value="20-22222222-3"')
    expect(h).toMatch(/<fieldset[^>]*disabled/)
    expect(h).not.toContain('>Guardar<')
    expect(h).not.toContain('Ya delegué')
    expect(h).not.toContain('Verificar')
  })

  // Lo hecho se sigue viendo: una delegación ya verificada se muestra, sin el
  // botón que la vuelve a consultar.
  it('con la delegación verificada, se ve que lo está, sin "Verificar"', () => {
    const h = html({ arcaEnElPlan: false, planConArca: 'Profesional', configuracion: config({ estado: 'VERIFICADA' }) })
    expect(h).toContain('Delegación en ARCA')
    expect(h).toContain('ARCA nos deja operar por tu CUIT')
    expect(h).not.toContain('Verificar')
  })

  // Lo hecho se sigue viendo: si el dueño ya avisó que delegó, la card de la
  // delegación sigue, en sólo lectura — sin los pasos para iniciarla (el plan
  // no deja) y sin botones.
  it('con la delegación avisada y sin verificar, se ve en qué quedó, sin pasos ni botones', () => {
    const h = html({
      arcaEnElPlan: false,
      planConArca: 'Profesional',
      configuracion: config({ delegacionAvisadaEn: new Date('2026-11-30T12:00:00Z') }),
    })
    expect(h).toContain('Delegá la facturación en ARCA')
    expect(h).toContain('Avisaste que delegaste')
    expect(h).not.toContain('Administrador de Relaciones')
    expect(h).not.toContain('Ya delegué')
    expect(h).not.toContain('Verificar')
  })

  it('sin avisar la delegación, no hay card de delegación que ver', () => {
    const h = html({ arcaEnElPlan: false, planConArca: 'Profesional', configuracion: config() })
    expect(h).not.toContain('Delegá la facturación en ARCA')
  })

  it('con ARCA en el plan, ni bloqueo ni formulario apagado', () => {
    const h = html({ configuracion: config() })
    expect(h).not.toContain('data-bloqueo-de-plan')
    expect(h).not.toMatch(/<fieldset[^>]*disabled/)
    expect(h).toContain('>Guardar<')
    expect(h).toContain('Verificar')
  })

  // El entorno manda: con la facturación apagada en Arándano no hay plan que
  // la prenda, y prometer "disponible en Profesional" sería mentir.
  it('con la facturación apagada, el aviso es el del entorno y no el del plan', () => {
    const h = html({ disponible: false, cuitDeArandano: null, arcaEnElPlan: false, planConArca: 'Profesional' })
    expect(h).toContain('todavía no está disponible en Arándano')
    expect(h).not.toContain('data-bloqueo-de-plan')
  })
})
