import type { MetadataRoute } from 'next'
import { notFound } from 'next/navigation'
import { tenantDelRequest } from '@/lib/tenant/desde-request'
import { origenDelApex } from '@/lib/auth/origen'

/** Depende del Host, igual que app/manifest.ts: nada de esto se hornea en el build. */
export const dynamic = 'force-dynamic'

/**
 * Las páginas públicas del ápex, y sólo esas.
 *
 * La lista se escribe a mano y no se deriva de `app/`: así una pantalla nueva,
 * privada o de prueba, no aparece en Google sin que alguien lo decida. Quien
 * suma una acá le pone también su canónica (`alternates.canonical`).
 *
 * En el host de un local no hay sitemap: sus páginas llevan `noindex`.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const resolucion = await tenantDelRequest()
  if (resolucion.tipo !== 'apex') notFound()

  const origen = await origenDelApex()
  return [{ url: origen }, { url: `${origen}/registro` }]
}
