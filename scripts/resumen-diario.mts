/**
 * Resumen diario de ventas por mail: `npm run resumen:diario [-- flags]`.
 *
 * Lo corre el timer de systemd dentro de la imagen de prod, a las 00:00 UTC
 * (21:00 en Argentina). Recorre los locales y, para cada uno, llama a
 * `enviarResumen` (lib/notificaciones/resumen-diario.ts), que arma el mail y
 * dispara el workflow de Knock. Acá sólo se decide A QUIÉN y de QUÉ DÍA.
 *
 * Flags (para operar a mano; el timer no pasa ninguno):
 * - `--dia=YYYY-MM-DD`  manda ese día aunque no sea hora de cierre.
 * - `--subdominio=x`    sólo ese local.
 * - `--a=mail`          manda a esa casilla en vez de a los dueños (pruebas).
 * - `--aunque-sea-cero` manda también si el día no tuvo ventas.
 *
 * Sin `--dia` el día sale de `diaCerrado(ahora)`: fuera del tramo 21:00–05:59
 * ART no cerró ninguno y el script no manda nada (así una corrida fuera de
 * horario no manda un resumen de un día a medio hacer).
 *
 * Dos conexiones, a propósito (mismo esqueleto que reconciliar-cobros.mts):
 * - la LISTA de locales va como arandano_owner (MIGRATE_DATABASE_URL), que ve
 *   todos;
 * - el CÁLCULO va por `enviarResumen` con el rol de la app (DATABASE_URL) y RLS
 *   por local.
 *
 * Una falla no corta el resto, y el binario sale con ≠ 0 si hubo alguna: el
 * timer no pinga el dead man's switch y la falla se ve. El log lleva
 * tenant_id y resultado, nunca mails ni nombres.
 */
import pg from 'pg'
import { diaCerrado, diaEnArgentina, ES_FECHA, sumarDias } from '../lib/formato/fechas.ts'
import { accesoEfectivo, type EstadoTenant } from '../lib/suscripcion/acceso.ts'
import type { Resultado } from '../lib/notificaciones/resumen-diario.ts'

export type Opciones = { dia?: string; subdominio?: string; a?: string; aunqueSeaCero: boolean }

export function leerOpciones(argv: string[]): Opciones {
  const o: Opciones = { aunqueSeaCero: false }
  for (const arg of argv) {
    if (arg === '--aunque-sea-cero') o.aunqueSeaCero = true
    else if (arg.startsWith('--dia=')) {
      const dia = arg.slice('--dia='.length)
      // El round-trip descarta lo imposible (2026-13-45, 2026-02-30).
      const f = new Date(`${dia}T00:00:00Z`)
      if (!ES_FECHA.test(dia) || Number.isNaN(f.getTime()) || f.toISOString().slice(0, 10) !== dia) {
        throw new Error(`--dia tiene que ser una fecha YYYY-MM-DD válida, vino "${dia}"`)
      }
      o.dia = dia
    } else if (arg.startsWith('--subdominio=')) {
      // Vacío sería "todos los locales": con una variable sin definir, lo contrario de lo que se quiso.
      const sub = arg.slice('--subdominio='.length)
      if (sub === '') throw new Error('--subdominio vacío: pasá un subdominio o sacá el flag')
      o.subdominio = sub
    } else if (arg.startsWith('--a=')) {
      // Vacío es falsy en `enviarResumen` y caería en la rama de los dueños REALES con la clave real:
      // `--a=$X` con X sin definir mandaría a todos. Por eso se corta acá.
      const a = arg.slice('--a='.length)
      if (!a.includes('@')) throw new Error(`--a tiene que ser un mail, vino "${a}"`)
      o.a = a
    } else throw new Error(`flag desconocido: ${arg}`)
  }
  return o
}

type Local = { id: string; subdominio: string; estado: EstadoTenant; accesoHasta: Date | null }

export async function resumirTodos(e: {
  cliente: pg.Client
  ahora: Date
  opciones: Opciones
  enviar: (t: { id: string; subdominio: string }, dia: string) => Promise<Resultado>
}): Promise<{ dia: string | null; enviados: number; salteados: number; fallidos: number }> {
  const ultimoCerrado = diaCerrado(e.ahora) ?? sumarDias(diaEnArgentina(e.ahora), -1)
  // Un --dia que no cerró mandaría un día a medias y gastaría la clave real de
  // idempotencia: Knock (24 h) deduplicaría el mail completo de esa noche.
  if (e.opciones.dia !== undefined && e.opciones.dia > ultimoCerrado) {
    throw new Error(`--dia=${e.opciones.dia} todavía no cerró (el último día cerrado es ${ultimoCerrado}); no se manda nada`)
  }
  const dia = e.opciones.dia ?? diaCerrado(e.ahora)
  if (dia === null) return { dia, enviados: 0, salteados: 0, fallidos: 0 }

  const { rows } = await e.cliente.query<Local>(
    `SELECT id, subdominio, estado, acceso_hasta AS "accesoHasta"
       FROM tenants
      WHERE ($1::text IS NULL OR subdominio = $1)
      ORDER BY subdominio`,
    [e.opciones.subdominio ?? null],
  )
  let enviados = 0
  let salteados = 0
  let fallidos = 0
  for (const t of rows) {
    // Un local que ya no entra no necesita su resumen: lo ven en la pantalla de pago.
    const acceso = accesoEfectivo(t, e.ahora)
    if (acceso === 'suspendido' || acceso === 'suspendido_por_pago') {
      salteados += 1
      console.log(`${t.id} ${t.subdominio}: salteado (${acceso})`)
      continue
    }
    try {
      const r = await e.enviar({ id: t.id, subdominio: t.subdominio }, dia)
      if (r === 'enviado') enviados += 1
      else salteados += 1
      console.log(`${t.id} ${t.subdominio}: ${r}`)
    } catch (err) {
      fallidos += 1
      console.error(`${t.id} ${t.subdominio}: falló: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return { dia, enviados, salteados, fallidos }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.MIGRATE_DATABASE_URL
  const apiKey = process.env.KNOCK_API_KEY
  const faltan = [
    !url && 'MIGRATE_DATABASE_URL',
    !process.env.DATABASE_URL && 'DATABASE_URL',
    !apiKey && 'KNOCK_API_KEY',
  ].filter(Boolean)
  if (faltan.length > 0) {
    console.error(`error: faltan ${faltan.join(', ')} en el entorno; no se manda nada`)
    process.exit(1)
  }
  let opciones: Opciones
  try {
    opciones = leerOpciones(process.argv.slice(2))
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
  // Import dinámico: lib/db.ts arma el pool con DATABASE_URL al cargarse, así
  // que va después de comprobar que existe.
  const { enviarResumen } = await import('../lib/notificaciones/resumen-diario.ts')
  const { pool } = await import('../lib/db.ts')
  const cliente = new pg.Client({ connectionString: url })
  try {
    await cliente.connect()
    const r = await resumirTodos({
      cliente,
      ahora: new Date(),
      opciones,
      enviar: (t, dia) =>
        enviarResumen(t, dia, { apiKey: apiKey!, a: opciones.a, aunqueSeaCero: opciones.aunqueSeaCero }),
    })
    console.log(
      r.dia === null
        ? 'listo: fuera del horario de cierre, no se manda nada'
        : `listo: día ${r.dia}, ${r.enviados} enviado(s), ${r.salteados} salteado(s), ${r.fallidos} fallido(s)`,
    )
    if (r.fallidos > 0) process.exitCode = 1
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  } finally {
    await cliente.end().catch(() => {})
    await pool.end().catch(() => {})
  }
}
