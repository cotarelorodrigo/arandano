import { pool } from '@/lib/db'
import { enTransaccionDeTenant } from '@/lib/tenant/transaccion'
import { accesoTrasCobro, HORAS_DE_ACCESO_PROVISORIO } from './acceso'
import { ErrorDeMercadoPago, type CobroMp, type PuertoMercadoPago, type SuscripcionMp } from './puerto'

/**
 * Lo que hace Arándano con una notificación de Mercado Pago (spec
 * 2026-12-02-suscripcion-mercado-pago, *El webhook*).
 *
 * Reglas que gobiernan este archivo:
 *
 * 1. **El cuerpo de la notificación no es dato.** Llega sólo `tipo` y
 *    `dataId`, y el recurso se le vuelve a pedir a Mercado Pago con el token de
 *    Arándano. Una notificación inventada, aun firmada, no puede acreditar
 *    nada que Mercado Pago no confirme.
 * 2. **Idempotente.** Mercado Pago reenvía la misma notificación durante
 *    horas. La unicidad de `mp_authorized_payment_id` es lo que impide
 *    acreditar dos veces, y el INSERT va con ON CONFLICT DO NOTHING para que
 *    el duplicado no aborte la transacción a medio camino.
 * 3. **`acceso_hasta` nunca retrocede y NULL sigue NULL** (`extenderAcceso`,
 *    lib/suscripcion/acceso.ts). Acá esa regla se aplica EN EL UPDATE, con
 *    GREATEST, y no leyendo en JS y escribiendo después: dos cobros
 *    procesados a la vez perderían uno con lectura-escritura. GREATEST ignora
 *    los NULL, así que el exento se cuida con el WHERE.
 * 4. **Sin red adentro de la transacción** (`enTransaccionDeTenant` retiene
 *    una de las 5 conexiones del pool): todo lo que hay que pedirle a Mercado
 *    Pago se pide antes.
 * 5. **Datos rotos de Mercado Pago → `ErrorDeMercadoPago`, sin escribir.** La
 *    ruta lo traduce a 500 y Mercado Pago reintenta, en vez de guardar un NaN.
 * 6. **Un cobro no depende de que su webhook se entregue.** En la verificación
 *    contra Mercado Pago (2026-12-03) el webhook del primer cobro llegó antes
 *    de que el cobro existiera en la API —dos 404 en GET
 *    /authorized_payments/{id}— y Mercado Pago no lo reintentó en la media hora
 *    siguiente: un local que pagó habría terminado suspendido. Por eso cada
 *    notificación de la suscripción, y la pasada diaria del timer
 *    (scripts/reconciliar-cobros.mts), le piden a Mercado Pago TODOS los cobros
 *    de la suscripción y acreditan los que falten (`reconciliarCobros`). La
 *    acreditación es la misma función en los dos caminos, y es idempotente.
 */

export type ResultadoNotificacion = 'procesada' | 'ignorada'

const MS_POR_HORA = 60 * 60 * 1000

export async function procesarNotificacion(
  n: { tipo: string; dataId: string },
  puerto: PuertoMercadoPago,
  ahora: Date,
): Promise<ResultadoNotificacion> {
  if (n.tipo === 'subscription_preapproval') return preapproval(n.dataId, puerto, ahora)
  if (n.tipo === 'subscription_authorized_payment') return cobro(n.dataId, puerto)
  return 'ignorada'
}

/**
 * El local dueño de un PreApproval, buscando en todo el historial de
 * `suscripciones` (canceladas incluidas). Va por `pool` y una función SECURITY
 * DEFINER porque RLS esconde `suscripciones` hasta saber el tenant — el mismo
 * huevo y la misma gallina que `resolver_tenant` (lib/tenant/resolver.ts).
 */
async function tenantDePreapproval(id: string): Promise<string | null> {
  const { rows } = await pool.query('SELECT tenant_de_preapproval($1) AS tenant_id', [id])
  return rows[0]?.tenant_id ?? null
}

function fechaValida(d: Date | null): boolean {
  return d === null || (d instanceof Date && !Number.isNaN(d.getTime()))
}

function validarSuscripcion(s: SuscripcionMp): void {
  if (!fechaValida(s.proximoDebito)) {
    throw new ErrorDeMercadoPago(null, `la suscripción ${s.id} trae un próximo débito inválido`)
  }
}

function validarCobro(c: CobroMp): void {
  if (!Number.isFinite(c.monto)) {
    throw new ErrorDeMercadoPago(null, `el cobro ${c.id} trae un monto inválido`)
  }
  if (c.fechaDebito === null || !fechaValida(c.fechaDebito)) {
    throw new ErrorDeMercadoPago(null, `el cobro ${c.id} trae una fecha de débito inválida`)
  }
}

async function preapproval(
  dataId: string,
  puerto: PuertoMercadoPago,
  ahora: Date,
): Promise<ResultadoNotificacion> {
  const s = await puerto.leerSuscripcion(dataId)
  validarSuscripcion(s)
  const tenantId = await tenantDePreapproval(s.id)
  if (!tenantId) return 'ignorada'

  const provisorio = new Date(ahora.getTime() + HORAS_DE_ACCESO_PROVISORIO * MS_POR_HORA)

  await enTransaccionDeTenant(tenantId, async (tx) => {
    // FOR UPDATE: el estado anterior decide si hay extensión, así que dos
    // notificaciones concurrentes no pueden leer las dos "todavía no
    // autorizada". La segunda espera acá a que la primera confirme.
    const [fila] = await tx.$queryRaw<
      { id: string; estado_mp: string; cancelada_en: Date | null }[]
    >`
      SELECT id, estado_mp, cancelada_en
        FROM suscripciones
       WHERE mp_preapproval_id = ${s.id}
         FOR UPDATE
    `
    // tenant_de_preapproval la encontró: sólo falta si se borró en el medio.
    if (!fila) return

    // Una suscripción que Arándano ya dio por cancelada no vuelve a la vida
    // por un authorized tardío (minor diferido de T6): ni estado ni 48 h.
    if (fila.cancelada_en !== null && s.estado !== 'canceled') return

    await tx.suscripcion.update({
      where: { id: fila.id },
      data: {
        estadoMp: s.estado,
        // La primera fecha de cancelación es la que vale: un reenvío no la mueve.
        ...(s.estado === 'canceled' && fila.cancelada_en === null ? { canceladaEn: ahora } : {}),
      },
    })

    // La hora entre autorizar y el primer débito (spec, *El acceso es una
    // fecha*): un local suspendido que acaba de pagar no sigue bloqueado.
    // Sólo en el PASO a authorized, no en cada notificación que lo diga: con
    // el primer débito rechazado, Mercado Pago (o un cambiarMonto nuestro)
    // sigue mandando notificaciones de una suscripción authorized, y cada una
    // compraría otras 48 h en vez de dejar que la fecha venza y vuelva a la
    // gracia. Lo mismo un replay de una notificación firmada. Con cobros ya
    // registrados el acceso lo maneja el cobro, no esto.
    if (s.estado !== 'authorized' || fila.estado_mp === 'authorized') return
    const conCobros = await tx.cobroDeSuscripcion.count({ where: { suscripcionId: fila.id } })
    if (conCobros > 0) return
    // Ruling 13 (revisión final, I4): una vez por local. Dar de baja, volver
    // a suscribirse y autorizar con una tarjeta que no paga compraba 48 h más
    // una gracia nueva en cada vuelta. Si el local ya tiene una suscripción
    // que terminó sin ningún cobro, esta autorización no extiende nada: el
    // acceso lo da el primer cobro. Costo asumido: un checkout abandonado
    // (pending que se canceló al volver a suscribirse) también cuenta.
    const [{ terminadasSinCobro }] = await tx.$queryRaw<{ terminadasSinCobro: number }[]>`
      SELECT count(*)::int AS "terminadasSinCobro"
        FROM suscripciones s
       WHERE s.tenant_id = ${tenantId}::uuid
         AND s.id <> ${fila.id}::uuid
         AND s.cancelada_en IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM cobros_de_suscripcion c WHERE c.suscripcion_id = s.id)
    `
    if (terminadasSinCobro > 0) return
    await tx.$executeRaw`
      UPDATE tenants
         SET acceso_hasta = GREATEST(acceso_hasta, ${provisorio}::timestamptz),
             actualizado_en = now()
       WHERE id = ${tenantId}::uuid
         AND acceso_hasta IS NOT NULL
    `
  })

  // Regla 6: después de la transacción (la búsqueda es red, regla 4). Si
  // falla, la notificación sale con error y Mercado Pago la reintenta; lo de
  // arriba ya quedó escrito y es idempotente.
  await reconciliar(tenantId, s, puerto)
  return 'procesada'
}

async function cobro(dataId: string, puerto: PuertoMercadoPago): Promise<ResultadoNotificacion> {
  const c = await puerto.leerCobro(dataId)
  validarCobro(c)
  const tenantId = await tenantDePreapproval(c.preapprovalId)
  if (!tenantId) return 'ignorada'
  // Rechazado: no se toca nada. La fecha vence sola y la gracia arranca sola.
  if (c.pagoEstado !== 'approved') return 'procesada'

  // Antes de la transacción, por la regla 4. Se pide aunque el cobro resulte
  // ser un reenvío: saberlo exige la base, y esto no puede ir adentro.
  const s = await puerto.leerSuscripcion(c.preapprovalId)
  validarSuscripcion(s)
  await acreditar(tenantId, c, s)
  return 'procesada'
}

/**
 * Regla 6: acredita los cobros aprobados de una suscripción que Arándano
 * todavía no registró, preguntándole a Mercado Pago en vez de esperar sus
 * webhooks. Devuelve cuántos cobros NUEVOS registró. Un PreApproval que
 * Arándano no creó da 0 sin pedirle nada a Mercado Pago.
 */
export async function reconciliarCobros(
  preapprovalId: string,
  puerto: PuertoMercadoPago,
): Promise<number> {
  const tenantId = await tenantDePreapproval(preapprovalId)
  if (!tenantId) return 0
  const s = await puerto.leerSuscripcion(preapprovalId)
  validarSuscripcion(s)
  return reconciliar(tenantId, s, puerto)
}

async function reconciliar(tenantId: string, s: SuscripcionMp, puerto: PuertoMercadoPago): Promise<number> {
  const encontrados = await puerto.buscarCobros(s.id)
  let nuevos = 0
  let primerError: unknown = null
  for (const c of encontrados) {
    // La búsqueda ya filtra por suscripción; esto es por si no lo hiciera: un
    // cobro de otro PreApproval nunca se acredita a éste.
    if (c.preapprovalId !== s.id) {
      console.warn(`[mercadopago] la búsqueda de ${s.id} trajo el cobro ${c.id} de ${c.preapprovalId}: se ignora`)
      continue
    }
    if (c.pagoEstado !== 'approved') continue
    // Un cobro roto no frena a los demás de la misma suscripción; el error se
    // relanza al final, así la notificación sale con 500 y el timer con ≠ 0.
    try {
      validarCobro(c)
      if (await acreditar(tenantId, c, s)) nuevos += 1
    } catch (e) {
      primerError ??= e
    }
  }
  if (primerError !== null) throw primerError
  return nuevos
}

/**
 * Registra un cobro aprobado y extiende el acceso. Idempotente por
 * `mp_authorized_payment_id`: devuelve false si el cobro ya estaba, y en ese
 * caso no toca nada más. `s` es la suscripción del cobro, ya leída y validada
 * (regla 4: nada de red adentro).
 */
async function acreditar(tenantId: string, c: CobroMp, s: SuscripcionMp): Promise<boolean> {
  const nuevoAcceso = accesoTrasCobro({ fechaDebito: c.fechaDebito, proximoDebito: s.proximoDebito })

  return enTransaccionDeTenant(tenantId, async (tx) => {
    const fila = await tx.suscripcion.findUnique({
      where: { mpPreapprovalId: c.preapprovalId },
      select: { id: true, planId: true, canceladaEn: true },
    })
    if (!fila) return false

    // Un cobro aprobado prueba que la suscripción está autorizada (revisión
    // final, minor 1): si la notificación authorized se perdió, sin esto queda
    // pending para siempre y aplicar-precios nunca le actualiza el monto. Sólo
    // la viva, y sin las 48 h: el acceso ya lo extiende este mismo cobro.
    await tx.suscripcion.updateMany({
      where: { id: fila.id, canceladaEn: null, estadoMp: 'pending' },
      data: { estadoMp: 'authorized' },
    })

    // createMany + skipDuplicates es INSERT … ON CONFLICT DO NOTHING: el
    // reenvío no inserta y no aborta la transacción.
    const { count } = await tx.cobroDeSuscripcion.createMany({
      data: [
        {
          tenantId,
          suscripcionId: fila.id,
          planId: fila.planId,
          mpAuthorizedPaymentId: c.id,
          mpPaymentId: c.pagoId,
          monto: c.monto,
          estado: c.pagoEstado ?? 'approved',
          fechaDebito: c.fechaDebito,
        },
      ],
      skipDuplicates: true,
    })
    if (count === 0) return false

    // Un cobro de una suscripción ya cancelada o reemplazada se acredita igual
    // (spec, *El webhook*): Mercado Pago cobró, el local pagó. Pero el plan del
    // local lo fija sólo la suscripción viva: un cobro tardío de la vieja no
    // puede deshacer un cambio de plan posterior. La fila del cobro sí lleva
    // el plan de SU suscripción, que es lo que se cobró.
    const planDelLocal = fila.canceladaEn === null ? fila.planId : null
    await tx.$executeRaw`
      UPDATE tenants
         SET acceso_hasta = CASE
                              WHEN acceso_hasta IS NULL THEN NULL
                              ELSE GREATEST(acceso_hasta, ${nuevoAcceso}::timestamptz)
                            END,
             estado = CASE WHEN estado = 'TRIAL' THEN 'ACTIVO'::estado_tenant ELSE estado END,
             plan_id = COALESCE(${planDelLocal}::uuid, plan_id),
             actualizado_en = now()
       WHERE id = ${tenantId}::uuid
    `
    return true
  })
}
