'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { iniciarEnNavegador, type Configuracion } from '@/lib/observabilidad/navegador'
import { seguirPantalla } from '@/lib/observabilidad/pantallas'
import { seguirSitio } from '@/lib/observabilidad/sitio'

/** Qué se mide además de los errores: el sitio público o las pantallas de un local. */
export type Medir = 'sitio' | 'pantallas'

export function SeguimientoCliente({ medir, ...configuracion }: Configuracion & { medir?: Medir }) {
  const ruta = usePathname()
  useEffect(() => iniciarEnNavegador(configuracion))
  // Después del de arriba: sin iniciar, un evento no se registra.
  useEffect(() => (medir === 'sitio' ? seguirSitio() : undefined), [medir])
  useEffect(() => (medir === 'pantallas' ? seguirPantalla(ruta) : undefined), [medir, ruta])
  return null
}
