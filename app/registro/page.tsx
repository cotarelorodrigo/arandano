import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import type { ClavePlan } from '@/generated/prisma/enums'
import { tenantDelRequest } from '@/lib/tenant/desde-request'
import { origenDelApex, piezasDeOrigen } from '@/lib/auth/origen'
import { preciosDePlanes } from '@/lib/suscripcion/precios'
import { largosDeClave } from '@/lib/registro/clave'
import { LARGO_MAXIMO_NOMBRE } from '@/lib/registro/registrar'
import { log } from '@/lib/observabilidad/log'
import { PLANES } from '@/app/sitio/datos'
import { incluyeDePlanes } from '@/lib/planes/para-precios'
import { DIAS_DE_TRIAL } from '@/lib/suscripcion/acceso'
import { alt, contentType, size } from '@/app/opengraph-image'
import { Seguimiento } from '@/components/observabilidad/seguimiento'
import { MarcoDeRegistro } from './marco'
import { FormularioDeRegistro, type PlanOfrecido } from './formulario'

// Resuelve el host en cada request (sólo existe en el ápex) y lee los precios
// vigentes: nada de esto se puede hornear en el build. Además lo exige
// test/prerender.test.ts para toda página.
export const dynamic = 'force-dynamic'

/**
 * Se indexa, junto con la portada (ver app/sitemap.ts). La canónica junta en
 * una sola página las variantes `?plan=<id>` que enlaza la landing.
 *
 * Fuera del ápex esta ruta es un 404: ni canónica ni base, que serían las de
 * otro dominio.
 */
export async function generateMetadata(): Promise<Metadata> {
  const textos: Metadata = {
    title: 'Crear tu negocio — Arándano',
    description: `Probá Arándano ${DIAS_DE_TRIAL} días gratis, sin tarjeta.`,
  }

  const resolucion = await tenantDelRequest()
  if (resolucion.tipo !== 'apex') return textos

  return {
    ...textos,
    metadataBase: new URL(await origenDelApex()),
    alternates: { canonical: '/registro' },
    // La imagen de app/opengraph-image.tsx se declara acá aunque ya se herede:
    // Next la vuelve absoluta al resolver el segmento raíz, que no tiene
    // metadataBase, y la página la recibe con http://localhost:… ya escrito. El
    // metadataBase de arriba sólo alcanza a lo que declara esta página.
    // twitter:image y los textos salen de acá y de `textos`.
    openGraph: { images: [{ url: '/opengraph-image', ...size, type: contentType, alt }] },
  }
}

/**
 * Lo que cada plan incluye pero todavía no se puede usar, para decirlo en la
 * lista: la prueba y los planes se eligen acá, y nadie tiene que enterarse
 * después de pagar. Si el catálogo no se puede leer, los planes salen igual,
 * sin ese renglón (y sin prometer nada).
 */
async function proximasDePlanes(ahora: Date): Promise<Partial<Record<ClavePlan, string[]>>> {
  try {
    const incluye = await incluyeDePlanes(ahora)
    return Object.fromEntries(
      Object.entries(incluye).map(([clave, lineas]) => [
        clave,
        lineas.filter((l) => l.proximamente).map((l) => l.texto),
      ]),
    )
  } catch (e) {
    log.error('el registro no pudo leer lo que incluye cada plan', {}, e)
    return {}
  }
}

/**
 * Los planes con precio que se ofrecen para empezar pagando, en el orden y
 * con la bajada de la landing (`PLANES`), y el número de `precios_de_plan`.
 *
 * Si la lectura tira (la base no responde, o un plan activo sin precio
 * vigente), la pantalla sale igual con la prueba gratis sola y el error queda
 * en el log: es el mismo criterio que la landing (`preciosDeLaLanding` en
 * app/page.tsx), y la prueba —que es el camino principal— no depende de los
 * precios.
 */
async function planesOfrecidos(ahora: Date): Promise<PlanOfrecido[]> {
  try {
    const [precios, proximas] = await Promise.all([preciosDePlanes(ahora), proximasDePlanes(ahora)])
    return PLANES.flatMap((plan) => {
      const precio = precios.find((p) => p.clave === plan.clave)
      if (!precio) return []
      return [
        {
          id: precio.planId,
          nombre: plan.nombre,
          detalle: plan.detalle,
          destacado: plan.destacado === true,
          monto: precio.vigente,
          proximas: proximas[plan.clave] ?? [],
        },
      ]
    })
  } catch (e) {
    log.error('el registro no pudo leer los precios de los planes', {}, e)
    return []
  }
}

/**
 * `/registro`: el alta pública de un negocio con prueba de 7 días (spec
 * 2026-12-19-registro-publico, *La pantalla de registro*).
 *
 * **Sólo en el ápex.** En el host de un local (o en uno ajeno, o un
 * subdominio inexistente) es un 404: un negocio nuevo no nace "adentro" de
 * otro, y la dirección del local es de su dueño. Se resuelve como
 * app/page.tsx, con `tenantDelRequest`.
 *
 * `?plan=<id>` (las cards de Planes de la landing) preselecciona ese plan si
 * está entre los que se ofrecen; cualquier otro valor se ignora y la pantalla
 * arranca en la prueba gratis. Igual la action lo vuelve a validar.
 *
 * No exige sesión: es la puerta de entrada de alguien que todavía no tiene
 * cuenta (declarado en test/rutas-con-guard.test.ts).
 */
export default async function Registro({
  searchParams,
}: {
  searchParams?: Promise<{ plan?: string | string[] }>
} = {}) {
  const resolucion = await tenantDelRequest()
  if (resolucion.tipo !== 'apex') notFound()

  const params = (await searchParams) ?? {}
  const [{ dominioBase }, planes, largos] = await Promise.all([
    piezasDeOrigen(),
    planesOfrecidos(new Date()),
    largosDeClave(),
  ])
  const pedido = typeof params.plan === 'string' ? params.plan : null
  const planInicial = planes.some((p) => p.id === pedido) ? pedido : null

  return (
    <MarcoDeRegistro dominio={dominioBase}>
      <FormularioDeRegistro
        dominio={dominioBase}
        planes={planes}
        planInicial={planInicial}
        limites={{ nombre: LARGO_MAXIMO_NOMBRE, claveMinima: largos.minimo, claveMaxima: largos.maximo }}
      />
      <Seguimiento medir="sitio" />
    </MarcoDeRegistro>
  )
}
