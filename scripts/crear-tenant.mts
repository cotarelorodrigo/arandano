/**
 * Alta de tenant.
 *
 * Conecta con MIGRATE_DATABASE_URL, o sea como arandano_owner, y no como la
 * aplicación. arandano_app tiene INSERT sobre `tenants` y técnicamente podría
 * hacerlo generando el uuid antes y poniendo el GUC en ese valor para que pase
 * el WITH CHECK — se descarta a propósito: crear un tenant es una operación
 * privilegiada, del mismo rango que una migración, y no corresponde ponerla en
 * el camino de menor privilegio de la aplicación hasta que exista un formulario
 * de alta con autenticación detrás.
 *
 * Sin datos demo y sin presets: el formato de los presets de rubro es su propio
 * ciclo. El flag --preset llega con ese ciclo.
 *
 * Es .mts y no .ts para que Node lo trate como ESM sin ambigüedad. Se corre con
 * `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON` (ver package.json): el
 * módulo que importa SÍ es .ts y Node avisa que tuvo que reparsearlo, un aviso
 * que en el camino feliz de un deploy es puro ruido.
 */
import { Client } from 'pg'
import { validarSubdominio } from '../lib/tenant/subdominio.ts'
import { DIAS_DE_TRIAL } from '../lib/suscripcion/acceso.ts'

/** Los valores del enum `modulo` del schema. */
const MODULOS_VALIDOS = ['ORDENES_DE_TRABAJO', 'TURNOS', 'GASTRONOMIA'] as const

export type ArgsAlta = {
  subdominio: string
  nombre: string
  modulos: string[]
  duenio: string
  duenioNombre: string
  /** Sin cobro: `acceso_hasta` NULL. Sólo para los canarios y los locales que
   *  se dan de alta a mano sin pagar; el default es el trial. */
  exento: boolean
}

export type ResultadoArgs = { ok: true; args: ArgsAlta } | { ok: false; motivo: string }

const CONOCIDOS = new Set([
  '--subdominio', '--nombre', '--modulos', '--duenio', '--duenio-nombre',
])

/** Los flags que van solos, sin `=valor`: la excepción al `clave=valor`. */
const SIN_VALOR = new Set(['--exento'])

export function parsearArgumentos(argv: string[]): ResultadoArgs {
  const crudos = new Map<string, string>()
  const presentes = new Set<string>()

  for (const arg of argv) {
    const i = arg.indexOf('=')
    const clave = i === -1 ? arg : arg.slice(0, i)
    // `--exento=no` no puede leerse como exento ni ignorarse el valor: el
    // operador escribió "no" y el local quedaría sin cobro. Se rechaza.
    if (SIN_VALOR.has(clave)) {
      if (i !== -1) return { ok: false, motivo: `${clave} no lleva valor: se pasa solo, sin =` }
      presentes.add(clave)
      continue
    }
    // Un flag desconocido es un error y no algo que se ignora: ignorarlo
    // convierte un `--modulo=` (sin s) en un tenant sin módulos que después
    // nadie entiende por qué quedó así.
    if (!CONOCIDOS.has(clave)) {
      return { ok: false, motivo: `argumento desconocido: ${clave}` }
    }
    if (i === -1) return { ok: false, motivo: `${clave} necesita un valor: ${clave}=algo` }
    crudos.set(clave, arg.slice(i + 1))
  }

  // --subdominio se chequea y se valida antes que el resto de los
  // obligatorios: si faltara --nombre también, un "falta --nombre" primero
  // dejaría a --subdominio=ab sin pasar nunca por validarSubdominio, y el
  // smoke test de la imagen de migración (Step 8) existe justamente para
  // probar que ese import resolvió adentro del contenedor.
  const subdominio = crudos.get('--subdominio')
  if (!subdominio) {
    return { ok: false, motivo: 'falta --subdominio' }
  }
  const validacion = validarSubdominio(subdominio)
  if (!validacion.ok) {
    return { ok: false, motivo: `subdominio inválido: ${validacion.motivo}` }
  }

  for (const obligatorio of ['--nombre', '--duenio', '--duenio-nombre']) {
    if (!crudos.get(obligatorio)) {
      return { ok: false, motivo: `falta ${obligatorio}` }
    }
  }

  const modulosCrudos = crudos.get('--modulos')
  const modulos = modulosCrudos ? modulosCrudos.split(',').map((m) => m.trim()).filter(Boolean) : []
  for (const modulo of modulos) {
    if (!(MODULOS_VALIDOS as readonly string[]).includes(modulo)) {
      return {
        ok: false,
        motivo: `módulo desconocido: ${modulo}. Los que existen son ${MODULOS_VALIDOS.join(', ')}`,
      }
    }
  }

  return {
    ok: true,
    args: {
      subdominio,
      nombre: crudos.get('--nombre')!,
      modulos,
      // Better Auth normaliza a minúsculas TANTO al guardar como al buscar
      // (ver internal-adapter.mjs: createUser y findUserByEmail hacen
      // email.toLowerCase() de los dos lados). Este INSERT es el único punto
      // de todo el sistema que escribe la columna `email` sin pasar por
      // Better Auth — sin este normalizado, un alta con `--duenio=Flor@...`
      // deja una fila que ni `usuario:clave` ni el login van a poder
      // encontrar nunca, porque la comparación en la base es sensible a
      // mayúsculas y sólo el lado de la búsqueda se lowercasea.
      duenio: crudos.get('--duenio')!.toLowerCase(),
      duenioNombre: crudos.get('--duenio-nombre')!,
      exento: presentes.has('--exento'),
    },
  }
}

async function crear(args: ArgsAlta): Promise<void> {
  const url = process.env.MIGRATE_DATABASE_URL
  if (!url) {
    throw new Error(
      'MIGRATE_DATABASE_URL no está definida: el alta corre como arandano_owner, ' +
        'igual que las migraciones.',
    )
  }

  const cliente = new Client({ connectionString: url })
  await cliente.connect()
  try {
    await cliente.query('BEGIN')

    // gen_random_uuid() da un uuid v4 y el schema declara @default(uuid(7)).
    // No es una inconsistencia accidental: ese default sólo aplica cuando la
    // fila la crea Prisma, la columna no tiene default en la base, y la versión
    // del uuid no tiene consecuencia funcional sobre una tabla de pocas filas.
    // El helper de tests (test/datos.ts) ya hace lo mismo.
    //
    // Sin --exento, el local nace en trial: DIAS_DE_TRIAL días de acceso
    // desde ahora, y después tiene que suscribirse (spec 2026-12-02). Con
    // --exento, acceso_hasta NULL: nunca se le cobra. El número viaja como
    // parámetro y no interpolado en el SQL, para que la constante de
    // lib/suscripcion/acceso.ts sea la única fuente.
    const { rows } = await cliente.query(
      `INSERT INTO tenants (id, subdominio, nombre, estado, acceso_hasta, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, 'TRIAL',
               CASE WHEN $3::boolean THEN NULL ELSE now() + make_interval(days => $4::int) END,
               now(), now())
       RETURNING id`,
      [args.subdominio, args.nombre, args.exento, DIAS_DE_TRIAL],
    )
    const tenantId: string = rows[0].id

    for (const modulo of args.modulos) {
      await cliente.query(
        `INSERT INTO tenant_modules (tenant_id, modulo, activado_en)
         VALUES ($1, $2::modulo, now())`,
        [tenantId, modulo],
      )
    }

    // Sin credenciales: el hash lo produce Better Auth, y este script corre como
    // arandano_owner con `pg` pelado. La contraseña se define después, con
    // `npm run usuario:clave` — ver el aviso que se imprime al terminar.
    await cliente.query(
      `INSERT INTO users (id, tenant_id, nombre, email, rol, creado_en, actualizado_en)
       VALUES (gen_random_uuid(), $1, $2, $3, 'DUENO', now(), now())`,
      [tenantId, args.duenioNombre, args.duenio],
    )

    await cliente.query('COMMIT')

    const dominio = process.env.DOMINIO_BASE ?? 'arandano.app'
    console.log(`tenant creado: ${args.nombre}`)
    console.log(`  id:      ${tenantId}`)
    console.log(`  url:     https://${args.subdominio}.${dominio}/`)
    console.log(`  dueño:   ${args.duenioNombre} <${args.duenio}>`)
    console.log(`  módulos: ${args.modulos.length ? args.modulos.join(', ') : '(ninguno)'}`)
    console.log(`  cobro:   ${args.exento ? 'exento' : `trial de ${DIAS_DE_TRIAL} días`}`)
    console.log('')
    console.log('FALTA la contraseña del dueño. Sin ella no puede entrar:')
    console.log(
      `  npm run usuario:clave -- --subdominio=${args.subdominio} --email=${args.duenio}`,
    )
  } catch (err) {
    await cliente.query('ROLLBACK')
    // El @unique de la columna es la defensa real contra el duplicado; acá sólo
    // se traduce a algo legible en vez de dejar salir el error crudo de pg.
    if (err instanceof Error && /tenants_subdominio_key/.test(err.message)) {
      throw new Error(`ya existe un tenant con el subdominio "${args.subdominio}"`)
    }
    throw err
  } finally {
    await cliente.end()
  }
}

// Sólo corre cuando se lo invoca como programa, para que el test pueda
// importar parsearArgumentos sin conectarse a nada.
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const resultado = parsearArgumentos(process.argv.slice(2))
  if (!resultado.ok) {
    console.error(`error: ${resultado.motivo}`)
    console.error(
      '\nuso: npm run tenant:crear -- --subdominio=flor --nombre="Flor Celulares" \\\n' +
        '       [--modulos=ORDENES_DE_TRABAJO,TURNOS] \\\n' +
        '       --duenio=flor@ejemplo.com --duenio-nombre="Flor" [--exento]',
    )
    process.exit(2)
  }
  await crear(resultado.args).catch((err: unknown) => {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
}
