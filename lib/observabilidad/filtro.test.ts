import { readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { filtrarEvento, limpiarTexto, PANTALLAS, patronDeRuta } from './filtro'

describe('limpiarTexto', () => {
  it('tapa emails y números largos, con o sin separadores', () => {
    expect(limpiarTexto('no existe ana.perez@gmail.com')).toBe('no existe [email]')
    expect(limpiarTexto('dni 30111222 tel +54 9 11 3267-2973')).toBe('dni [número] tel +[número]')
    expect(limpiarTexto('cuit 20-30111222-3')).toBe('cuit [número]')
    expect(limpiarTexto('dni 30.111.222')).toBe('dni [número]')
  })

  it('deja los números cortos, que son los que explican un error', () => {
    expect(limpiarTexto('HTTP 500 en 1200 ms')).toBe('HTTP 500 en 1200 ms')
  })

  it('recorta los mensajes enormes', () => {
    expect(limpiarTexto('x'.repeat(5000))).toHaveLength(2000)
  })
})

describe('patronDeRuta', () => {
  it('cambia los ids por el patrón y nunca devuelve una ruta cruda', () => {
    expect(patronDeRuta('/clientes/0198c1')).toBe('/clientes/[id]')
    expect(patronDeRuta('/servicio-tecnico/0198c1/ticket')).toBe('/servicio-tecnico/[id]/ticket')
    expect(patronDeRuta('/clientes/')).toBe('/clientes')
    expect(patronDeRuta('/clientes/juan-perez/otra')).toBe('[desconocida]')
  })

  it('una ruta fija le gana a la dinámica', () => {
    expect(patronDeRuta('/inventario/nuevo')).toBe('/inventario/nuevo')
  })

  it('conoce todas las pantallas del repo: una nueva hay que sumarla a PANTALLAS', () => {
    const raiz = path.resolve(import.meta.dirname, '../../app')
    const reales = readdirSync(raiz, { recursive: true, encoding: 'utf8' })
      .filter((f) => path.basename(f) === 'page.tsx')
      .map((f) => '/' + path.dirname(f).split(path.sep).filter((s) => s !== '.' && !s.startsWith('(')).join('/'))
    expect([...PANTALLAS].sort()).toEqual(reales.sort())
  })
})

describe('filtrarEvento', () => {
  const excepcion = (extra: Record<string, unknown> = {}) => ({
    event: '$exception',
    uuid: 'u1',
    properties: {
      token: 'phc_x',
      distinct_id: 't1',
      tenant_id: 't1',
      $current_url: 'https://flor.arandano.app/clientes/0198c1?buscar=ana',
      $exception_list: [
        {
          type: 'TypeError',
          value: 'falló con ana@gmail.com',
          stacktrace: {
            type: 'raw',
            frames: [
              { filename: 'https://flor.arandano.app/clientes/0198c1?buscar=ana', function: 'f', lineno: 3 },
              { filename: 'https://flor.arandano.app/_next/static/chunks/a.js?dpl=1', lineno: 1, vars: { dni: '1' } },
            ],
          },
        },
      ],
      ...extra,
    },
  })

  it('descarta los eventos que no están en la lista', () => {
    expect(filtrarEvento({ event: '$autocapture', properties: {} })).toBeNull()
    expect(filtrarEvento(null)).toBeNull()
  })

  it('sólo deja propiedades conocidas y tira $set, que copia la URL inicial', () => {
    const evento = filtrarEvento({
      ...excepcion({ $elements: ['Ana Pérez'], $referrer: 'https://x/ana', $title: 'Ana Pérez' }),
      $set: { $current_url: 'https://flor.arandano.app/clientes/0198c1' },
      $set_once: { $initial_current_url: 'https://flor.arandano.app/clientes/0198c1' },
    })!
    expect(evento.properties).toMatchObject({ token: 'phc_x', distinct_id: 't1', tenant_id: 't1' })
    const texto = JSON.stringify(evento)
    for (const dato of ['Ana', 'ana', '0198c1', 'dni', '$set', '$elements']) expect(texto).not.toContain(dato)
  })

  it('la URL y los frames salen con el patrón, y los chunks quedan enteros para los source maps', () => {
    const evento = filtrarEvento(excepcion())!
    expect(evento.properties.$current_url).toBe('https://flor.arandano.app/clientes/[id]')
    const [e] = evento.properties.$exception_list as { stacktrace: { frames: { filename: string }[] } }[]
    expect(e.stacktrace.frames.map((f) => f.filename)).toEqual([
      'https://flor.arandano.app/clientes/[id]',
      'https://flor.arandano.app/_next/static/chunks/a.js',
    ])
  })

  it('el token de confirmación del registro no sale en la URL', () => {
    const evento = filtrarEvento(
      excepcion({ $current_url: 'https://arandano.app/registro/confirmar?token=secreto', $exception_list: [] }),
    )!
    expect(evento.properties.$current_url).toBe('https://arandano.app/registro/confirmar')
    expect(JSON.stringify(evento)).not.toContain('secreto')
  })

  it('omite el mensaje de validación de Prisma, también cuando viene como causa', () => {
    const evento = filtrarEvento(
      excepcion({
        $exception_list: [
          { type: 'Error', value: 'arriba' },
          { type: 'PrismaClientValidationError', value: 'create({ nombre: "Ana" })' },
        ],
      }),
    )!
    expect(JSON.stringify(evento)).not.toContain('Ana')
    expect(JSON.stringify(evento)).toContain('arriba')
  })

  it('deja pasar lo que PostHog necesita para aplicar los source maps', () => {
    const evento = filtrarEvento(
      excepcion({
        $release_id: 'r1',
        $exception_list: [{ type: 'Error', value: 'x', stacktrace: { type: 'raw', frames: [{ chunk_id: 'c1' }] } }],
      }),
    )!
    expect(evento.properties.$release_id).toBe('r1')
    expect(JSON.stringify(evento.properties.$exception_list)).toContain('"chunk_id":"c1"')
  })

  it('una visita del sitio lleva el origen y la ruta como patrón, sin el token ni datos de contacto', () => {
    const evento = filtrarEvento({
      event: '$pageview',
      properties: {
        $pathname: '/registro/confirmar',
        $current_url: 'https://arandano.app/registro/confirmar?token=secreto',
        $referrer: 'https://www.google.com/search?q=ana',
        $referring_domain: 'www.google.com',
        utm_source: 'ana@gmail.com',
        utm_campaign: 'x'.repeat(500),
        title: 'Ana',
      },
    })!
    expect(evento.properties).toEqual({
      $pathname: '/registro/confirmar',
      $current_url: 'https://arandano.app/registro/confirmar',
      $referring_domain: 'www.google.com',
      utm_source: '[email]',
      utm_campaign: 'x'.repeat(100),
    })
    expect(filtrarEvento({ event: '$pageview', properties: { $pathname: '/clientes/0198c1' } })!.properties).toEqual({
      $pathname: '/clientes/[id]',
    })
  })

  it('una pantalla vista no lleva la URL, que ya es la de la pantalla siguiente', () => {
    const propias = { pantalla: '/clientes/[id]', segundos: 12, tramo: 1, plan: 'Negocio', rol: 'DUENO', canario: false, usuario_id: 'u1' }
    const evento = filtrarEvento({
      event: 'pantalla_vista',
      properties: { ...propias, email: 'flor@a.com', nombre: 'Flor', $pathname: '/ventas/0198c1', $current_url: 'https://flor.arandano.app/ventas/0198c1' },
    })!
    expect(evento.properties).toEqual(propias)
  })

  it('los formularios enviados no llevan el contacto', () => {
    for (const event of ['lead_enviado', 'registro_enviado']) {
      expect(filtrarEvento({ event, properties: { plan: 'Negocio', contacto: '1122223333', email: 'a@b.com' } })!.properties)
        .toEqual({ plan: 'Negocio' })
    }
  })

  it('respeta las rutas de archivo del servidor', () => {
    const evento = filtrarEvento(
      excepcion({
        $exception_list: [
          { type: 'Error', value: 'x', stacktrace: { type: 'raw', frames: [{ filename: '/app/lib/db.ts', lineno: 33 }] } },
        ],
      }),
    )!
    expect(JSON.stringify(evento)).toContain('/app/lib/db.ts')
  })
})
