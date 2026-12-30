import type { Modulo } from '@/generated/prisma/enums'

/**
 * Rubro elegido en el registro → módulos con los que nace el negocio.
 *
 * Es la SEMILLA de los presets de rubro de CLAUDE.md (*Núcleo, módulos y
 * presets de rubro*): una tabla en código y no un `if`, para que el día que los
 * presets tengan su ciclo (datos demo, nomenclatura de la UI) crezcan desde acá
 * en vez de reemplazar condicionales repartidos. Por ahora sólo decide
 * módulos; el negocio nace vacío (spec 2026-12-19, *No objetivos*).
 */
export const RUBROS = {
  celulares: { etiqueta: 'Celulares / servicio técnico', modulos: ['ORDENES_DE_TRABAJO'] },
  otro: { etiqueta: 'Otro comercio', modulos: [] },
} as const satisfies Record<string, { etiqueta: string; modulos: readonly Modulo[] }>

export type Rubro = keyof typeof RUBROS

/** `Object.hasOwn` y no `in`: con `in`, `toString` o `constructor` pasarían
 *  por rubro conocido, heredados del prototipo. */
export function esRubro(valor: string): valor is Rubro {
  return Object.hasOwn(RUBROS, valor)
}
