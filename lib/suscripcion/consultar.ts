import { prismaParaTenant } from '@/lib/tenant/prisma'

/**
 * La suscripción viva del local (la no cancelada, que es una sola: `suscribir`
 * cancela la previa antes de crear otra), o `null`.
 *
 * La usa la pantalla para decidir si ofrece suscribirse o cambiar de plan. El
 * rechazo en el servidor de un local con una `authorized` y el acceso al día
 * no sale de acá: lo decide `suscribir` (lib/suscripcion/administrar.ts) con
 * la misma lectura con la que cancela la previa.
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
