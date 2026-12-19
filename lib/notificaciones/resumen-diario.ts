/**
 * El resumen de un día de un local: los mismos números que el dashboard, listos
 * para el mail de Knock.
 *
 * No recalcula nada: `resumenDelDia` es `metricasDelPeriodo` sobre un período de
 * un solo día, así que el mail y la pantalla no pueden discrepar (una venta
 * anulada no suma en ninguno de los dos, el día se corta en hora argentina en
 * los dos). Task 5 recorre los locales llamando `enviarResumen`.
 */
import type { Prisma } from '@/generated/prisma/client'
import { metricasDelPeriodo } from '@/lib/dashboard/metricas'
import { diaDeLaSemanaYFecha } from '@/lib/formato/fechas'
import { formatearPesosRedondos } from '@/lib/formato/mostrar'
import { prismaParaTenant } from '@/lib/tenant/prisma'
import { dispararWorkflow, type Destinatario } from './knock'

export const WORKFLOW_RESUMEN = 'resumen-diario'

export type Resumen = { dia: string; ars: Prisma.Decimal; usd: Prisma.Decimal; ventas: number }

const DOLARES = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 })

export async function resumenDelDia(
  prisma: ReturnType<typeof prismaParaTenant>,
  dia: string,
): Promise<Resumen> {
  const m = await metricasDelPeriodo(prisma, { desde: dia, hasta: dia })
  return { dia, ars: m.cobrado.ars, usd: m.cobrado.usd, ventas: m.cobradas }
}

/**
 * Lo que el template de Knock interpola. `usd` va vacío cuando no hubo dólares:
 * el template decide si dibuja la línea según si viene vacío, y "US$ 0" en el
 * mail de un local que no usa dólares sería ruido.
 */
export function datosDelMail(r: Resumen, subdominio: string) {
  return {
    fecha: diaDeLaSemanaYFecha(r.dia),
    ars: formatearPesosRedondos(r.ars.toString()),
    usd: r.usd.isZero() ? '' : `US$ ${DOLARES.format(Math.round(Number(r.usd)))}`,
    ventas: r.ventas,
    url: `https://${subdominio}.arandano.app/ventas?desde=${r.dia}&hasta=${r.dia}`,
  }
}

/**
 * La clave de idempotencia de Knock: un reintento del job el mismo día no
 * duplica el mail. El envío de prueba lleva sufijo para que probar un día no
 * "gaste" la clave del envío real de ese día, y la casilla, para que repetir la
 * prueba a una casilla corregida no la deduplique Knock en silencio.
 */
export function claveDeIdempotencia(tenantId: string, dia: string, a?: string): string {
  return `${WORKFLOW_RESUMEN}:${tenantId}:${dia}${a ? `:prueba:${a}` : ''}`
}

export type Resultado = 'enviado' | 'sin_ventas' | 'sin_duenos'

export async function enviarResumen(
  t: { id: string; subdominio: string },
  dia: string,
  o: { apiKey: string; a?: string; aunqueSeaCero?: boolean; disparar?: typeof dispararWorkflow },
): Promise<Resultado> {
  const prisma = prismaParaTenant(t.id)
  const resumen = await resumenDelDia(prisma, dia)

  // Cero = nada cobrado en ninguna moneda, no `ventas === 0`: una venta de
  // monto cero existe pero no es noticia para el dueño.
  if (resumen.ars.isZero() && resumen.usd.isZero() && !o.aunqueSeaCero) return 'sin_ventas'

  let destinatarios: Destinatario[]
  if (o.a) {
    destinatarios = [{ id: `prueba:${o.a}`, email: o.a, name: o.a }]
  } else {
    const duenos = await prisma.user.findMany({
      where: { rol: 'DUENO', desactivadoEn: null },
      orderBy: { email: 'asc' },
    })
    destinatarios = duenos.map((u) => ({ id: u.id, email: u.email, name: u.nombre }))
  }
  if (destinatarios.length === 0) return 'sin_duenos'

  const disparar = o.disparar ?? dispararWorkflow
  await disparar(
    {
      workflow: WORKFLOW_RESUMEN,
      destinatarios,
      tenant: t.id,
      data: datosDelMail(resumen, t.subdominio),
      idempotencia: claveDeIdempotencia(t.id, dia, o.a),
    },
    { apiKey: o.apiKey },
  )
  return 'enviado'
}
