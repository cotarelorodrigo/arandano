import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

/**
 * `Facturacion` (el default export de page.tsx) es un Server Component async
 * que abre sesión con `exigirDuenio()` y consulta Prisma: este repo no tiene el
 * arnés para montarlo fuera de un request real (mismo criterio que
 * app/(app)/usuarios/page.test.tsx). Lo que se dibuja en cada estado lo prueba
 * cuerpo.test.tsx, que sí se puede renderizar; acá se ata el cableado que ese
 * test no ve.
 */
const fuente = readFileSync('app/(app)/facturacion/page.tsx', 'utf8')

describe('el cableado de /facturacion', () => {
  it('la pantalla es del dueño, y lo exige antes de leer nada', () => {
    const guarda = fuente.indexOf('await exigirDuenio()')
    expect(guarda).toBeGreaterThan(-1)
    expect(guarda).toBeLessThan(fuente.indexOf('configuracionFiscal('))
  })

  it('con la facturación apagada no lee la configuración ni le pasa el CUIT de Arándano', () => {
    // El cuerpo recibe `disponible`, y sólo con `true` hay algo más que pasarle.
    expect(fuente).toContain('entornoArca(process.env)')
    expect(fuente).toMatch(/disponible=\{entorno\.habilitada\}/)
    expect(fuente).toMatch(/entorno\.habilitada \? await configuracionFiscal\(sesion\.tenant\.id\) : null/)
    expect(fuente).toMatch(/entorno\.habilitada \? entorno\.cuitDeArandano : null/)
  })

  it('el tenant sale de la sesión', () => {
    expect(fuente).toContain('configuracionFiscal(sesion.tenant.id)')
  })

  it('el aviso de homologación depende del ambiente de ARCA, no del stack', () => {
    expect(fuente).toMatch(/enHomologacion=\{entorno\.habilitada && entorno\.ambiente === 'test'\}/)
  })

  it('no se cachea: el estado cambia cuando Arándano acepta la delegación', () => {
    expect(fuente).toContain("export const dynamic = 'force-dynamic'")
  })

  // Funciones por plan (Task 5): la página le pregunta al plan y se lo pasa al
  // cuerpo, que dibuja el bloqueo y la configuración en sólo lectura.
  it('le pasa al cuerpo si ARCA está en el plan y qué plan lo tiene', () => {
    expect(fuente).toContain('funcionesDelRequest(sesion.tenant)')
    expect(fuente).toMatch(/arcaEnElPlan=\{funciones\.tiene\('arca'\)\}/)
    expect(fuente).toMatch(/planConArca=\{funciones\.disponibleEn\('arca'\)\}/)
  })
})
