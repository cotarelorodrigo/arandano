/**
 * Probar el bot contra el catálogo real de un tenant, sin WhatsApp:
 * `npm run bot:probar -- --subdominio=canario "¿tenés fundas de iPhone?"`
 *
 * **Por qué existe.** Ningún test del gate llama al modelo: no puede depender de
 * una API externa ni gastar plata en cada corrida (ver el spec del ciclo). Eso
 * deja sin verificar exactamente lo que ningún test puede juzgar igual —si la
 * respuesta que escribe el bot sirve— y esa verificación la tiene que hacer una
 * persona leyendo. Éste es el comando para hacerla.
 *
 * **Corta el circuito antes de WhatsApp, a propósito.** Llama a `responder()`
 * directo, así que NO hace falta ni cuenta de Kapso, ni número conectado, ni
 * túnel público, ni firma: alcanza con `OPENROUTER_API_KEY`. Lo que se ejercita
 * de verdad es lo que sólo se puede ver corriéndolo: si el modelo llama a la
 * herramienta cuando tiene que llamarla, si el precio que dice es el del
 * catálogo, si inventa disponibilidad, y si contesta en tres renglones o en un
 * ensayo. El transporte ya está cubierto por los tests del webhook.
 *
 * **Sólo dev.** No escribe nada: no guarda mensajes ni toca el bot del tenant.
 * Lee el catálogo y la información del local, y nada más.
 */
import { pool } from '@/lib/db'
import { resolverTenant } from '@/lib/tenant/resolver'
import { prismaParaTenant } from '@/lib/tenant/prisma'
import { responder, modeloConfigurado, MODELO, MODELO_DE_RESPALDO } from '@/lib/bot/agente'
import { pareceCodigo, NO_PUEDO_RESPONDER } from '@/lib/bot/tema'
import { datoInventado, TRASPASO_POR_DATO } from '@/lib/bot/datos'
import { esCastellano, TRASPASO_POR_IDIOMA } from '@/lib/bot/idioma'
import type { TurnoDelHistorial } from '@/lib/bot/agente'

const USO = `uso: npm run bot:probar -- --subdominio=<sub> "<mensaje>" ["<respuesta previa>" "<mensaje>"...]

Los mensajes van alternados empezando por el cliente, así se puede probar una
conversación de varios turnos y no sólo la primera pregunta:

  npm run bot:probar -- --subdominio=canario "hola" "¡Hola! ¿En qué te ayudo?" "tenés fundas?"`

function parsear(argv: string[]): { subdominio: string; mensajes: string[] } | { error: string } {
  let subdominio = ''
  const mensajes: string[] = []
  for (const arg of argv) {
    if (arg.startsWith('--subdominio=')) subdominio = arg.slice('--subdominio='.length)
    else if (arg.startsWith('--')) return { error: `opción desconocida: ${arg}` }
    else mensajes.push(arg)
  }
  if (!subdominio) return { error: 'falta --subdominio' }
  if (mensajes.length === 0) return { error: 'falta el mensaje del cliente' }
  if (mensajes.length % 2 === 0) {
    return { error: 'los mensajes van alternados y el último tiene que ser del cliente' }
  }
  return { subdominio, mensajes }
}

const parsed = parsear(process.argv.slice(2))
if ('error' in parsed) {
  console.error(`error: ${parsed.error}\n\n${USO}`)
  process.exit(1)
}

if (!modeloConfigurado()) {
  console.error(
    'error: falta OPENROUTER_API_KEY.\n\n' +
      'Es la única credencial que este comando necesita — no hace falta Kapso ni\n' +
      'un número conectado. Exportala y volvé a correrlo:\n\n' +
      '  export OPENROUTER_API_KEY=sk-or-...\n',
  )
  process.exit(1)
}

const tenant = await resolverTenant(parsed.subdominio)
if (!tenant) {
  console.error(`error: no existe ningún tenant con el subdominio "${parsed.subdominio}".`)
  process.exit(1)
}

const bot = await prismaParaTenant(tenant.id).botDeWhatsapp.findUnique({
  where: { tenantId: tenant.id },
  select: { aQueSeDedica: true, instrucciones: true, modo: true },
})

// Un texto de ejemplo cuando el local todavía no cargó el suyo: sin esto, la
// primera prueba de cualquiera sería contra un bot que no sabe nada del local y
// contesta "no lo tengo" a todo, que se lee como que el bot está roto.
const DE_EJEMPLO = [
  'Abrimos de lunes a viernes de 9 a 18 y sábados de 9 a 13.',
  'Estamos en Av. Siempreviva 742, a dos cuadras de la estación.',
  'Hacemos envíos a todo el país por correo.',
].join('\n')

const instrucciones = bot?.instrucciones?.trim() || DE_EJEMPLO

// A qué se dedica el local NO se completa con un ejemplo: es justamente lo que
// se está probando, así que inventarlo taparía el caso que importa —cómo
// contesta un local que todavía no lo cargó— y mostraría una respuesta que
// ningún cliente va a recibir.
const aQueSeDedica = bot?.aQueSeDedica?.trim() ?? ''

// Los mensajes vienen alternados empezando por el cliente, así que el último es
// siempre suyo y los anteriores son el historial.
const previos = parsed.mensajes.slice(0, -1)
const mensaje = parsed.mensajes[parsed.mensajes.length - 1]!
const historial: TurnoDelHistorial[] = previos.map((texto, i) => ({
  rol: i % 2 === 0 ? 'cliente' : 'bot',
  texto,
}))

console.log(`local:   ${tenant.nombre} (${parsed.subdominio})`)
console.log(`modelo:  ${MODELO}`)
console.log(`dedica:  ${aQueSeDedica || '(vacío: el bot va a decir sólo "un comercio")'}`)
console.log(
  `info:    ${bot?.instrucciones?.trim() ? 'la que cargó el local' : 'de ejemplo (el local no cargó la suya)'}`,
)
if (bot && bot.modo !== 'TODOS') {
  const estado = bot.modo === 'PRUEBA' ? 'EN PRUEBA' : 'APAGADO'
  console.log(`aviso:   el bot está ${estado}; esto lo corre igual, sin tocar ese estado.`)
}
console.log('')

for (const turno of historial) {
  console.log(`${turno.rol === 'cliente' ? 'cliente' : 'bot    '}: ${turno.texto}`)
}
console.log(`cliente: ${mensaje}`)

const arranque = Date.now()
const { texto: respuesta, articulos, busquedas, respaldo, sinResolver } = await responder({
  tenantId: tenant.id,
  nombreLocal: tenant.nombre,
  aQueSeDedica,
  instrucciones,
  historial,
  mensaje,
})
const tardo = ((Date.now() - arranque) / 1000).toFixed(1)

console.log(`bot    : ${respuesta || '(no dijo nada)'}`)
if (sinResolver) {
  console.log(`SIN RESOLVER (${sinResolver}): el modelo no llegó a contestar; va el traspaso de arriba.`)
}
if (respaldo) {
  console.log(`modelo : ${MODELO_DE_RESPALDO} (respaldo pago: el gratuito falló con ${respaldo.status ?? 'un error sin status'})`)
}
console.log(
  `leyó   : ${busquedas === 0 ? '(no buscó)' : articulos.length ? articulos.map((a) => `${a.nombre} ${a.precio} ${a.disponibilidad ?? 'servicio'}`).join(' | ') : `(${busquedas} búsqueda${busquedas > 1 ? 's' : ''}, sin resultados)`}`,
)

// Las mismas guardas, en el mismo orden, que lib/bot/procesar.ts: lo que el
// cliente recibiría de verdad.
const inventado = datoInventado({
  respuesta,
  articulos,
  instrucciones,
  dichosAntes: historial.filter((t) => t.rol === 'bot').map((t) => t.texto),
})
const guarda = !respuesta
  ? null
  : pareceCodigo(respuesta)
    ? ['tema (parece código)', NO_PUEDO_RESPONDER]
    : inventado
      ? [`datos (${inventado})`, TRASPASO_POR_DATO]
      : !esCastellano(respuesta)
        ? ['idioma', TRASPASO_POR_IDIOMA]
        : null
if (guarda) {
  console.log(`FRENADA: guarda de ${guarda[0]}. El cliente recibiría: ${guarda[1]}`)
}
console.log('')
console.log(`(${tardo}s)`)

await pool.end()
