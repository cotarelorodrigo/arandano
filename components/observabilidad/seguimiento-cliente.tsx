'use client'

import { useEffect } from 'react'
import { iniciarEnNavegador, type Configuracion } from '@/lib/observabilidad/navegador'
import { seguirSitio } from '@/lib/observabilidad/sitio'

export function SeguimientoCliente({ sitio, ...configuracion }: Configuracion & { sitio: boolean }) {
  useEffect(() => iniciarEnNavegador(configuracion))
  // Después del de arriba: sin iniciar, un evento no se registra.
  useEffect(() => (sitio ? seguirSitio() : undefined), [sitio])
  return null
}
