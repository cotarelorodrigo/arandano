/**
 * Darle o sacarle una función a un local puntual, sin tocar el plan:
 *
 *   npm run planes:excepcion -- flor arca si --aplicar
 *   npm run planes:excepcion -- flor arca --quitar --aplicar
 *
 * Una excepción gana sobre lo que dé el plan (spec 2026-12-03-funciones-por-plan,
 * decisión 3). Sin `--aplicar` no escribe. Quitarla no borra la fila: pone
 * `quitada_en` y queda como historial de qué se le dio a ese local y cuándo.
 *
 * Corre como arandano_owner (MIGRATE_DATABASE_URL): la app no puede escribir
 * `excepciones_de_funcion`, ni las de su propio local, y buscar el subdominio
 * también va como owner porque no hay tenant resuelto todavía.
 */
import { Client } from 'pg'
import { cargarCatalogo, legible, parsearValor, separarArgumentos, type Catalogo, type ResultadoParseo } from './funcion-de-plan.mts'

export type ArgsExcepcion = {
  subdominio: string
  funcion: string
  /** undefined con --quitar. */
  valor: number | null | undefined
  quitar: boolean
  aplicar: boolean
}

export function parsearArgumentos(argv: string[], catalogo: Catalogo): ResultadoParseo<ArgsExcepcion> {
  const sep = separarArgumentos(argv, [], ['--aplicar', '--quitar'])
  if (!sep.ok) return sep
  const [subdominio, funcion, valorCrudo, ...demas] = sep.posicionales
  const quitar = sep.flags.has('--quitar')

  if (!subdominio) return { ok: false, motivo: 'falta el subdominio' }
  if (!funcion) return { ok: false, motivo: 'falta la función' }
  const tipo = catalogo.get(funcion)
  if (!tipo) {
    return { ok: false, motivo: `función desconocida: ${funcion}. Las que existen son ${[...catalogo.keys()].join(', ')}` }
  }
  if (demas.length > 0) return { ok: false, motivo: `argumento de más: ${demas[0]}` }

  const aplicar = sep.flags.has('--aplicar')
  if (quitar) {
    if (valorCrudo !== undefined) return { ok: false, motivo: '--quitar no lleva valor: o se da una excepción o se la quita' }
    return { ok: true, args: { subdominio, funcion, valor: undefined, quitar, aplicar } }
  }
  if (valorCrudo === undefined) return { ok: false, motivo: 'falta el valor (o --quitar)' }
  const valor = parsearValor(funcion, tipo, valorCrudo)
  if (!valor.ok) return valor
  return { ok: true, args: { subdominio, funcion, valor: valor.valor, quitar, aplicar } }
}

export type ResultadoExcepcion = {
  aplicado: boolean
  subdominio: string
  funcion: string
  quitar: boolean
  valor: number | null | undefined
  /** El local no vence nunca (acceso_hasta NULL): tiene todo, la excepción no le cambia nada. */
  exento: boolean
}

export async function cambiarExcepcion(
  cliente: Client,
  args: ArgsExcepcion,
  aplicar: boolean,
): Promise<ResultadoExcepcion> {
  const { rows: locales } = await cliente.query('SELECT id, acceso_hasta FROM tenants WHERE subdominio = $1', [
    args.subdominio,
  ])
  if (locales.length === 0) throw new Error(`no hay ningún local con el subdominio "${args.subdominio}"`)
  const tenantId: string = locales[0].id

  const { rows: vivas } = await cliente.query(
    'SELECT id, valor FROM excepciones_de_funcion WHERE tenant_id = $1 AND funcion = $2 AND quitada_en IS NULL',
    [tenantId, args.funcion],
  )

  if (args.quitar) {
    // Quitar lo que no hay es casi seguro un subdominio o una función mal
    // escritos: un éxito silencioso haría creer que el local quedó como el plan.
    if (vivas.length === 0) {
      throw new Error(`${args.subdominio} no tiene una excepción viva para ${args.funcion}: no hay qué quitar`)
    }
    if (aplicar) {
      await cliente.query('UPDATE excepciones_de_funcion SET quitada_en = now() WHERE id = $1', [vivas[0].id])
    }
  } else {
    // El índice único `excepciones_de_funcion_una_viva` ya lo impediría, pero
    // con su nombre de constraint; esto dice qué hacer. No se reemplaza sola:
    // cambiar el valor es quitar y dar, dos pasos que quedan en el historial.
    if (vivas.length > 0) {
      throw new Error(
        `${args.subdominio} ya tiene una excepción viva para ${args.funcion} (${legible(vivas[0].valor)}): quitala con --quitar antes de dar otra`,
      )
    }
    if (aplicar) {
      await cliente.query(
        'INSERT INTO excepciones_de_funcion (id, tenant_id, funcion, valor) VALUES (gen_random_uuid(), $1, $2, $3)',
        [tenantId, args.funcion, args.valor],
      )
    }
  }

  return {
    aplicado: aplicar,
    subdominio: args.subdominio,
    funcion: args.funcion,
    quitar: args.quitar,
    valor: args.valor,
    exento: locales[0].acceso_hasta === null,
  }
}

async function main(argv: string[]): Promise<void> {
  const url = process.env.MIGRATE_DATABASE_URL
  if (!url) {
    throw new Error('MIGRATE_DATABASE_URL no está definida: la excepción corre como arandano_owner.')
  }
  const cliente = new Client({ connectionString: url })
  await cliente.connect()
  try {
    const parseo = parsearArgumentos(argv, await cargarCatalogo(cliente))
    if (!parseo.ok) {
      console.error(`error: ${parseo.motivo}`)
      console.error(
        '\nuso: npm run planes:excepcion -- <subdominio> <función> <valor> [--aplicar]\n' +
          '     npm run planes:excepcion -- <subdominio> <función> --quitar [--aplicar]',
      )
      process.exitCode = 2
      return
    }
    const r = await cambiarExcepcion(cliente, parseo.args, parseo.args.aplicar)
    const que = r.quitar ? `quitar la excepción de ${r.funcion}` : `excepción ${r.funcion} = ${legible(r.valor)}`
    console.log(`${r.aplicado ? 'aplicado' : 'cambiaría'}: ${r.subdominio}: ${que}`)
    if (r.exento) console.log('  ojo: este local es exento (tiene todo), la excepción no le cambia nada hoy')
    if (!r.aplicado) console.log('\nno se escribió nada; agregá --aplicar para hacerlo')
  } finally {
    await cliente.end()
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  await main(process.argv.slice(2)).catch((err: unknown) => {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
}
