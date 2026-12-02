/**
 * Anunciar una suba: `npm run planes:precio -- --plan=PROFESIONAL --monto=89900`.
 *
 * Inserta en `precios_de_plan` una fila con `vigente_desde = now() + 30 días`
 * (DIAS_DE_AVISO_DE_PRECIO) e imprime la fecha. Desde ese momento el aviso de
 * suba aparece solo en la app y en /suscripcion; el día que rige, el timer
 * diario (`planes:aplicar-precios`) se la aplica a las suscripciones de Mercado
 * Pago. Spec 2026-12-02-suscripcion-mercado-pago, "Subir un precio".
 *
 * Corre como arandano_owner (MIGRATE_DATABASE_URL), igual que
 * scripts/crear-tenant.mts y por el mismo motivo: la app sólo puede LEER las
 * tablas de precios, y cambiar lo que se le cobra a todos los locales es una
 * operación del rango de una migración. Sin Prisma, con `pg` pelado, también
 * como crear-tenant.
 *
 * No hay forma de pedir menos días: el aviso de 30 es una promesa al cliente,
 * no un default. Este script lo valida y el CHECK `precios_de_plan_aviso_check`
 * de la base es la segunda capa, por si alguien inserta a mano.
 */
import { Client } from 'pg'
import { DIAS_DE_AVISO_DE_PRECIO } from '../lib/suscripcion/acceso.ts'

/** Los valores del enum `clave_plan` de la base. Premium no está: es a medida. */
const PLANES = ['BASICO', 'NEGOCIO', 'PROFESIONAL'] as const

export type ArgsPrecio = { plan: string; monto: number }
export type ResultadoArgs = { ok: true; args: ArgsPrecio } | { ok: false; motivo: string }

const CONOCIDOS = new Set(['--plan', '--monto'])

export function parsearArgumentos(argv: string[]): ResultadoArgs {
  const crudos = new Map<string, string>()
  for (const arg of argv) {
    const i = arg.indexOf('=')
    const clave = i === -1 ? arg : arg.slice(0, i)
    // Un flag desconocido es un error, igual que en crear-tenant.mts: un
    // `--dias=10` ignorado en silencio haría creer que se eligió el aviso.
    if (!CONOCIDOS.has(clave)) return { ok: false, motivo: `argumento desconocido: ${clave}` }
    if (i === -1) return { ok: false, motivo: `${clave} necesita un valor: ${clave}=algo` }
    crudos.set(clave, arg.slice(i + 1))
  }

  const plan = crudos.get('--plan')
  if (!plan) return { ok: false, motivo: 'falta --plan' }
  if (!(PLANES as readonly string[]).includes(plan)) {
    return { ok: false, motivo: `plan desconocido: ${plan}. Los que existen son ${PLANES.join(', ')}` }
  }

  const montoCrudo = crudos.get('--monto')
  if (montoCrudo === undefined) return { ok: false, motivo: 'falta --monto' }
  // Sólo pesos enteros, sin separadores: una lista de precios se cotiza en
  // pesos enteros (app/sitio/datos.ts, `montoDeLista`), y "89.900" escrito a
  // la argentina se leería como 89,9 pesos.
  if (!/^\d+$/.test(montoCrudo) || Number(montoCrudo) <= 0) {
    return { ok: false, motivo: `monto inválido: "${montoCrudo}". Tiene que ser un entero positivo, sin puntos` }
  }

  return { ok: true, args: { plan, monto: Number(montoCrudo) } }
}

async function anunciar(args: ArgsPrecio): Promise<void> {
  const url = process.env.MIGRATE_DATABASE_URL
  if (!url) {
    throw new Error('MIGRATE_DATABASE_URL no está definida: la suba corre como arandano_owner.')
  }
  const cliente = new Client({ connectionString: url })
  await cliente.connect()
  try {
    // `now()` de la base para las dos fechas, y no el reloj de este proceso:
    // así el CHECK compara contra exactamente el mismo instante.
    const { rows } = await cliente.query(
      `INSERT INTO precios_de_plan (id, plan_id, monto, anunciado_en, vigente_desde, carga_inicial)
       SELECT gen_random_uuid(), id, $2, now(), now() + make_interval(days => $3), false
         FROM planes_comerciales WHERE clave = $1::clave_plan
       RETURNING vigente_desde`,
      [args.plan, args.monto, DIAS_DE_AVISO_DE_PRECIO],
    )
    if (rows.length === 0) throw new Error(`el plan ${args.plan} no está en planes_comerciales`)
    const desde: Date = rows[0].vigente_desde
    const legible = desde.toLocaleDateString('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })
    console.log(`suba anunciada: ${args.plan} pasa a $ ${args.monto.toLocaleString('es-AR')} por mes`)
    console.log(`  vigente desde: ${legible} (${desde.toISOString()})`)
    console.log('  el aviso ya se ve en la app; el día que rige, planes:aplicar-precios la manda a Mercado Pago')
  } finally {
    await cliente.end()
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const resultado = parsearArgumentos(process.argv.slice(2))
  if (!resultado.ok) {
    console.error(`error: ${resultado.motivo}`)
    console.error('\nuso: npm run planes:precio -- --plan=PROFESIONAL --monto=89900')
    process.exit(2)
  }
  await anunciar(resultado.args).catch((err: unknown) => {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
}
