import { prisma } from '@/lib/db'
import type { ClavePlan } from '@/generated/prisma/enums'

/**
 * El precio de cada plan, leído de `precios_de_plan`: la única fuente del
 * precio (spec 2026-12-02-suscripcion-mercado-pago, *Modelo de datos*).
 *
 * - **Vigente**: la fila con el `vigente_desde` más reciente que no sea futuro
 *   (`vigente_desde <= ahora`: en el instante exacto, ya rige).
 * - **Próximo**: la suba anunciada más cercana (`vigente_desde > ahora`), o
 *   `null`. La base exige que se anuncie con DIAS_DE_AVISO_DE_PRECIO de
 *   anticipación, así que acá sólo se lee.
 *
 * Las tablas son globales (sin RLS), así que van por el cliente base.
 */

export type PrecioPlan = {
  planId: string
  clave: ClavePlan
  nombre: string
  vigente: number
  proximo: { monto: number; desde: Date } | null
}

type FilaDePrecio = { monto: { toNumber(): number }; vigenteDesde: Date }
type PlanConPrecios = { id: string; clave: ClavePlan; nombre: string; precios: FilaDePrecio[] }

/** `precios` tiene que venir ordenado por `vigenteDesde` ascendente. */
function precioDe(plan: PlanConPrecios, ahora: Date): PrecioPlan {
  const pasados = plan.precios.filter((p) => p.vigenteDesde <= ahora)
  const vigente = pasados.at(-1)
  // Un plan activo sin precio vigente es un error de datos, no un caso: cobrar
  // "algo" sería peor que no dejar suscribirse.
  if (!vigente) throw new Error(`el plan ${plan.clave} no tiene precio vigente al ${ahora.toISOString()}`)
  const futuro = plan.precios.find((p) => p.vigenteDesde > ahora)
  return {
    planId: plan.id,
    clave: plan.clave,
    nombre: plan.nombre,
    vigente: vigente.monto.toNumber(),
    proximo: futuro ? { monto: futuro.monto.toNumber(), desde: futuro.vigenteDesde } : null,
  }
}

const SELECCION = {
  id: true,
  clave: true,
  nombre: true,
  precios: { select: { monto: true, vigenteDesde: true }, orderBy: { vigenteDesde: 'asc' } },
} as const

/** Los planes activos, ordenados por `orden`, con su precio a `ahora`. */
export async function preciosDePlanes(ahora: Date): Promise<PrecioPlan[]> {
  const planes = await prisma.planComercial.findMany({
    where: { activo: true },
    orderBy: { orden: 'asc' },
    select: SELECCION,
  })
  return planes.map((p) => precioDe(p, ahora))
}

/**
 * Un plan por clave, con su precio a `ahora`. Un plan apagado no se puede
 * contratar: tira, porque la pantalla sólo ofrece los activos.
 */
export async function precioDePlan(clave: ClavePlan, ahora: Date): Promise<PrecioPlan> {
  const plan = await prisma.planComercial.findUnique({ where: { clave }, select: { ...SELECCION, activo: true } })
  if (!plan || !plan.activo) throw new Error(`el plan ${clave} no existe o no se ofrece`)
  return precioDe(plan, ahora)
}
