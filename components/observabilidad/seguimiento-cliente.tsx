'use client'

import { useEffect } from 'react'
import { iniciarEnNavegador, type Configuracion } from '@/lib/observabilidad/navegador'

export function SeguimientoCliente(configuracion: Configuracion) {
  useEffect(() => iniciarEnNavegador(configuracion))
  return null
}
