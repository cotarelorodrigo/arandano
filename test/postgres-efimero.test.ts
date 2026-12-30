import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { describe, it, expect, afterEach } from 'vitest'
import { Client } from 'pg'
import { BASE, contenedor, urlSuperusuario, verificarQueEsNuestro } from './postgres-efimero'

const ejecutar = promisify(execFile)

async function consultar(url: string, sql: string) {
  const cliente = new Client({ connectionString: url })
  await cliente.connect()
  try {
    return (await cliente.query(sql)).rows[0]
  } finally {
    await cliente.end()
  }
}

describe('Postgres efímero de los tests', () => {
  it('acepta conexiones y es la base descartable, no la de dev', async () => {
    const fila = await consultar(
      urlSuperusuario(),
      `SELECT current_database() AS db, current_setting('server_version') AS version`,
    )
    expect(fila.db).toBe(BASE)
    // Paranoia deliberada: si esto alguna vez apunta a dev, los tests
    // borrarían trabajo en curso de alguien.
    expect(fila.db).not.toBe('arandano_dev')
    expect(fila.version.startsWith('17')).toBe(true)
  })

  it('rechaza un puerto donde contesta un Postgres que no es el de esta corrida', async () => {
    await expect(verificarQueEsNuestro(urlSuperusuario(), contenedor())).resolves.toBeUndefined()
    await expect(verificarQueEsNuestro(urlSuperusuario(), 'arandano-test-pg-otro')).rejects.toThrow(
      /otro Postgres/,
    )
  })
})

// La base de ESTA corrida hace de "la otra corrida viva": si una segunda la
// borrara, además de estos tests se caería el resto de la suite.
describe('dos corridas a la vez', () => {
  let proceso: ChildProcess | undefined

  afterEach(() => {
    proceso?.kill('SIGKILL')
  })

  async function otraCorrida(): Promise<{ contenedor: string; url: string }> {
    // `node --import tsx` y no `npx tsx`: este último es un proceso padre, y el
    // SIGKILL le llegaría a él y no al que tiene el contenedor.
    proceso = spawn(process.execPath, ['--import', 'tsx', 'test/corrida-suelta.ts'], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    for await (const linea of createInterface({ input: proceso.stdout! })) return JSON.parse(linea)
    throw new Error('la segunda corrida terminó sin levantar su Postgres')
  }

  // Por nombre exacto: el filtro de Docker matchea por subcadena.
  async function existe(nombre: string): Promise<boolean> {
    const { stdout } = await ejecutar('docker', ['ps', '-a', '--format', '{{.Names}}'])
    return stdout.split('\n').includes(nombre)
  }

  async function esperarQueNoExista(nombre: string) {
    await expect.poll(() => existe(nombre), { timeout: 30_000, interval: 500 }).toBe(false)
  }

  it('cada una tiene su contenedor y su puerto, y al terminar limpia sólo el suyo', async () => {
    const otra = await otraCorrida()
    expect(otra.contenedor).not.toBe(contenedor())
    expect(new URL(otra.url).port).not.toBe(new URL(urlSuperusuario()).port)

    await consultar(otra.url, 'CREATE TABLE solo_en_la_otra ()')
    const { tabla } = await consultar(
      urlSuperusuario(),
      `SELECT to_regclass('solo_en_la_otra')::text AS tabla`,
    )
    expect(tabla).toBeNull()

    proceso!.kill('SIGTERM')
    await once(proceso!, 'exit')
    expect(await existe(otra.contenedor)).toBe(false)
    expect((await consultar(urlSuperusuario(), 'SELECT 1 AS uno')).uno).toBe(1)
  }, 90_000)

  it('una corrida matada con SIGKILL no deja su contenedor, ni toca los demás', async () => {
    const otra = await otraCorrida()
    expect(await existe(otra.contenedor)).toBe(true)

    proceso!.kill('SIGKILL')
    await esperarQueNoExista(otra.contenedor)
    expect(await existe(contenedor())).toBe(true)
    expect((await consultar(urlSuperusuario(), 'SELECT 1 AS uno')).uno).toBe(1)
  }, 90_000)
})
