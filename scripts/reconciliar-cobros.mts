/**
 * Reconciliar los cobros de las suscripciones: `npm run planes:reconciliar-cobros`.
 *
 * La red diaria de la regla 6 de lib/suscripcion/notificacion.ts: un cobro no
 * depende de que su webhook se entregue. En la verificación contra Mercado Pago
 * (2026-12-03) el webhook del primer cobro llegó antes de que el cobro
 * existiera en la API y Mercado Pago no lo reintentó: sin esta pasada, un local
 * que pagó termina suspendido. La corre el mismo timer que aplica las subas
 * (scripts/aplicar-precios.sh), una vez por día: un cobro perdido se acredita
 * a más tardar al día siguiente, muy dentro de los DIAS_DE_GRACIA.
 *
 * Qué suscripciones mira: las vivas (de cualquier estado: una `pending` puede
 * tener un cobro si se perdió la notificación de autorización) y las
 * canceladas hace menos de DIAS_DE_COBROS_TARDIOS, porque un cobro tardío de
 * una suscripción reemplazada se acredita igual (spec, *El webhook*).
 *
 * Dos conexiones, a propósito:
 * - la LISTA va como arandano_owner (MIGRATE_DATABASE_URL), que ve las
 *   suscripciones de todos los locales — lo mismo que scripts/aplicar-precios.mts;
 * - la ACREDITACIÓN va por `reconciliarCobros`, el mismo código que usa el
 *   webhook, con el rol de la app (DATABASE_URL) y RLS por local. La lógica
 *   del dinero vive en un solo lugar.
 *
 * Una falla no corta el resto, y el binario sale con ≠ 0 si hubo alguna: el
 * timer no pinga el dead man's switch y la falla se ve.
 */
import pg from 'pg'
import type { PuertoMercadoPago } from '../lib/suscripcion/puerto.ts'

/** Cuánto después de cancelada se sigue mirando una suscripción: un ciclo y algo. */
export const DIAS_DE_COBROS_TARDIOS = 40

const CANDIDATAS = `
  SELECT s.mp_preapproval_id AS preapproval
    FROM suscripciones s
   WHERE s.cancelada_en IS NULL
      OR s.cancelada_en > $1::timestamptz - make_interval(days => $2)
   ORDER BY s.creada_en, s.id`

export async function reconciliarTodas(e: {
  cliente: pg.Client
  puerto: PuertoMercadoPago
  ahora: Date
  reconciliar: (preapprovalId: string, puerto: PuertoMercadoPago) => Promise<number>
}): Promise<{ revisadas: number; nuevos: number; fallidas: number }> {
  const { rows } = await e.cliente.query<{ preapproval: string }>(CANDIDATAS, [
    e.ahora,
    DIAS_DE_COBROS_TARDIOS,
  ])
  let nuevos = 0
  let fallidas = 0
  for (const { preapproval } of rows) {
    try {
      const n = await e.reconciliar(preapproval, e.puerto)
      nuevos += n
      if (n > 0) console.log(`acreditado(s): ${n} cobro(s) de ${preapproval}`)
    } catch (err) {
      fallidas += 1
      console.error(`falló: ${preapproval}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return { revisadas: rows.length, nuevos, fallidas }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.MIGRATE_DATABASE_URL
  const token = process.env.MP_ACCESS_TOKEN
  const faltan = [
    !url && 'MIGRATE_DATABASE_URL',
    !process.env.DATABASE_URL && 'DATABASE_URL',
    !token && 'MP_ACCESS_TOKEN',
  ].filter(Boolean)
  if (faltan.length > 0) {
    console.error(`error: faltan ${faltan.join(', ')} en el entorno; no se reconcilia nada`)
    process.exit(1)
  }
  // Import dinámico: lib/db.ts arma el pool con DATABASE_URL al cargarse, así
  // que va después de comprobar que existe.
  const { reconciliarCobros } = await import('../lib/suscripcion/notificacion.ts')
  const { puertoMercadoPago } = await import('../lib/suscripcion/mercadopago.ts')
  const { pool } = await import('../lib/db.ts')
  const cliente = new pg.Client({ connectionString: url })
  try {
    await cliente.connect()
    const r = await reconciliarTodas({
      cliente,
      puerto: puertoMercadoPago(token!),
      ahora: new Date(),
      reconciliar: reconciliarCobros,
    })
    console.log(`listo: ${r.revisadas} revisada(s), ${r.nuevos} cobro(s) nuevo(s), ${r.fallidas} fallida(s)`)
    if (r.fallidas > 0) process.exitCode = 1
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  } finally {
    await cliente.end().catch(() => {})
    await pool.end().catch(() => {})
  }
}
