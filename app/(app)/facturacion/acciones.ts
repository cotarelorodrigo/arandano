'use server'

import { revalidatePath } from 'next/cache'
import type { CondicionFiscal } from '@/generated/prisma/client'
import { exigirDuenio } from '@/lib/auth/sesion'
import { puertoArca } from '@/lib/facturacion/arca'
import { avisarDelegacion, guardarConfiguracionFiscal } from '@/lib/facturacion/configuracion'
import { ErrorFiscal } from '@/lib/facturacion/errores'
import type { PuertoArca } from '@/lib/facturacion/puerto'
import { verificarDelegacion } from '@/lib/facturacion/verificar'
import { funcionesDelRequest } from '@/lib/planes/del-request'

export type EstadoFiscalDePantalla = { error: string | null; aviso: string | null }

// El valor inicial NO vive acá: este archivo es 'use server', y ahí cada export
// es un endpoint, así que sólo admite funciones async (ver el mismo comentario
// en app/(app)/usuarios/acciones.ts). Vive en cuerpo.tsx.

const CONDICIONES: readonly CondicionFiscal[] = [
  'MONOTRIBUTO',
  'RESPONSABLE_INSCRIPTO',
  'EXENTO',
  'NO_ALCANZADO',
]

/**
 * Las tres puertas de toda action de esta pantalla, en este orden.
 *
 * 1. **El dueño.** Que la pantalla no se muestre no es una defensa: una action
 *    se invoca sin pasar por ella. Los datos fiscales son una declaración
 *    legal y no se delegan (spec 2026-11-29, decisión 16).
 * 2. **La facturación encendida.** Sin la identidad de Arándano frente a ARCA
 *    no hay nada que configurar ni contra qué verificar.
 * 3. **ARCA en el plan del local** (funciones por plan, Task 5). Sin `arca`,
 *    la configuración se ve pero no se inicia ni se cambia (spec
 *    2026-12-03-funciones-por-plan-design.md, decisión 11): la pantalla la
 *    muestra en sólo lectura, y esto es lo que lo hace valer, porque una
 *    action se invoca sin pasar por la pantalla. Va después del entorno:
 *    con la facturación apagada en Arándano, ningún plan la prende, y el
 *    mensaje que corresponde es ése.
 *
 * El tenant sale SIEMPRE de la sesión. Ningún dato del formulario decide por
 * qué local se guarda ni por qué CUIT se le pregunta a ARCA.
 */
async function comoDuenio(
  fn: (tenantId: string, arca: PuertoArca) => Promise<EstadoFiscalDePantalla>,
): Promise<EstadoFiscalDePantalla> {
  const sesion = await exigirDuenio()
  try {
    const arca = puertoArca()
    if (!arca) {
      throw new ErrorFiscal(
        'FACTURACION_APAGADA',
        'La facturación electrónica todavía no está disponible en Arándano.',
      )
    }
    const funciones = await funcionesDelRequest(sesion.tenant)
    if (!funciones.tiene('arca')) {
      const plan = funciones.disponibleEn('arca')
      return {
        error: plan
          ? `Facturar con ARCA está disponible en el plan ${plan}.`
          : 'Facturar con ARCA no está incluido en tu plan.',
        aviso: null,
      }
    }
    return await fn(sesion.tenant.id, arca)
  } catch (e) {
    // Sólo lo que es un error fiscal se le muestra al dueño. Lo demás es un
    // bug, y tiene que llegar a Sentry en vez de disfrazarse de validación.
    if (e instanceof ErrorFiscal) return { error: e.message, aviso: null }
    throw e
  }
}

export async function guardar(
  _e: EstadoFiscalDePantalla,
  datos: FormData,
): Promise<EstadoFiscalDePantalla> {
  return comoDuenio(async (tenantId) => {
    const condicion = String(datos.get('condicion') ?? '')
    if (!(CONDICIONES as readonly string[]).includes(condicion)) {
      return { error: 'Elegí la condición fiscal del local, tal como figura en ARCA.', aviso: null }
    }
    const facturaA = datos.get('facturaA')
    await guardarConfiguracionFiscal({
      tenantId,
      cuit: String(datos.get('cuit') ?? ''),
      condicion: condicion as CondicionFiscal,
      puntoDeVenta: String(datos.get('puntoDeVenta') ?? ''),
      alicuotaPorDefecto: String(datos.get('alicuotaPorDefecto') ?? ''),
      // Sin contestar queda `undefined`, que el motor trata igual que un "no".
      soloFacturaOrdinaria: facturaA === 'si' ? true : facturaA === 'no' ? false : undefined,
    })
    revalidatePath('/facturacion')
    return { error: null, aviso: 'Datos guardados.' }
  })
}

export async function yaDelegue(): Promise<EstadoFiscalDePantalla> {
  return comoDuenio(async (tenantId) => {
    await avisarDelegacion(tenantId)
    revalidatePath('/facturacion')
    return {
      error: null,
      aviso:
        'Listo, recibimos tu aviso. Ahora Arándano tiene que aceptar la delegación de su lado; cuando esté, tocá "Verificar".',
    }
  })
}

export async function verificar(): Promise<EstadoFiscalDePantalla> {
  return comoDuenio(async (tenantId, arca) => {
    const r = await verificarDelegacion({ tenantId, arca })
    revalidatePath('/facturacion')
    if (r.estado === 'VERIFICADA') {
      return { error: null, aviso: 'Delegación verificada: ARCA ya nos deja operar por tu CUIT.' }
    }
    return { error: r.mensaje, aviso: null }
  })
}
