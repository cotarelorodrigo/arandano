import type { ReactNode } from 'react'
import Link from 'next/link'
import { Personaje } from '@/components/marca/personaje'
import { c } from './clases'

/**
 * El marco de las pantallas del registro: la barra con la marca, la columna
 * de 560px y el pie, tal como los dibujó Juice (docs/diseno/registro/
 * registro.html). Separado del formulario para que la confirmación
 * (`app/registro/confirmar/`) use el MISMO marco con su propia tarjeta adentro
 * —Juice dibujó las tres tarjetas (formulario, "Revisá tu mail" y
 * confirmación) sobre esta misma página—.
 *
 * Sin hooks y sin 'use client': lo renderiza el servidor.
 *
 * Diferencias con Juice, todas de dato y no de estilo:
 * - La marca es el `Personaje` (claro, sobre el fondo claro) en lugar del
 *   dibujo propio de Juice, como en la landing: hay un solo logo.
 * - Los dos links van a `/` (la landing de este mismo ápex) y no a
 *   `https://arandano.app` cableado, y el texto del de la derecha es el
 *   dominio de ESTE entorno (en dev, `dev.arandano.app`).
 * - El año del pie sale del reloj, no queda escrito.
 */
export function MarcoDeRegistro({ dominio, children }: { dominio: string; children: ReactNode }) {
  return (
    <div className={c('registro')}>
      <header className={c('top-bar')}>
        <Link href="/" className={c('brand')} aria-label="Arándano, inicio">
          <Personaje variante="claro" ancho={32} className={c('brand-mark')} />
          <span>Arándano</span>
        </Link>
        <Link href="/" className={c('top-link')}>
          {dominio}
        </Link>
      </header>

      <main className={c('page-main')}>{children}</main>

      <footer className={c('mini-footer')}>Arándano, Buenos Aires · {new Date().getFullYear()}</footer>
    </div>
  )
}
