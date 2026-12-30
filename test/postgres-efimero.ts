import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { promisify } from 'node:util'
import { Client } from 'pg'

const ejecutar = promisify(execFile)

export const BASE = 'arandano_test'
export const SUPERUSUARIO = 'arandano_test_super'
/**
 * Nombre y puerto cambian en cada corrida, así dos workspaces corren la suite a
 * la vez sin pisarse. `levantar()` corre en el proceso principal de vitest y
 * los tests en workers: se pasan por `process.env`, que los workers heredan.
 */
const VAR_CONTENEDOR = 'ARANDANO_TEST_PG_CONTENEDOR'
const VAR_PUERTO = 'ARANDANO_TEST_PG_PUERTO'

function deEstaCorrida(variable: string): string {
  const valor = process.env[variable]
  if (!valor) throw new Error(`falta ${variable}: el Postgres efímero no está levantado`)
  return valor
}

export const contenedor = () => deEstaCorrida(VAR_CONTENEDOR)

const PASSWORD_SUPER = 'efimero-no-persiste'
export const PASSWORD_OWNER = 'efimero-owner'
export const PASSWORD_APP = 'efimero-app'

// 127.0.0.1 y no 0.0.0.0: Docker escribe reglas de iptables que se saltean
// ufw, así que el bind explícito es la defensa real. Ver compose.dev.yml.
function url(usuario: string, password: string): string {
  return `postgres://${usuario}:${password}@127.0.0.1:${deEstaCorrida(VAR_PUERTO)}/${BASE}`
}

export const urlSuperusuario = () => url(SUPERUSUARIO, PASSWORD_SUPER)

// La misma base vista desde ADENTRO de su namespace de red: sin puerto
// publicado y en el 5432 de siempre. Es la topología del Postgres de
// producción, que no publica nada al host, así que sirve para probar contra
// ella sin inventar un contenedor aparte.
export const urlSuperusuarioInterna = () =>
  `postgres://${SUPERUSUARIO}:${PASSWORD_SUPER}@127.0.0.1:5432/${BASE}`
export const urlOwner = () => url('arandano_owner', PASSWORD_OWNER)
export const urlApp = () => url('arandano_app', PASSWORD_APP)

async function contadorListo(nombre: string): Promise<number> {
  try {
    const { stdout, stderr } = await ejecutar('docker', ['logs', nombre])
    const salida = stdout + stderr
    return salida.split('database system is ready to accept connections').length - 1
  } catch {
    return 0
  }
}

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Que detrás del puerto conteste el contenedor de esta corrida y no otro.
 *
 * En macOS, Docker puede bindear un puerto ya ocupado sin dar ningún error: un
 * túnel SSH al VPS se quedaba con las conexiones y la suite entera corría
 * contra la base de test del servidor, fallando con `duplicate key`.
 */
export async function verificarQueEsNuestro(url: string, nombre: string): Promise<void> {
  const cliente = new Client({ connectionString: url, connectionTimeoutMillis: 10_000 })
  let quien: string
  try {
    await cliente.connect()
    quien = (await cliente.query(`SELECT current_setting('cluster_name') AS quien`)).rows[0].quien
  } catch (e) {
    throw new Error(`no se pudo entrar al Postgres efímero ${nombre} por ${new URL(url).host}`, { cause: e })
  } finally {
    await cliente.end().catch(() => {})
  }
  if (quien !== nombre) {
    throw new Error(`en ${new URL(url).host} contesta otro Postgres ("${quien}"), no ${nombre}`)
  }
}

/**
 * Un puerto libre, elegido por el sistema operativo.
 *
 * No se lo dejamos elegir a Docker (`-p 127.0.0.1::5432`): Docker Desktop abre
 * ese puerto en la Mac pero no adentro de su VM, y `setup-db-roles.sh` entra
 * desde ahí (`--network=host`). Con un puerto explícito anda en los dos lados.
 */
async function puertoLibre(): Promise<number> {
  const servidor = createServer().listen(0, '127.0.0.1')
  await once(servidor, 'listening')
  const { port } = servidor.address() as AddressInfo
  servidor.close()
  await once(servidor, 'close')
  return port
}

export async function levantar(): Promise<void> {
  // Entre que se averigua el puerto y Docker lo toma, puede ganarlo otro.
  for (let intento = 1; ; intento++) {
    try {
      return await levantarEn(await puertoLibre())
    } catch (e) {
      await bajar()
      if (intento === 3) throw e
    }
  }
}

async function levantarEn(puerto: number): Promise<void> {
  const nombre = `arandano-test-pg-${randomBytes(6).toString('hex')}`

  // El contenedor vive lo que vive ESTE proceso, y por eso no hay ninguna
  // limpieza de "contenedores viejos" que pueda llevarse el de otra corrida: el
  // proceso 1 es un `cat` que lee el stdin que sostenemos nosotros. Cuando el
  // proceso termina —bien, con Ctrl+C o con `kill -9`— el sistema cierra ese
  // pipe, `cat` termina, y `--rm` borra el contenedor.
  //
  // `detached` para que un Ctrl+C, que le llega a todo el grupo de la terminal,
  // no mate al cliente de docker antes de que vitest cierre ordenado.
  // `--attach stdin` y nada más: con la salida también atada, un lector lento
  // frenaría a Postgres. Los logs se leen con `docker logs`.
  //
  // Los valores de memoria y tmpfs están medidos, no elegidos: las páginas de
  // tmpfs cuentan 1:1 contra el límite del cgroup, así que igualarlos hace que
  // el contenedor muera por OOM antes de llenar el tmpfs. Ver el comentario en
  // scripts/verify-backup.sh.
  const cliente = spawn('docker', [
    'run', '--rm', '--interactive', '--attach', 'stdin', '--name', nombre,
    '--memory=512m', '--cpus=0.5',
    '--tmpfs', '/var/lib/postgresql/data:size=320m,mode=1777',
    '-e', `POSTGRES_USER=${SUPERUSUARIO}`,
    '-e', `POSTGRES_PASSWORD=${PASSWORD_SUPER}`,
    '-e', `POSTGRES_DB=${BASE}`,
    '-e', 'PGDATA=/var/lib/postgresql/data/pgdata',
    '-p', `127.0.0.1:${puerto}:5432`,
    '--entrypoint', 'sh',
    'postgres:17-alpine',
    '-c', 'docker-entrypoint.sh postgres -c cluster_name="$0" & cat >/dev/null', nombre,
  ], { detached: true, stdio: ['pipe', 'ignore', 'pipe'] })

  let error = ''
  let termino = false
  cliente.stderr.on('data', (d) => { error += d })
  cliente.stdin.on('error', () => {})
  cliente.on('error', (e) => { error += e.message; termino = true })
  cliente.on('exit', () => { termino = true })

  process.env[VAR_CONTENEDOR] = nombre
  process.env[VAR_PUERTO] = String(puerto)

  // NO alcanza con el primer pg_isready en verde: el entrypoint levanta un
  // servidor TEMPORAL para correr los scripts de init, lo apaga, y recién ahí
  // arranca el DEFINITIVO. pg_isready contesta igual contra los dos. La señal
  // inequívoca es la SEGUNDA aparición de esta línea de log.
  for (let i = 0; i < 60; i++) {
    if (termino) throw new Error(`el Postgres efímero (${nombre}) no arrancó: ${error.trim()}`)
    if ((await contadorListo(nombre)) >= 2) {
      await verificarQueEsNuestro(urlSuperusuario(), nombre)
      return
    }
    await dormir(1000)
  }
  throw new Error(`el Postgres efímero (${nombre}) no levantó en 60s`)
}

/**
 * Borra sólo el contenedor de esta corrida. Con tope de tiempo: si Docker está
 * trabado no hay nada que esperar, el contenedor cae igual al salir el proceso.
 */
export async function bajar(): Promise<void> {
  const nombre = process.env[VAR_CONTENEDOR]
  if (nombre) await ejecutar('docker', ['rm', '-f', nombre], { timeout: 30_000 }).catch(() => {})
}
