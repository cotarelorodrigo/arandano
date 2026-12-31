import type { Metadata } from 'next'
import { notFound, forbidden, redirect } from 'next/navigation'
import { tenantDelRequest } from '@/lib/tenant/desde-request'
import { origenDelApex, piezasDeOrigen } from '@/lib/auth/origen'
import { exigirSesion } from '@/lib/auth/sesion'
import { destinoAlEntrar } from '@/lib/auth/destino'
import { funcionesDelRequest } from '@/lib/planes/del-request'
import { Seguimiento } from '@/components/observabilidad/seguimiento'
import { Landing } from '@/app/sitio/landing'
import type { BaseDeTenant } from '@/app/sitio/entrar'
import type { IncluyeDePlanes, PreciosDeLista } from '@/app/sitio/datos'
import { preciosDePlanes } from '@/lib/suscripcion/precios'
import { log } from '@/lib/observabilidad/log'
import { incluyeDePlanes } from '@/lib/planes/para-precios'

const TITULO = 'Arándano — el sistema para tu negocio'
// Sin "facturación" mientras ARCA esté en lib/planes/proximamente.ts: acá no hay
// dónde colgar la marca, y es lo que se lee en Google y al compartir el link.
const DESCRIPCION =
  'Ventas, stock, caja en pesos y dólares y un bot que atiende por WhatsApp. ' +
  'Para cualquier negocio argentino, en un solo lugar.'

/**
 * El ápex se indexa; una página de tenant NO.
 *
 * Un local no quiere su punto de venta en Google, y hasta este ciclo nada lo
 * impedía. Se decide acá y no con un `Disallow` en app/robots.ts, que impediría
 * entrar a la página y por lo tanto leer este `noindex`: la URL se podría listar
 * igual. `test/indexacion.test.ts` lo fija.
 */
export async function generateMetadata(): Promise<Metadata> {
  const resolucion = await tenantDelRequest()

  if (resolucion.tipo !== 'apex') {
    return { robots: { index: false, follow: false } }
  }

  return {
    // Sin esto, Next no puede convertir app/opengraph-image.tsx en una URL
    // absoluta de og:image y cae al fallback http://localhost:3000 — inalcanzable
    // desde afuera del contenedor para WhatsApp, Instagram o cualquier crawler.
    // Confirmado sirviendo esta misma ruta con y sin esta línea: sin ella,
    // og:image sale con el host interno; con ella, con el dominio real.
    //
    // Va en esta rama y no en el layout raíz a propósito: esta base es la del
    // ápex, y una página de tenant vive en un subdominio, así que ahí sería la
    // equivocada. Las páginas de tenant no tienen imagen social ni se indexan
    // (ver la rama de arriba), así que no la necesitan.
    //
    // Sale de origenDelApex() y no de un `https://` cableado con DOMINIO_BASE:
    // son las mismas piezas que usa el link de "Ya tengo cuenta" más abajo, y por
    // el mismo motivo. Con el protocolo y el puerto cableados, en dev el
    // og:image resolvía a https://dev.arandano.app/opengraph-image —sin puerto
    // y por HTTPS—, o sea inalcanzable: pegar el ápex de dev en un WhatsApp
    // daba una vista previa rota. En producción no cambia nada, que es lo que
    // se quiere: ahí el protocolo ya es https y PUERTO_PUBLICO no está definida.
    metadataBase: new URL(await origenDelApex()),
    // Sólo en esta rama y nunca en el layout raíz: ahí la heredarían los
    // locales. Relativa: la completa metadataBase.
    alternates: { canonical: '/' },
    title: TITULO,
    description: DESCRIPCION,
    openGraph: { title: TITULO, description: DESCRIPCION, type: 'website' },
  }
}

// Redundante con el headers() de tenantDelRequest, que ya obliga a render
// dinámico, y puesto igual: si algún día esta página deja de resolver tenant,
// la marca tiene que sobrevivir al cambio. Una página de tenant cacheada y
// servida a otro tenant es una fuga de datos entre clientes.
export const dynamic = 'force-dynamic'

// Sincrónico a propósito, con `base` ya resuelto por Home: si esta función
// fuera async, el elemento que devuelve Home dejaría de poder renderizarse con
// renderToStaticMarkup, que es el único método de render que tienen los tests
// de este repo (no hay jsdom). El await vive en Home, que ya era async.
function PaginaApex({
  base,
  precios,
  incluye,
}: {
  base: BaseDeTenant
  precios: PreciosDeLista
  incluye: IncluyeDePlanes
}) {

  // Sin default: un wa.me con un número vacío manda a la nada, y un número
  // inventado manda al WhatsApp de un desconocido. Si falta, la landing sale
  // sin el link.
  const whatsapp = process.env.WHATSAPP_CONTACTO ?? ''

  return (
    <>
      <Landing base={base} whatsapp={whatsapp} precios={precios} incluye={incluye} />
      <Seguimiento medir="sitio" />
    </>
  )
}

/**
 * Los precios de la landing, de `precios_de_plan`: lo que se cobra, y el único
 * lugar donde vive el número (spec 2026-12-02-suscripcion-mercado-pago,
 * "Subir un precio").
 *
 * SIN CACHÉ: la página ya es dinámica (ver `dynamic` arriba) y esto es una
 * consulta de tres planes por visita, contra la base que está en la misma
 * máquina. Un caché pediría además invalidarlo cuando una suba entra en
 * vigencia — y una suba entra por el paso del tiempo, no por una escritura,
 * así que no hay ningún evento del que colgar la invalidación.
 *
 * Si la lectura tira (la base no responde, o un plan activo sin precio
 * vigente, que `preciosDePlanes` hace explotar a propósito), la landing sale
 * igual sin las tarjetas con precio y el error queda en el log: es la portada
 * del producto y se indexa, y una tarjeta de plan es accesoria al resto de ella.
 * Mismo criterio que los avisos de cobro en app/(app)/layout.tsx.
 */
async function preciosDeLaLanding(ahora: Date): Promise<PreciosDeLista> {
  try {
    const planes = await preciosDePlanes(ahora)
    return Object.fromEntries(planes.map((p) => [p.clave, { monto: p.vigente, planId: p.planId }]))
  } catch (e) {
    log.error('la landing no pudo leer los precios de los planes', {}, e)
    return {}
  }
}

/**
 * Lo que da cada plan, del catálogo de funciones (`incluyeDePlanes`): la
 * tarjeta lista lo mismo que el servidor hace cumplir.
 *
 * Mismo criterio que los precios, y por el mismo motivo: si la lectura tira,
 * la landing sale igual y cada tarjeta sin lista, con el error en el log. Una
 * lista vacía es peor que una lista, pero mejor que una página caída — y
 * inventar una a mano sería volver a prometer lo que la base no dice.
 */
async function incluyeDeLaLanding(ahora: Date): Promise<IncluyeDePlanes> {
  try {
    return await incluyeDePlanes(ahora)
  } catch (e) {
    log.error('la landing no pudo leer lo que incluye cada plan', {}, e)
    return {}
  }
}

/**
 * `/` no es una pantalla: es la aplicación abierta en la pestaña por defecto.
 *
 * Para un tenant con sesión esto redirige y no renderiza nada. El destino
 * depende del rol —`destinoAlEntrar`, lib/auth/destino.ts—: un `DUENO` cae en
 * /dashboard (o en /vender si su plan no trae `reportes`), un `EMPLEADO` en
 * /vender. En cualquiera de los dos, el shell de
 * app/(app)/layout.tsx pone la navegación, la identidad y el contexto.
 *
 * El ápex se queda: llega por DNS y no por path, así que no hay forma de
 * sacarlo a otra ruta. Eso es lo que impide que este archivo viva bajo (app).
 */
export default async function Home() {
  const resolucion = await tenantDelRequest()

  if (resolucion.tipo === 'apex') {
    // Las tres piezas con las que se direcciona un tenant, de la misma función
    // que arma el baseURL de Better Auth: el link de "Ya tengo cuenta" tiene
    // que llevar el protocolo y el puerto de ESTE entorno, no un https://
    // cableado que en dev apunta a una dirección que no existe.
    //
    // piezasDeOrigen() también tira si falta DOMINIO_BASE, igual que
    // tenantDelRequest(), así que acá no hay ningún caso nuevo que atajar.
    const { protocolo, dominioBase, puerto } = await piezasDeOrigen()
    const ahora = new Date()
    const [precios, incluye] = await Promise.all([preciosDeLaLanding(ahora), incluyeDeLaLanding(ahora)])
    return <PaginaApex base={{ protocolo, dominio: dominioBase, puerto }} precios={precios} incluye={incluye} />
  }

  // notFound() y forbidden() están tipadas como `never`, así que TypeScript
  // angosta `resolucion` a la variante 'tenant' de acá para abajo solo.
  if (resolucion.tipo !== 'tenant') notFound()

  // ANTES del redirect, y no es cuestión de estilo: un tenant suspendido tiene
  // que ver el 403 y no ser mandado a su destino habitual para que ahí lo
  // rebote otra cosa sin decirle por qué.
  //
  // Sólo la suspensión MANUAL: la suspensión por falta de pago sigue de largo
  // a exigirSesion, que manda al dueño a /suscripcion y le da 403 al empleado
  // (decisión 11 del spec de suscripción).
  if (resolucion.tenant.acceso === 'suspendido') forbidden()

  // El guard se llama acá a mano porque esta página no vive bajo (app) — el
  // ápex entra por la misma ruta y no tiene sesión. Está declarada en
  // test/rutas-con-guard.test.ts con esa razón escrita.
  const sesion = await exigirSesion()

  // El destino también depende de si el plan trae `reportes` (ver destinoAlEntrar).
  const funciones = await funcionesDelRequest(resolucion.tenant)
  redirect(destinoAlEntrar(sesion.usuario.rol, funciones.tiene('reportes')))
}
