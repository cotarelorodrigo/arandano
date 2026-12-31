/**
 * Qué puede salir hacia PostHog. Es una lista PERMITIDA a propósito: un evento
 * o una propiedad que el SDK agregue en una versión nueva no sale hasta que
 * alguien lo sume acá. Lo usan el navegador (`navegador.ts`) y el servidor
 * (`iniciar-errores.ts`), así que no importa nada de ninguno de los dos.
 *
 * La regla que cuida: a un tercero no viajan datos de los clientes de un local
 * (nombre, DNI, CUIT, teléfono), ni el email o el nombre de quien lo usa. Ids de
 * tenant y de usuario sí.
 */

const MAX_MENSAJE = 2000

/**
 * Los errores de validación de Prisma copian la invocación entera en el
 * mensaje —con los valores de los argumentos—, así que pueden llevar datos de
 * un cliente del local. De esos va sólo el tipo. El resto de los errores de
 * Prisma (P2002 y compañía) nombran campos, no valores.
 */
export const ERRORES_CON_DATOS: ReadonlySet<string> = new Set(['PrismaClientValidationError'])
export const MENSAJE_OMITIDO = '[omitido: puede contener datos de la query]'

/** Tapa emails y corridas de 7 dígitos o más (DNI, CUIT, teléfono, IMEI). */
export function limpiarTexto(texto: string): string {
  return texto
    .slice(0, MAX_MENSAJE)
    .replace(/[^\s@"'<>()]+@[^\s@"'<>()]+\.[a-z]{2,}/gi, '[email]')
    .replace(/\d(?:[ .-]?\d){6,}/g, '[número]')
}

/** Todas las pantallas. `filtro.test.ts` falla si falta o sobra alguna. */
export const PANTALLAS = [
  '/',
  '/bot',
  '/caja',
  '/clientes',
  '/clientes/[id]',
  '/dashboard',
  '/facturacion',
  '/formas-de-pago',
  '/inventario',
  '/inventario/[id]',
  '/inventario/nuevo',
  '/login',
  '/plan-canje',
  '/plan-canje/valores',
  '/registro',
  '/registro/confirmar',
  '/servicio-tecnico',
  '/servicio-tecnico/[id]',
  '/servicio-tecnico/[id]/ticket',
  '/servicio-tecnico/nuevo',
  '/sin-conexion',
  '/suscripcion',
  '/usuarios',
  '/vender',
  '/ventas',
  '/ventas/[id]',
] as const

/** `/clientes/0198…` → `/clientes/[id]`. Lo que no conoce no sale crudo. */
export function patronDeRuta(ruta: string): string {
  const limpia = ruta.replace(/\/+$/, '') || '/'
  const fija = PANTALLAS.find((p) => p === limpia)
  if (fija) return fija
  const partes = limpia.split('/')
  const dinamica = PANTALLAS.find((p) => {
    const patron = p.split('/')
    return patron.length === partes.length && patron.every((s, i) => s.startsWith('[') || s === partes[i])
  })
  return dinamica ?? '[desconocida]'
}

/**
 * Una URL de página sale con el patrón y sin querystring; un chunk de `/_next/`
 * sale entero, porque es con lo que PostHog busca el source map. Lo que no es
 * una URL (rutas de archivo del servidor, `node:internal`) queda igual.
 */
function limpiarUrl(url: string): string {
  if (!/^https?:\/\//.test(url)) return url
  try {
    const { origin, pathname } = new URL(url)
    return origin + (pathname.startsWith('/_next/') ? pathname : patronDeRuta(pathname))
  } catch {
    return '[desconocida]'
  }
}

type Objeto = Record<string, unknown>
const esObjeto = (v: unknown): v is Objeto => typeof v === 'object' && v !== null && !Array.isArray(v)

function elegir(origen: Objeto, claves: readonly string[]): Objeto {
  return Object.fromEntries(claves.filter((c) => origen[c] !== undefined).map((c) => [c, origen[c]]))
}

// Sin `context_line`, `pre_context` ni `post_context`, que posthog-node agrega
// leyendo el archivo: es código fuente, y con archivo y línea alcanza.
const CAMPOS_DE_FRAME = [
  'platform', 'filename', 'function', 'module', 'lineno', 'colno', 'in_app', 'chunk_id',
] as const

function limpiarExcepcion(cruda: unknown): Objeto | null {
  if (!esObjeto(cruda)) return null
  const tipo = String(cruda.type ?? 'Error')
  const salida: Objeto = {
    ...elegir(cruda, ['mechanism', 'module', 'thread_id']),
    type: tipo,
    value: ERRORES_CON_DATOS.has(tipo) ? MENSAJE_OMITIDO : limpiarTexto(String(cruda.value ?? '')),
  }
  const stack = cruda.stacktrace
  if (esObjeto(stack) && Array.isArray(stack.frames)) {
    salida.stacktrace = {
      type: stack.type,
      frames: stack.frames.filter(esObjeto).map((f) => {
        const frame = elegir(f, CAMPOS_DE_FRAME)
        if (typeof frame.filename === 'string') frame.filename = limpiarUrl(frame.filename)
        return frame
      }),
    }
  }
  return salida
}

const EVENTOS: ReadonlySet<string> = new Set([
  '$exception',
  // El sitio público (ver sitio.ts).
  '$pageview', 'clic_sitio', 'lead_enviado', 'registro_enviado',
  // Las pantallas de la plataforma (ver pantallas.ts).
  'pantalla_vista',
])

/** Las escribe quien arma el link, así que pueden traer cualquier cosa. */
export const UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const
const MAX_UTM = 100

const PROPIEDADES = [
  // Lo que PostHog necesita para aceptar y agrupar el evento.
  'token', 'distinct_id', '$insert_id', '$time', '$lib', '$lib_version', '$session_id', '$window_id',
  '$process_person_profile', '$geoip_disable', '$is_server',
  '$exception_level', '$exception_handled', '$exception_fingerprint',
  // La versión con la que se buscan los source maps; la inyecta `hog` en el build.
  '$release_id',
  // El equipo desde el que se usa.
  '$browser', '$browser_version', '$os', '$os_version', '$device_type',
  '$screen_width', '$screen_height', '$viewport_width', '$viewport_height',
  // De dónde vino la visita: el dominio, nunca la URL entera (`$referrer`).
  '$host', '$referring_domain',
  // Lo nuestro.
  'clic', 'lugar', 'plan', 'segundos', 'tramo', 'canario',
  'pantalla', 'tenant_id', 'usuario_id', 'rol', 'version', 'origen',
  'http.request.method', 'http.route', 'next.route_type',
] as const

/**
 * El `before_send` de los dos SDK. Devuelve null para descartar el evento, y
 * también si algo sale mal: ante la duda no se manda.
 */
export function filtrarEvento<T extends { event: string; properties?: Record<string, unknown> }>(
  evento: T | null,
): (T & { properties: Record<string, unknown> }) | null {
  if (!evento || !EVENTOS.has(evento.event)) return null
  try {
    const crudas = evento.properties ?? {}
    const properties = elegir(crudas, PROPIEDADES)
    if (typeof crudas.$current_url === 'string') properties.$current_url = limpiarUrl(crudas.$current_url)
    if (typeof crudas.$pathname === 'string') properties.$pathname = patronDeRuta(crudas.$pathname)
    if (evento.event === 'pantalla_vista') {
      // Sale al dejar la pantalla: la URL ya es la de la siguiente.
      delete properties.$pathname
      delete properties.$current_url
    }
    for (const utm of UTM) {
      if (typeof crudas[utm] === 'string') properties[utm] = limpiarTexto(crudas[utm]).slice(0, MAX_UTM)
    }
    if (Array.isArray(crudas.$exception_list)) {
      properties.$exception_list = crudas.$exception_list.map(limpiarExcepcion).filter((e) => e !== null)
    }
    const salida = { ...evento, properties } as T & { properties: Record<string, unknown> } & Objeto
    delete salida.$set
    delete salida.$set_once
    return salida
  } catch {
    return null
  }
}
