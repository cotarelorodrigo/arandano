import type { MetadataRoute } from 'next'
import { tenantDelRequest } from '@/lib/tenant/desde-request'
import { origenDelApex } from '@/lib/auth/origen'

/** Depende del Host, igual que app/manifest.ts: nada de esto se hornea en el build. */
export const dynamic = 'force-dynamic'

/**
 * Le dice a los buscadores dónde está el sitemap del ápex.
 *
 * NO es donde se decide qué se indexa: eso va en el `robots` de la metadata de
 * cada página. Los locales tampoco se bloquean con `Disallow`, a propósito: un
 * buscador que no puede entrar no lee el `noindex`, y puede listar la URL igual.
 *
 * En producción Cloudflare le antepone su propio bloque a esta respuesta.
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const rules = { userAgent: '*', allow: '/' }

  const resolucion = await tenantDelRequest()
  if (resolucion.tipo !== 'apex') return { rules }

  return { rules, sitemap: `${await origenDelApex()}/sitemap.xml` }
}
