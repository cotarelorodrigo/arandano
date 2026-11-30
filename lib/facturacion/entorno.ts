import { normalizarCuit } from './cuit'
import { ErrorFiscal } from './errores'

/**
 * La identidad de ARÁNDANO frente a ARCA, leída del entorno.
 *
 * Es un solo certificado para todos los locales: cada local delega su
 * facturación al CUIT de Arándano y se emite representándolo (spec
 * 2026-11-29-facturacion-arca-design.md, decisión 1). Acá no hay nada de
 * ningún tenant.
 */
export type EntornoArca =
  | { habilitada: false; motivo: string }
  | {
      habilitada: true
      cuitDeArandano: string
      ambiente: 'test' | 'production'
      certificadoPem: string
      clavePrivadaPem: string
    }

const VARIABLES = [
  'ARCA_TAX_ID',
  'ARCA_ENVIRONMENT',
  'ARCA_CERTIFICATE_PEM',
  'ARCA_PRIVATE_KEY_PEM',
] as const

/**
 * Falla CERRADO: sin las cuatro variables, la facturación está apagada. Es la
 * lección de `BOT_HABILITADO_EN`, que fallaba abierto y dejó el bot encendido
 * en todos los locales con el deploy en verde (docs/contexto/entorno-y-deploy.md).
 *
 * Y una cosa lanza en vez de apagar: pedir producción de ARCA fuera del stack
 * de producción. Apagar en silencio escondería un `.env` copiado del lugar
 * equivocado, y el día que alguien "lo arregle" completando lo que falta, dev
 * estaría emitiendo comprobantes reales. Una factura de prueba contra
 * producción no es un bug: es un problema fiscal.
 *
 * Recibe el entorno por parámetro, y no lee `process.env`, para poder
 * testearla en las dos direcciones. Ni el motivo ni el error llevan nunca el
 * contenido de un PEM.
 */
export function entornoArca(env: Record<string, string | undefined>): EntornoArca {
  const falta = VARIABLES.filter((v) => !env[v]?.trim())
  if (falta.length > 0) {
    return { habilitada: false, motivo: `faltan ${falta.join(', ')}` }
  }

  const ambiente = env.ARCA_ENVIRONMENT!.trim()
  if (ambiente !== 'test' && ambiente !== 'production') {
    return { habilitada: false, motivo: 'ARCA_ENVIRONMENT tiene que ser test o production' }
  }

  if (ambiente === 'production' && env.ARANDANO_STACK !== 'prod') {
    throw new ErrorFiscal(
      'FACTURACION_APAGADA',
      'ARCA_ENVIRONMENT=production sólo se acepta en el stack de producción ' +
        `(ARANDANO_STACK=prod); acá es "${env.ARANDANO_STACK ?? ''}". ` +
        'Fuera de producción ARCA va siempre contra homologación (test).',
    )
  }

  let cuitDeArandano: string
  try {
    cuitDeArandano = normalizarCuit(env.ARCA_TAX_ID!)
  } catch {
    return { habilitada: false, motivo: 'ARCA_TAX_ID no es un CUIT válido' }
  }

  return {
    habilitada: true,
    cuitDeArandano,
    ambiente,
    certificadoPem: env.ARCA_CERTIFICATE_PEM!,
    clavePrivadaPem: env.ARCA_PRIVATE_KEY_PEM!,
  }
}
