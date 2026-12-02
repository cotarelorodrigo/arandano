/**
 * Aplicar las subas que ya rigen: `npm run planes:aplicar-precios`.
 *
 * Recorre las suscripciones vivas (`cancelada_en IS NULL`) y autorizadas cuyo
 * `monto_en_mp` difiere del precio vigente de su plan, le hace el PUT a Mercado
 * Pago y después actualiza `monto_en_mp`. Spec
 * 2026-12-02-suscripcion-mercado-pago, "Subir un precio", pasos 3 y 4.
 *
 * LA BASE ES LA FUENTE DE VERDAD, no "la suba": cualquier diferencia entre lo
 * que Mercado Pago tiene y lo vigente se corrige, venga de donde venga. Eso
 * también repara un cambio de plan cuyo UPDATE falló después de que Mercado
 * Pago ya había aceptado el monto nuevo — a propósito.
 *
 * IDEMPOTENTE: el PUT va primero y el UPDATE después. Si el PUT falla, la fila
 * sigue atrasada y mañana se reintenta; si falla el UPDATE, mañana se repite un
 * PUT con el mismo monto, que no cambia nada. Una falla no corta el resto, y
 * el binario sale con ≠ 0 si hubo alguna: así el timer no pinga el dead man's
 * switch (scripts/aplicar-precios.sh) y la falla se ve.
 *
 * Corre como arandano_owner (MIGRATE_DATABASE_URL): `suscripciones` tiene RLS
 * sin FORCE, así que el owner ve las de todos los locales — que es lo que hace
 * falta acá y lo que el rol de la app, a propósito, no puede. Sin Prisma, como
 * scripts/crear-tenant.mts.
 */
import pg from 'pg'
import type { PuertoMercadoPago } from '../lib/suscripcion/puerto.ts'
import { puertoMercadoPago } from '../lib/suscripcion/mercadopago.ts'

type Atrasada = { id: string; preapproval: string; actual: string; vigente: string | null; clave: string }

/**
 * "Vigente" es la MISMA regla que `precioDe` en lib/suscripcion/precios.ts: la
 * fila con el `vigente_desde` más reciente que no sea posterior a `ahora` (en
 * el instante exacto, ya rige). Está en SQL y no reusando esa función porque
 * ésta corre fuera de Next, como owner y con `pg` pelado; si una cambia, la
 * otra tiene que cambiar igual.
 *
 * Sin filtrar `activo`: un plan que se dejó de ofrecer igual se le cobra a quien
 * ya lo tiene, al precio vigente de ese plan.
 */
const ATRASADAS = `
  SELECT s.id, s.mp_preapproval_id AS preapproval, s.monto_en_mp::text AS actual,
         v.monto::text AS vigente, p.clave::text AS clave
    FROM suscripciones s
    JOIN planes_comerciales p ON p.id = s.plan_id
    LEFT JOIN LATERAL (
      SELECT pr.monto FROM precios_de_plan pr
       WHERE pr.plan_id = s.plan_id AND pr.vigente_desde <= $1
       ORDER BY pr.vigente_desde DESC
       LIMIT 1
    ) v ON true
   WHERE s.cancelada_en IS NULL
     AND s.estado_mp = 'authorized'
     AND (v.monto IS NULL OR v.monto <> s.monto_en_mp)
   ORDER BY s.creada_en, s.id`

export async function aplicarPrecios(e: {
  cliente: pg.Client
  puerto: PuertoMercadoPago
  ahora: Date
}): Promise<{ aplicadas: number; fallidas: number }> {
  const { rows } = await e.cliente.query<Atrasada>(ATRASADAS, [e.ahora])
  let aplicadas = 0
  let fallidas = 0
  for (const s of rows) {
    try {
      // Un plan sin precio vigente es un error de datos: no hay qué cobrar, y
      // cuenta como falla para que el dead man's switch no se calle.
      if (s.vigente === null) throw new Error(`el plan ${s.clave} no tiene precio vigente`)
      const monto = Number(s.vigente)
      await e.puerto.cambiarMonto(s.preapproval, monto)
      await e.cliente.query('UPDATE suscripciones SET monto_en_mp = $2 WHERE id = $1', [s.id, s.vigente])
      aplicadas += 1
      console.log(`aplicada: ${s.preapproval} (${s.clave}) ${s.actual} -> ${s.vigente}`)
    } catch (err) {
      fallidas += 1
      console.error(`falló: ${s.preapproval} (${s.clave}): ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return { aplicadas, fallidas }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  // Las dos antes de conectar: sin token no hay nada que hacer, y tiene que
  // salir ≠ 0 con el nombre de la variable en pantalla, no a mitad del recorrido.
  const url = process.env.MIGRATE_DATABASE_URL
  const token = process.env.MP_ACCESS_TOKEN
  const faltan = [!url && 'MIGRATE_DATABASE_URL', !token && 'MP_ACCESS_TOKEN'].filter(Boolean)
  if (faltan.length > 0) {
    console.error(`error: faltan ${faltan.join(' y ')} en el entorno; no se aplica ningún precio`)
    process.exit(1)
  }
  const cliente = new pg.Client({ connectionString: url })
  try {
    await cliente.connect()
    const r = await aplicarPrecios({ cliente, puerto: puertoMercadoPago(token!), ahora: new Date() })
    console.log(`listo: ${r.aplicadas} aplicada(s), ${r.fallidas} fallida(s)`)
    if (r.fallidas > 0) process.exitCode = 1
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  } finally {
    await cliente.end().catch(() => {})
  }
}
