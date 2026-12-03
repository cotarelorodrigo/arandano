import { randomUUID } from 'node:crypto'
import { origenDelRequest } from '@/lib/auth/origen'
import { enTransaccionDeTenant } from '@/lib/tenant/transaccion'
import type { ClavePlan } from '@/generated/prisma/enums'
import { accesoEfectivo } from './acceso'
import { precioDePlan } from './precios'
import { ErrorDeMercadoPago, type PuertoMercadoPago } from './puerto'
import { log } from '@/lib/observabilidad/log'

/**
 * Suscribirse, cambiar de plan y darse de baja (spec
 * 2026-12-02-suscripcion-mercado-pago, decisiones 6–8, *Suscribirse* y
 * *Cambiar de plan y darse de baja*).
 *
 * Reglas que gobiernan este archivo:
 *
 * 1. **Nunca dos débitos vivos.** Antes de crear un PreApproval nuevo se
 *    cancela en Mercado Pago el anterior no cancelado; si esa cancelación
 *    falla, no se crea nada — salvo que Mercado Pago confirme, leyéndolo, que
 *    ya estaba cancelado. Un dueño que autoriza el viejo y el nuevo pagaría
 *    dos veces.
 * 2. **Mercado Pago primero, la base después.** Si Mercado Pago falla, la base
 *    no cambia: lo que guarda la base es lo que Mercado Pago ya aceptó.
 * 3. **Ningún PreApproval huérfano.** Si Mercado Pago lo creó pero el INSERT
 *    de `suscripciones` falla, se cancela en Mercado Pago (best effort, con
 *    log si también falla). Sin fila, el webhook no lo resuelve a ningún local
 *    (`tenant_de_preapproval`) y sus cobros se ignorarían para siempre.
 * 4. **Sin red adentro de la transacción** (`enTransaccionDeTenant` retiene una
 *    de las 5 conexiones del pool).
 * 5. **Sólo `ErrorDeMercadoPago` es `MP_FALLO`.** Cualquier otra excepción es
 *    un bug y sube tal cual.
 *
 * `MP_NO_CONFIGURADO` no lo produce este archivo: recibe el puerto ya armado.
 * Lo devuelve quien lo arma, cuando `configuracionMercadoPago()` da `null`.
 */

export type ErrorDeSuscripcion =
  | 'MP_NO_CONFIGURADO'
  | 'MP_FALLO'
  | 'SIN_SUSCRIPCION'
  | 'MAIL_INVALIDO'
  | 'YA_SUSCRIPTO'
export type Resultado<T> = { ok: true; valor: T } | { ok: false; error: ErrorDeSuscripcion }

const falla = (error: ErrorDeSuscripcion) => ({ ok: false, error }) as const

// Lo único que se valida es la forma: que coincida con la cuenta de Mercado
// Pago del dueño lo decide Mercado Pago al autorizar.
const FORMA_DE_MAIL = /^[^\s@]+@[^\s@]+$/

/** Corre una llamada a Mercado Pago; `false` si falló con un error de ellos. */
async function enMercadoPago(llamada: () => Promise<unknown>): Promise<boolean> {
  try {
    await llamada()
    return true
  } catch (e) {
    if (e instanceof ErrorDeMercadoPago) return false
    throw e
  }
}

/** Si Mercado Pago dice que el PreApproval ya está cancelado. Si no contesta, `false`. */
async function yaCanceladaEnMp(puerto: PuertoMercadoPago, id: string): Promise<boolean> {
  try {
    return (await puerto.leerSuscripcion(id)).estado === 'canceled'
  } catch (e) {
    if (e instanceof ErrorDeMercadoPago) return false
    throw e
  }
}

async function suscripcionViva(tenantId: string) {
  return enTransaccionDeTenant(tenantId, (tx) =>
    tx.suscripcion.findFirst({
      where: { tenantId, canceladaEn: null },
      select: { id: true, mpPreapprovalId: true },
    }),
  )
}

export async function suscribir(
  e: { tenantId: string; subdominio: string; clave: ClavePlan; payerEmail: string; ahora: Date },
  puerto: PuertoMercadoPago,
): Promise<Resultado<{ initPoint: string }>> {
  const payerEmail = e.payerEmail.trim()
  if (!FORMA_DE_MAIL.test(payerEmail)) return falla('MAIL_INVALIDO')

  // Todo lo que puede tirar sin Mercado Pago, antes de tocar Mercado Pago:
  // fallar acá después de cancelar la previa dejaría al local sin ninguna.
  const plan = await precioDePlan(e.clave, e.ahora)
  const backUrl = `${await origenDelRequest(e.subdominio)}/suscripcion`
  const { tenant, previa } = await enTransaccionDeTenant(e.tenantId, async (tx) => ({
    tenant: await tx.tenant.findUniqueOrThrow({
      where: { id: e.tenantId },
      select: { estado: true, accesoHasta: true },
    }),
    previa: await tx.suscripcion.findFirst({
      where: { tenantId: e.tenantId, canceladaEn: null },
      select: { id: true, mpPreapprovalId: true, estadoMp: true },
    }),
  }))

  // Decisión 6 del controller, contra esta misma lectura (antes vivía en la
  // action, con una lectura aparte): con una `authorized` viva y el acceso al
  // día, suscribirse de nuevo cancelaría la que paga para crear otra igual; lo
  // que el dueño quiere es un cambio de plan. Ruling 14 (revisión final, I1):
  // con el acceso en gracia o suspendido sí pasa — Mercado Pago no cancela
  // hasta el tercer débito rechazado, y "pagar con otro medio" es la única
  // salida. La regla 1 cancela la previa antes de crear la nueva.
  if (previa?.estadoMp === 'authorized' && accesoEfectivo(tenant, e.ahora) === 'normal') {
    return falla('YA_SUSCRIPTO')
  }

  // Regla 1: la previa se cancela antes de crear la nueva, o no se crea nada.
  if (previa) {
    if (!(await enMercadoPago(() => puerto.cancelar(previa.mpPreapprovalId)))) {
      // Mercado Pago puede rechazar cancelar lo que ya está cancelado (una
      // pending abandonada, una baja hecha desde su lado). Ahí no hay ningún
      // débito vivo que proteger, y negarse dejaría al dueño trabado para
      // siempre. Cualquier otra cosa —sigue viva, o no se pudo ni leer— es
      // MP_FALLO: la regla 1 no se negocia.
      if (!(await yaCanceladaEnMp(puerto, previa.mpPreapprovalId))) return falla('MP_FALLO')
    }
    await enTransaccionDeTenant(e.tenantId, (tx) =>
      tx.suscripcion.updateMany({
        // Si el webhook ya la marcó, su fecha es la que vale.
        where: { id: previa.id, canceladaEn: null },
        data: { canceladaEn: e.ahora, estadoMp: 'canceled' },
      }),
    )
  }

  // Decisión 6: desde el trial (o con el acceso ya vencido) se cobra ya; con
  // días pagos, el primer débito arranca cuando se terminan.
  const inicio =
    tenant.estado === 'ACTIVO' && tenant.accesoHasta !== null && tenant.accesoHasta > e.ahora
      ? tenant.accesoHasta
      : null

  const id = randomUUID()
  let creada
  try {
    creada = await puerto.crearSuscripcion({
      motivo: `Arándano ${plan.nombre}`,
      monto: plan.vigente,
      payerEmail,
      externalReference: id,
      backUrl,
      inicio,
    })
  } catch (err) {
    if (err instanceof ErrorDeMercadoPago) return falla('MP_FALLO')
    throw err
  }

  try {
    // Sin init_point no hay adónde mandar al dueño: es un PreApproval que
    // nadie puede autorizar, así que se trata como huérfano (regla 3).
    if (!creada.initPoint) throw new Error(`Mercado Pago no devolvió init_point para ${creada.id}`)
    await enTransaccionDeTenant(e.tenantId, async (tx) => {
      await tx.suscripcion.create({
        data: {
          id,
          tenantId: e.tenantId,
          planId: plan.planId,
          mpPreapprovalId: creada.id,
          estadoMp: 'pending',
          montoEnMp: plan.vigente,
          payerEmail,
        },
      })
      await tx.$executeRaw`
        UPDATE tenants SET plan_id = ${plan.planId}::uuid, actualizado_en = now()
         WHERE id = ${e.tenantId}::uuid
      `
    })
    return { ok: true, valor: { initPoint: creada.initPoint } }
  } catch (err) {
    // Regla 3. Cualquier error, no sólo de Mercado Pago: lo que importa es que
    // el PreApproval existe allá y no acá.
    log.error(
      `suscribir: no se guardó la suscripción ${creada.id}; se cancela en Mercado Pago`,
      { tenant_id: e.tenantId, preapproval_id: creada.id },
      err,
    )
    try {
      await puerto.cancelar(creada.id)
    } catch (errCancelar) {
      log.error(
        `suscribir: el PreApproval ${creada.id} quedó huérfano en Mercado Pago (cancelarlo a mano)`,
        { tenant_id: e.tenantId, preapproval_id: creada.id },
        errCancelar,
      )
    }
    return falla('MP_FALLO')
  }
}

/** Decisión 7: el monto de la misma suscripción, sin prorrateo. */
export async function cambiarPlan(
  e: { tenantId: string; clave: ClavePlan; ahora: Date },
  puerto: PuertoMercadoPago,
): Promise<Resultado<void>> {
  const viva = await suscripcionViva(e.tenantId)
  if (!viva) return falla('SIN_SUSCRIPCION')
  const plan = await precioDePlan(e.clave, e.ahora)

  if (!(await enMercadoPago(() => puerto.cambiarMonto(viva.mpPreapprovalId, plan.vigente)))) {
    return falla('MP_FALLO')
  }

  await enTransaccionDeTenant(e.tenantId, async (tx) => {
    await tx.suscripcion.update({
      where: { id: viva.id },
      data: { planId: plan.planId, montoEnMp: plan.vigente },
    })
    await tx.$executeRaw`
      UPDATE tenants SET plan_id = ${plan.planId}::uuid, actualizado_en = now()
       WHERE id = ${e.tenantId}::uuid
    `
  })
  return { ok: true, valor: undefined }
}

/**
 * Decisión 8: cancela en Mercado Pago. `acceso_hasta` no se toca: el local
 * sigue hasta el fin del período pagado y después entra en la gracia.
 */
export async function darDeBaja(e: { tenantId: string }, puerto: PuertoMercadoPago): Promise<Resultado<void>> {
  const viva = await suscripcionViva(e.tenantId)
  if (!viva) return falla('SIN_SUSCRIPCION')

  if (!(await enMercadoPago(() => puerto.cancelar(viva.mpPreapprovalId)))) return falla('MP_FALLO')

  await enTransaccionDeTenant(e.tenantId, (tx) =>
    tx.suscripcion.updateMany({
      where: { id: viva.id, canceladaEn: null },
      data: { canceladaEn: new Date(), estadoMp: 'canceled' },
    }),
  )
  return { ok: true, valor: undefined }
}
