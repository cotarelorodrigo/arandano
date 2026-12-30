import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import path from 'node:path'

const ejecutar = promisify(execFile)

/**
 * Los limitadores por IP —`lib/auth/limite-de-intentos.ts` y los frenos del
 * ápex de `lib/freno/ventana.ts` (landing y registro)— resuelven la IP con el
 * `getIp` de Better Auth, y ése sólo sabe leer un `X-Forwarded-For` de **un
 * solo hop**: sin `trustedProxies` configurados, `getIPFromHeader` considera
 * irresoluble toda cadena más larga y devuelve `null`, lo que manda la request
 * al bucket compartido `sin-ip`.
 *
 * Que la app reciba UN hop, y que ese hop sea el visitante, depende del
 * `Caddyfile` y no del código de la app. Desde el 2026-12-19 hay dos ramas en
 * el site block de los clientes (`arandano.app, *.arandano.app`):
 *
 * - **El par TCP es un rango de Cloudflare** (todo el tráfico real, que entra
 *   proxeado): Caddy escribe en `X-Forwarded-For` lo que trae
 *   `CF-Connecting-IP`, que Cloudflare pone con la IP del visitante. Antes de
 *   esto la app veía la IP del borde de Cloudflare, y los frenos agrupaban a
 *   todos los que entraban por el mismo borde.
 * - **Cualquier otro par** (un request directo al origen): el comportamiento
 *   de siempre. Caddy PISA el `X-Forwarded-For` con la IP real del par —lo hace
 *   desde 2.7 cuando el par no figura en `trusted_proxies`—, así que ni un
 *   `X-Forwarded-For` ni un `CF-Connecting-IP` inventados llegan a la app.
 *
 * El test de abajo mide las dos ramas con Caddy de verdad: levanta la imagen
 * de producción con el site block REAL de este archivo (sin el `tls`, que
 * necesita DNS) delante de un eco, y le manda requests desde un contenedor. No
 * se puede salir desde una IP de Cloudflare, así que para la rama confiable se
 * agrega la subred del test a la lista de rangos — el único cambio sobre el
 * bloque real, y lo que se prueba es que el mecanismo funcione, no la lista.
 * Que la lista sea la publicada por Cloudflare se revisa a ojo contra
 * https://www.cloudflare.com/ips-v4 y ips-v6 (la fecha de la copia está en el
 * comentario del Caddyfile).
 *
 * **Lo que sigue rompiendo el supuesto es declarar `trusted_proxies`.** Ahí
 * Caddy le cree al par todos los `X-Forwarded-*` y appendea: la cadena pasa a
 * tener dos entradas (los limitadores se degradan en silencio a `sin-ip`, donde
 * cualquiera puede agotarle el cupo al resto) y `X-Forwarded-Host` —que
 * `lib/tenant/desde-request.ts` lee antes que el Host para elegir tenant— pasa
 * a ser del cliente. Por eso el segundo caso estático fija la ausencia; el
 * comentario del Caddyfile explica por qué el arreglo de Cloudflare se hizo con
 * un matcher y no con esa opción.
 *
 * **Y a dónde va cada host.** Sobre el mismo bloque se mide que `www` redirige
 * al dominio principal en vez de llegar a la app —que lo trata como reservado y
 * da 404— y que el dominio principal y los negocios siguen llegando (ARA-2).
 *
 * Lo que NO cubre: que alguien ponga otro proxy delante de Caddy sin tocar este
 * archivo, ni que Docker entregue a Caddy la IP real del borde (lo hace por
 * IPv4 con el DNAT de iptables; se verifica en el deploy, ver
 * docs/runbook-stacks.md, *La IP del visitante*).
 */
const CADDYFILE = path.join(import.meta.dirname, '..', 'docker', 'Caddyfile')
const IMAGEN_PROD = 'arandano-caddy:2.11.4-cloudflare'
const IMAGEN_ECO = 'caddy:2.11.4-alpine'

const texto = readFileSync(CADDYFILE, 'utf8')

describe('el Caddyfile', () => {
  const lineas = texto
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))

  it('tiene los reverse_proxy que este check supone', () => {
    // Sin esto, un archivo vacío —o uno que dejó de tener proxies— pasaría el
    // caso de abajo en verde, que es el peor verde posible. Tres: localhost, y
    // las dos ramas (Cloudflare y directo) del site block de los clientes.
    expect(lineas.filter((l) => l.startsWith('reverse_proxy')).length).toBe(3)
  })

  it('no declara trusted_proxies, de lo que dependen los limitadores por IP y la elección de tenant', () => {
    expect(lineas.filter((l) => l.includes('trusted_proxies'))).toEqual([])
  })
})

/** Saca el site block de los clientes y lo deja servible sin DNS ni TLS. Cada
 *  reemplazo se comprueba: si el archivo cambia de forma y uno no matchea, el
 *  test tiene que fallar acá y no medir un bloque que ya no es el real. */
function sitioDeClientes(puerto: number, rangoExtra?: string): string {
  const inicio = texto.indexOf('\narandano.app, *.arandano.app {')
  if (inicio < 0) throw new Error('no encuentro el site block arandano.app, *.arandano.app')
  const fin = texto.indexOf('\n}', inicio + 1)
  let bloque = texto.slice(inicio + 1, fin + 2)

  const reemplazar = (de: RegExp | string, a: string) => {
    const nuevo = bloque.replace(de, a)
    if (nuevo === bloque) throw new Error(`el reemplazo ${String(de)} no matcheó`)
    bloque = nuevo
  }
  reemplazar('arandano.app, *.arandano.app {', `:${puerto} {`)
  reemplazar(/\n\ttls \{[\s\S]*?\n\t\}\n/, '\n')
  reemplazar(/app:3000/g, 'eco:3000')
  if (rangoExtra) reemplazar('@cloudflare remote_ip ', `@cloudflare remote_ip ${rangoExtra} `)
  return bloque
}

describe('el site block de los clientes, con Caddy de verdad', () => {
  const sufijo = randomBytes(4).toString('hex')
  const red = `arandano-test-caddy-${sufijo}`
  const proxy = `arandano-test-caddy-proxy-${sufijo}`
  const eco = `arandano-test-caddy-eco-${sufijo}`
  const cliente = `arandano-test-caddy-cliente-${sufijo}`
  let dir = ''
  let ipCliente = ''

  async function pedir(puerto: number, cabeceras: Record<string, string>, uri = '/'): Promise<Record<string, string>> {
    const args = ['exec', cliente, 'wget', '-qO-', '-T', '5']
    for (const [k, v] of Object.entries(cabeceras)) args.push('--header', `${k}: ${v}`)
    args.push(`http://${proxy}:${puerto}${uri}`)
    const { stdout } = await ejecutar('docker', args)
    return JSON.parse(stdout) as Record<string, string>
  }

  /** Status y Location, sin seguir la redirección: el `wget` de busybox la
   *  sigue siempre, y acá saldría a producción. Sólo sirve para lo que contesta
   *  Caddy mismo: `nc` cierra su lado al terminar de escribir, y Caddy cancela
   *  ahí lo que esté proxeando (el cuerpo llega vacío). */
  async function pedirSinSeguir(puerto: number, host: string, uri: string, metodo = 'GET') {
    const { stdout } = await ejecutar('docker', [
      'exec', cliente, 'sh', '-c',
      `printf '%s %s HTTP/1.1\\r\\nHost: %s\\r\\nContent-Length: 0\\r\\nConnection: close\\r\\n\\r\\n' "$1" "$2" "$3" | nc -w 5 "$4" "$5"`,
      'sh', metodo, uri, host, proxy, String(puerto),
    ])
    return {
      status: Number(stdout.split(' ')[1]),
      location: /^location: (.*)$/im.exec(stdout)?.[1].trim() ?? null,
    }
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'caddy-test-'))
    chmodSync(dir, 0o755)
    await ejecutar('docker', ['network', 'create', red])
    const { stdout: subred } = await ejecutar('docker', [
      'network', 'inspect', '-f', '{{(index .IPAM.Config 0).Subnet}}', red,
    ])

    // El eco devuelve lo que le llegó. `respond` con placeholders, sin nada
    // propio que pueda reescribir headers.
    writeFileSync(
      path.join(dir, 'eco'),
      '{\n\tadmin off\n}\n:3000 {\n\trespond `{"xff":"{http.request.header.X-Forwarded-For}","xfh":"{http.request.header.X-Forwarded-Host}","uri":"{http.request.uri}"}`\n}\n',
    )
    // :8080 confía en la subred del test (hace de Cloudflare); :8081 es el
    // bloque tal cual, donde el cliente es "cualquier IP de internet".
    writeFileSync(
      path.join(dir, 'proxy'),
      `{\n\tadmin off\n\tauto_https off\n}\n${sitioDeClientes(8080, subred.trim())}\n${sitioDeClientes(8081)}`,
    )

    const comun = ['run', '-d', '--network', red, '--memory=128m', '--cpus=0.25']
    await ejecutar('docker', [...comun, '--name', eco, '--network-alias', 'eco',
      '-v', `${path.join(dir, 'eco')}:/etc/caddy/Caddyfile:ro`, IMAGEN_ECO])
    await ejecutar('docker', [...comun, '--name', proxy,
      '-v', `${path.join(dir, 'proxy')}:/etc/caddy/Caddyfile:ro`, IMAGEN_PROD])
    await ejecutar('docker', [...comun, '--name', cliente, IMAGEN_ECO, 'sleep', '300'])
    const { stdout: ip } = await ejecutar('docker', [
      'inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', cliente,
    ])
    ipCliente = ip.trim()

    // Caddy tarda un momento en escuchar: hasta que el proxy conteste por el
    // eco, cualquier caso daría un falso rojo.
    for (let i = 0; ; i++) {
      try {
        await pedir(8081, {})
        break
      } catch (e) {
        if (i > 50) throw e
        await new Promise((r) => setTimeout(r, 200))
      }
    }
  }, 60_000)

  afterAll(async () => {
    await ejecutar('docker', ['rm', '-f', proxy, eco, cliente]).catch(() => {})
    await ejecutar('docker', ['network', 'rm', red]).catch(() => {})
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('desde un rango de Cloudflare, X-Forwarded-For es CF-Connecting-IP y nada más', async () => {
    const r = await pedir(8080, {
      'CF-Connecting-IP': '203.0.113.7',
      'X-Forwarded-For': '198.51.100.1',
    })
    expect(r.xff).toBe('203.0.113.7')
  })

  it('desde un rango de Cloudflare, X-Forwarded-Host lo sigue escribiendo Caddy', async () => {
    // Lo que se ganaba y se perdía con `trusted_proxies`: elegir tenant por
    // header. Con el matcher, el header que manda el cliente no pasa.
    const r = await pedir(8080, {
      'CF-Connecting-IP': '203.0.113.7',
      'X-Forwarded-Host': 'otro.arandano.app',
    })
    expect(r.xfh).toBe(`${proxy}:8080`)
  })

  it('desde un rango de Cloudflare sin CF-Connecting-IP, no llega IP (cae a sin-ip, nunca a una inventada)', async () => {
    const r = await pedir(8080, { 'X-Forwarded-For': '198.51.100.1' })
    expect(r.xff).toBe('')
  })

  it('desde una IP que no es de Cloudflare, un CF-Connecting-IP y un X-Forwarded-For falsos no llegan', async () => {
    const r = await pedir(8081, {
      'CF-Connecting-IP': '203.0.113.7',
      'X-Forwarded-For': '198.51.100.1',
      'X-Forwarded-Host': 'otro.arandano.app',
    })
    expect(r.xff).toBe(ipCliente)
    expect(r.xfh).toBe(`${proxy}:8081`)
  })

  // Las dos ramas: 8080 es el tráfico real, que entra por Cloudflare, y 8081
  // un request directo al origen.
  describe.each([
    ['desde un rango de Cloudflare', 8080],
    ['desde una IP que no es de Cloudflare', 8081],
  ])('%s', (_, puerto) => {
    it.each([
      ['/', 'https://arandano.app/'],
      ['/registro', 'https://arandano.app/registro'],
      ['/registro?utm_source=x&b=a%20b', 'https://arandano.app/registro?utm_source=x&b=a%20b'],
    ])('www%s redirige de forma permanente a %s', async (uri, destino) => {
      const r = await pedirSinSeguir(puerto, 'www.arandano.app', uri)
      expect(r.status).toBe(308)
      expect(r.location).toBe(destino)
    })

    it.each(['arandano.app', 'flor.arandano.app', 'wwwx.arandano.app'])(
      '%s sigue llegando a la app, con su host, su ruta y sus parámetros',
      async (host) => {
        const r = await pedir(puerto, { Host: host }, '/registro?utm_source=x&b=a%20b')
        expect(r.xfh).toBe(host)
        expect(r.uri).toBe('/registro?utm_source=x&b=a%20b')
      },
    )
  })

  it('un POST a www también redirige con 308, que conserva el método', async () => {
    const r = await pedirSinSeguir(8080, 'www.arandano.app', '/api/x', 'POST')
    expect(r.status).toBe(308)
    expect(r.location).toBe('https://arandano.app/api/x')
  })
})
