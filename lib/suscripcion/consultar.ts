import { prismaParaTenant } from '@/lib/tenant/prisma'

/**
 * La suscripción viva del local (la no cancelada, que es una sola: `suscribir`
 * cancela la previa antes de crear otra), o `null`.
 *
 * La usan la pantalla —para decidir si ofrece suscribirse o cambiar de plan— y
 * la action `suscribir`, que rechaza en el servidor a un local con una
 * `authorized`: que la pantalla esconda el botón no es una defensa, una action
 * se invoca sin pasar por ella.
 */
export type SuscripcionDelLocal = {
  id: string
  planId: string
  mpPreapprovalId: string
  estadoMp: string
  montoEnMp: number
  payerEmail: string
}

export async function suscripcionDelLocal(tenantId: string): Promise<SuscripcionDelLocal | null> {
  const fila = await prismaParaTenant(tenantId).suscripcion.findFirst({
    where: { tenantId, canceladaEn: null },
    orderBy: { creadaEn: 'desc' },
    select: { id: true, planId: true, mpPreapprovalId: true, estadoMp: true, montoEnMp: true, payerEmail: true },
  })
  return fila ? { ...fila, montoEnMp: fila.montoEnMp.toNumber() } : null
}
