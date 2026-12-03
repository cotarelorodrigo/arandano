/**
 * Cambiar lo que da un plan sin deploy:
 *
 *   npm run planes:funcion -- NEGOCIO arca si --aplicar
 *   npm run planes:funcion -- NEGOCIO usuarios 3 --desde 2027-02-01 --aplicar
 *
 * `<valor>` es `si` / `no` para un interruptor, y un entero >= 0 o `ilimitado`
 * para una cantidad. Sin `--aplicar` no escribe: imprime qué cambiaría y a
 * cuántos locales alcanza. Spec 2026-12-03-funciones-por-plan, decisiones 2 y 7.
 *
 * Inserta una fila nueva en `funciones_de_plan`; nunca pisa una anterior (el
 * historial es lo que deja saber qué regía cuándo). `anunciado_en` es siempre
 * el `now()` de la base, no un argumento: nadie puede anunciar "hace dos meses"
 * un recorte para saltearse el aviso.
 *
 * Un recorte (bajar un límite, apagar una función) es para el que paga una suba
 * de precio, así que pide `--desde` con 30 días o más. Este comando lo valida
 * ANTES de escribir y dice la fecha mínima; el trigger
 * `funciones_de_plan_aviso_de_recorte` es la segunda capa, por si alguien
 * inserta a mano.
 *
 * Corre como arandano_owner (MIGRATE_DATABASE_URL), igual que
 * scripts/precio-de-plan.mts y por el mismo motivo: la app sólo puede LEER
 * estas tablas.
 */
import { Client } from 'pg'

/** Los valores del enum `clave_plan` que se venden. Premium es a medida. */
const PLANES = ['BASICO', 'NEGOCIO', 'PROFESIONAL'] as const

/** Los 30 días que exige `exigir_aviso_de_recorte` en la migración. */
const DIAS_DE_AVISO_DE_RECORTE = 30
const DIA = 24 * 60 * 60 * 1000
/** Argentina no tiene horario de verano desde 2009: UTC-3 todo el año. */
const OFFSET_ARGENTINA = 3 * 60 * 60 * 1000

/**
 * Interruptores que no se apagan desde acá (Ruling 15). Son parte de la base
 * que da cualquier plan, y la app no los mira para bloquear nada: apagarlos no
 * le sacaría la caja ni el catálogo a nadie, sólo haría que la página de
 * precios dijera que el plan no los trae. Si algún día hace falta, es una
 * decisión de producto y va con migración (y con la guarda en la app).
 */
const NO_SE_APAGAN = ['ventas_stock_caja', 'catalogo_publico']

export type Catalogo = Map<string, 'INTERRUPTOR' | 'CANTIDAD'>
export type ResultadoParseo<A> = { ok: true; args: A } | { ok: false; motivo: string }

export type ArgsFuncion = {
  plan: string
  funcion: string
  valor: number | null
  desde: Date | null
  aplicar: boolean
}

/** El catálogo se lee de la tabla `funciones`, no de las constantes del
 *  código: es la que manda, y una función agregada por migración tiene que
 *  poder cambiarse desde acá sin tocar este archivo. */
export async function cargarCatalogo(cliente: Client): Promise<Catalogo> {
  const { rows } = await cliente.query('SELECT clave, tipo FROM funciones ORDER BY orden')
  return new Map(rows.map((r) => [r.clave as string, r.tipo as 'INTERRUPTOR' | 'CANTIDAD']))
}

/**
 * Separa posicionales de flags. `valorados` son los flags que llevan valor
 * (`--desde 2027-02-01` o `--desde=2027-02-01`); `booleanos` los que no. Todo
 * otro `--algo` es un error, como en precio-de-plan.mts: un flag ignorado en
 * silencio haría creer que se eligió algo. `-1` NO es un flag: es un valor
 * inválido que el parseo de valores tiene que nombrar.
 */
export function separarArgumentos(
  argv: string[],
  valorados: string[],
  booleanos: string[],
): { ok: true; posicionales: string[]; flags: Map<string, string | true> } | { ok: false; motivo: string } {
  const posicionales: string[] = []
  const flags = new Map<string, string | true>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      posicionales.push(arg)
      continue
    }
    const igual = arg.indexOf('=')
    const nombre = igual === -1 ? arg : arg.slice(0, igual)
    if (booleanos.includes(nombre)) {
      if (igual !== -1) return { ok: false, motivo: `${nombre} no lleva valor` }
      flags.set(nombre, true)
    } else if (valorados.includes(nombre)) {
      const valor = igual !== -1 ? arg.slice(igual + 1) : argv[++i]
      if (valor === undefined || valor === '' || valor.startsWith('--')) {
        return { ok: false, motivo: `${nombre} necesita un valor` }
      }
      flags.set(nombre, valor)
    } else {
      return { ok: false, motivo: `argumento desconocido: ${nombre}` }
    }
  }
  return { ok: true, posicionales, flags }
}

/** `si`/`no` → 1/0; entero o `ilimitado` (NULL) para una cantidad. El mensaje
 *  nombra qué tipo es la función, que es lo que se confunde. */
export function parsearValor(
  funcion: string,
  tipo: 'INTERRUPTOR' | 'CANTIDAD',
  crudo: string,
): { ok: true; valor: number | null } | { ok: false; motivo: string } {
  if (tipo === 'INTERRUPTOR') {
    if (crudo === 'si') return { ok: true, valor: 1 }
    if (crudo === 'no') return { ok: true, valor: 0 }
    return {
      ok: false,
      motivo: `"${crudo}" no sirve para ${funcion}, que es un interruptor: el valor es si o no`,
    }
  }
  if (crudo === 'ilimitado') return { ok: true, valor: null }
  if (/^\d+$/.test(crudo)) return { ok: true, valor: Number(crudo) }
  return {
    ok: false,
    motivo: `"${crudo}" no sirve para ${funcion}, que es una cantidad: el valor es un entero >= 0 o ilimitado (si/no son de los interruptores)`,
  }
}

/** `AAAA-MM-DD` a las 00:00 de Argentina. Se vuelve a formatear para rechazar
 *  fechas que JS corrige en silencio (2027-02-30 → 2 de marzo). */
function medianocheArgentina(texto: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) return null
  const fecha = new Date(`${texto}T00:00:00-03:00`)
  if (Number.isNaN(fecha.getTime())) return null
  const vuelta = new Date(fecha.getTime() - OFFSET_ARGENTINA).toISOString().slice(0, 10)
  return vuelta === texto ? fecha : null
}

export function parsearArgumentos(argv: string[], catalogo: Catalogo): ResultadoParseo<ArgsFuncion> {
  const sep = separarArgumentos(argv, ['--desde'], ['--aplicar'])
  if (!sep.ok) return sep
  const [plan, funcion, valorCrudo, ...demas] = sep.posicionales

  if (!plan) return { ok: false, motivo: 'falta el plan' }
  if (!(PLANES as readonly string[]).includes(plan)) {
    return { ok: false, motivo: `plan desconocido: ${plan}. Los que existen son ${PLANES.join(', ')}` }
  }
  if (!funcion) return { ok: false, motivo: 'falta la función' }
  const tipo = catalogo.get(funcion)
  if (!tipo) {
    return { ok: false, motivo: `función desconocida: ${funcion}. Las que existen son ${[...catalogo.keys()].join(', ')}` }
  }
  if (valorCrudo === undefined) return { ok: false, motivo: 'falta el valor' }
  const valor = parsearValor(funcion, tipo, valorCrudo)
  if (!valor.ok) return valor
  if (valor.valor === 0 && NO_SE_APAGAN.includes(funcion)) {
    return {
      ok: false,
      motivo: `${funcion} no se apaga desde acá: la app no lo bloquea en ningún lado, así que apagarlo sólo haría mentir a la página de precios. Si hace falta, es una migración`,
    }
  }
  if (demas.length > 0) return { ok: false, motivo: `argumento de más: ${demas[0]}` }

  let desde: Date | null = null
  const desdeCrudo = sep.flags.get('--desde')
  if (typeof desdeCrudo === 'string') {
    desde = medianocheArgentina(desdeCrudo)
    if (!desde) return { ok: false, motivo: `--desde inválido: "${desdeCrudo}". Tiene que ser una fecha AAAA-MM-DD que exista` }
  }

  return { ok: true, args: { plan, funcion, valor: valor.valor, desde, aplicar: sep.flags.has('--aplicar') } }
}

/**
 * El primer día (AAAA-MM-DD, a las 00:00 de Argentina) que cumple los 30 días
 * de aviso contando desde `ahora`: la fecha que el mensaje le da a quien se
 * quedó corto. Si `ahora + 30 días` cae justo en una medianoche argentina,
 * ese mismo día alcanza.
 */
export function fechaMinimaDeRecorte(ahora: Date): string {
  const limite = ahora.getTime() + DIAS_DE_AVISO_DE_RECORTE * DIA - OFFSET_ARGENTINA
  const dia = Math.ceil(limite / DIA) * DIA
  return new Date(dia).toISOString().slice(0, 10)
}

/** Misma comparación que `valor_de_funcion_recorta` de la migración (y que
 *  `recorta` de lib/planes/funciones.ts): NULL es ilimitado, el mayor de
 *  todos. No se importa esa porque arrastra Prisma al script. */
function recorta(anterior: number | null, nuevo: number | null): boolean {
  if (nuevo === null) return false
  if (anterior === null) return true
  return nuevo < anterior
}

export type ResultadoFuncion = {
  aplicado: boolean
  plan: string
  funcion: string
  /** Lo que regiría en `vigenteDesde` sin este cambio; undefined si no hay fila. */
  anterior: number | null | undefined
  valor: number | null
  vigenteDesde: Date
  /** Locales que pagan este plan y no tienen una excepción viva para la función. */
  afectados: number
}

export async function cambiarFuncionDePlan(
  cliente: Client,
  args: ArgsFuncion,
  aplicar: boolean,
): Promise<ResultadoFuncion> {
  const { rows: planes } = await cliente.query('SELECT id FROM planes_comerciales WHERE clave = $1::clave_plan', [
    args.plan,
  ])
  if (planes.length === 0) throw new Error(`el plan ${args.plan} no está en planes_comerciales`)
  const planId: string = planes[0].id

  // `now()` de la base, el mismo que va a usar el INSERT como anunciado_en.
  const ahora: Date = (await cliente.query('SELECT now() AS ahora')).rows[0].ahora
  const vigenteDesde = args.desde ?? ahora

  // Lo que regiría ese día: la fila de `vigente_desde` más reciente hasta esa
  // fecha, como la elige el trigger. Sin fila no hay con qué comparar y nada
  // recorta.
  const { rows: previas } = await cliente.query(
    `SELECT valor FROM funciones_de_plan
      WHERE plan_id = $1 AND funcion = $2 AND vigente_desde <= $3
      ORDER BY vigente_desde DESC, anunciado_en DESC LIMIT 1`,
    [planId, args.funcion, vigenteDesde],
  )
  const anterior: number | null | undefined = previas.length > 0 ? previas[0].valor : undefined

  if (anterior !== undefined && recorta(anterior, args.valor)) {
    const minima = fechaMinimaDeRecorte(ahora)
    const alcanza = vigenteDesde.getTime() >= ahora.getTime() + DIAS_DE_AVISO_DE_RECORTE * DIA
    if (!args.desde) {
      throw new Error(
        `eso recorta ${args.funcion} (de ${legible(anterior)} a ${legible(args.valor)}) y un recorte pide ${DIAS_DE_AVISO_DE_RECORTE} días de aviso: agregá --desde ${minima} o una fecha posterior`,
      )
    }
    if (!alcanza) {
      throw new Error(
        `eso recorta ${args.funcion} (de ${legible(anterior)} a ${legible(args.valor)}) y un recorte pide ${DIAS_DE_AVISO_DE_RECORTE} días de aviso: --desde tiene que ser ${minima} o una fecha posterior`,
      )
    }
  }

  // Locales de pago cuyo plan efectivo es este: los que tienen plan_id, y los
  // que no tienen (trial) cuentan como PROFESIONAL. Los exentos
  // (acceso_hasta NULL) no se cuentan: tienen todo, no les cambia nada. Los que
  // tienen excepción viva para esta función tampoco: la excepción gana.
  const { rows: cuenta } = await cliente.query(
    `SELECT count(*)::int AS n FROM tenants t
      WHERE t.acceso_hasta IS NOT NULL
        AND (t.plan_id = $1 OR (t.plan_id IS NULL AND $3 = 'PROFESIONAL'))
        AND NOT EXISTS (SELECT 1 FROM excepciones_de_funcion e
                         WHERE e.tenant_id = t.id AND e.funcion = $2 AND e.quitada_en IS NULL)`,
    [planId, args.funcion, args.plan],
  )

  if (aplicar) {
    // anunciado_en y (sin --desde) vigente_desde con el now() de esta misma
    // sentencia, el mismo instante contra el que el trigger mide los 30 días.
    await cliente.query(
      `INSERT INTO funciones_de_plan (id, plan_id, funcion, valor, anunciado_en, vigente_desde, carga_inicial)
       VALUES (gen_random_uuid(), $1, $2, $3, now(), coalesce($4::timestamptz, now()), false)`,
      [planId, args.funcion, args.valor, args.desde],
    )
  }

  return {
    aplicado: aplicar,
    plan: args.plan,
    funcion: args.funcion,
    anterior,
    valor: args.valor,
    vigenteDesde,
    afectados: cuenta[0].n,
  }
}

export function legible(valor: number | null | undefined): string {
  if (valor === undefined) return 'sin definir'
  return valor === null ? 'ilimitado' : String(valor)
}

async function main(argv: string[]): Promise<void> {
  const url = process.env.MIGRATE_DATABASE_URL
  if (!url) {
    throw new Error('MIGRATE_DATABASE_URL no está definida: el cambio corre como arandano_owner.')
  }
  const cliente = new Client({ connectionString: url })
  await cliente.connect()
  try {
    const parseo = parsearArgumentos(argv, await cargarCatalogo(cliente))
    if (!parseo.ok) {
      console.error(`error: ${parseo.motivo}`)
      console.error(
        '\nuso: npm run planes:funcion -- <BASICO|NEGOCIO|PROFESIONAL> <función> <valor> [--desde AAAA-MM-DD] [--aplicar]',
      )
      process.exitCode = 2
      return
    }
    const r = await cambiarFuncionDePlan(cliente, parseo.args, parseo.args.aplicar)
    const rige = r.vigenteDesde.toLocaleDateString('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })
    console.log(`${r.aplicado ? 'aplicado' : 'cambiaría'}: ${r.plan} / ${r.funcion}: ${legible(r.anterior)} -> ${legible(r.valor)}`)
    console.log(`  rige desde: ${rige} (${r.vigenteDesde.toISOString()})`)
    console.log(`  locales afectados: ${r.afectados} (con ${r.plan} efectivo y sin excepción para ${r.funcion})`)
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
