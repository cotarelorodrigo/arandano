'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { c } from './clases'
import { PESTANAS, TOTAL_DE_HOY, VENTAS_DE_HOY, type ClaveDePestana } from './muestra'

/**
 * Lo que en la página de Juice hacía el <script> del final: abrir los
 * diálogos, las pestañas del panel de ventas, la entrada del hero, el revelado
 * por scroll y el parallax de Precios. Mismos tiempos, mismos umbrales y el
 * mismo respeto por `prefers-reduced-motion`.
 *
 * El resto de la página es de servidor: estos componentes son las únicas
 * islas que bajan JavaScript.
 */

type Dialogo = 'prueba' | 'cuenta' | null

const ContextoDeDialogos = createContext<{
  abierto: Dialogo
  abrir: (dialogo: Exclude<Dialogo, null>) => void
  cerrar: () => void
}>({ abierto: null, abrir: () => {}, cerrar: () => {} })

export function ProveedorDeDialogos({ children }: { children: ReactNode }) {
  const [abierto, setAbierto] = useState<Dialogo>(null)
  return (
    <ContextoDeDialogos.Provider value={{ abierto, abrir: setAbierto, cerrar: () => setAbierto(null) }}>
      {children}
    </ContextoDeDialogos.Provider>
  )
}

export function useDialogos() {
  return useContext(ContextoDeDialogos)
}

/**
 * Lo que abre el diálogo de contacto ("¿Preferís que te contactemos?" en el
 * Cierre, "Escribinos y lo armamos a medida" en Precios). Desde el registro
 * público (2026-12-19) las invitaciones a probar ya no pasan por acá: son
 * links a `/registro`. Con `href` es un link —como lo dibujó Juice— que sin
 * JavaScript igual baja al Cierre.
 */
export function AbrirPrueba({
  className,
  href,
  lugar,
  children,
}: {
  className: string
  href?: string
  /** En qué parte de la página está, para la analítica. */
  lugar: string
  children: ReactNode
}) {
  const { abrir } = useDialogos()
  if (href) {
    return (
      <a
        href={href}
        data-clic="contacto"
        data-lugar={lugar}
        className={className}
        onClick={(evento) => {
          evento.preventDefault()
          abrir('prueba')
        }}
      >
        {children}
      </a>
    )
  }
  return (
    <button
      type="button"
      data-clic="contacto"
      data-lugar={lugar}
      className={className}
      onClick={() => abrir('prueba')}
    >
      {children}
    </button>
  )
}

/** "Ya tengo cuenta": abre el diálogo que lleva a la dirección del local. */
export function AbrirCuenta({ className, children }: { className: string; children: ReactNode }) {
  const { abrir } = useDialogos()
  return (
    <a
      href="#empezar"
      data-clic="ya-tengo-cuenta"
      data-lugar="encabezado"
      className={className}
      onClick={(evento) => {
        evento.preventDefault()
        abrir('cuenta')
      }}
    >
      {children}
    </a>
  )
}

/**
 * El fondo y la caja de un diálogo, con la X de cerrar. Se renderiza SIEMPRE
 * —cerrado es `display: none`, por la clase—, y no sólo al abrirse: el
 * formulario de prueba tiene que estar en el HTML del servidor, porque es lo
 * que `scripts/smoke.sh` busca (`name="contacto"`) para saber que el ápex
 * sirve la landing de verdad.
 */
export function Dialogo({
  cual,
  idTitulo,
  children,
}: {
  cual: Exclude<Dialogo, null>
  idTitulo: string
  children: ReactNode
}) {
  const { abierto, cerrar } = useDialogos()
  const visible = abierto === cual

  useEffect(() => {
    if (!visible) return
    const alTeclear = (evento: KeyboardEvent) => {
      if (evento.key === 'Escape') cerrar()
    }
    window.addEventListener('keydown', alTeclear)
    return () => window.removeEventListener('keydown', alTeclear)
  }, [visible, cerrar])

  return (
    <div
      className={c(`modal-backdrop${visible ? ' is-open' : ''}`)}
      role="dialog"
      aria-modal="true"
      aria-labelledby={idTitulo}
      aria-hidden={!visible}
      onClick={(evento) => {
        if (evento.target === evento.currentTarget) cerrar()
      }}
    >
      <div className={c('modal-box')}>
        <button type="button" className={c('modal-close')} aria-label="Cerrar" onClick={cerrar}>
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
        {visible || cual === 'prueba' ? children : null}
      </div>
    </div>
  )
}

function IconoDeCarrito() {
  return (
    <svg
      className={c('panel-row-icon')}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="9" cy="21" r="1" />
      <circle cx="20" cy="21" r="1" />
      <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
    </svg>
  )
}

/**
 * El panel "Ventas de hoy", con sus tres pestañas. Va dos veces: anclado al
 * hero (`sales-panel-dock`, un <aside>) y sobre la foto de Ventas
 * (`feature-panel`, un <div>) — como en la página de Juice.
 */
export function PanelDeVentas({ variante }: { variante: 'hero' | 'funcion' }) {
  const [pestana, setPestana] = useState<ClaveDePestana>('resumen')

  const contenido = (
    <>
      <div className={c('panel-kicker')}>Ventas de hoy</div>
      <div className={c('panel-total')}>{TOTAL_DE_HOY}</div>
      <div className={c('panel-tabs')} role="tablist">
        {PESTANAS.map(({ clave, texto }) => (
          <button
            key={clave}
            type="button"
            className={c(`panel-tab${clave === pestana ? ' is-active' : ''}`)}
            role="tab"
            aria-selected={clave === pestana}
            onClick={() => setPestana(clave)}
          >
            {texto}
          </button>
        ))}
      </div>
      <div className={c('panel-rows')}>
        {VENTAS_DE_HOY[pestana].map(([rotulo, valor]) => (
          <div key={rotulo} className={c('panel-row')}>
            <span className={c('panel-row-left')}>
              <IconoDeCarrito />
              <span>{rotulo}</span>
            </span>
            <span className={c('panel-row-val')}>{valor}</span>
          </div>
        ))}
      </div>
    </>
  )

  if (variante === 'hero') {
    return (
      <aside className={c('sales-panel-dock')} aria-label="Panel de ventas de hoy">
        {contenido}
      </aside>
    )
  }
  return <div className={c('feature-panel')}>{contenido}</div>
}

/**
 * La entrada del hero, el revelado por scroll y el parallax de Precios: el
 * <script> de Juice, puntos 1 a 3, sin cambios de tiempo ni de umbral.
 *
 * Trabaja sobre el DOM con classList, y no con estado de React, porque los
 * elementos que anima son de servidor: no se vuelven a renderizar, así que
 * nada pisa la clase que se les agrega.
 */
export function Efectos() {
  useEffect(() => {
    const raiz = document.querySelector<HTMLElement>('[data-sitio]')
    if (!raiz) return
    const sinMovimiento = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    const hero = raiz.querySelector<HTMLElement>('[data-hero]')
    if (hero) {
      if (sinMovimiento) hero.classList.add(c('is-loaded'))
      else requestAnimationFrame(() => requestAnimationFrame(() => hero.classList.add(c('is-loaded'))))
    }

    raiz.querySelectorAll<HTMLElement>('[data-escalonado] > *').forEach((hijo, i) => {
      hijo.style.transitionDelay = `${i * 50}ms`
    })

    const revelables = raiz.querySelectorAll<HTMLElement>('[data-reveal]')
    let observador: IntersectionObserver | null = null
    if (sinMovimiento || !('IntersectionObserver' in window)) {
      revelables.forEach((el) => el.classList.add(c('is-visible')))
    } else {
      observador = new IntersectionObserver(
        (entradas) => {
          for (const entrada of entradas) {
            if (entrada.isIntersecting) {
              entrada.target.classList.add(c('is-visible'))
              observador?.unobserve(entrada.target)
            }
          }
        },
        { threshold: 0.14 },
      )
      revelables.forEach((el) => observador?.observe(el))
    }

    const fondo = raiz.querySelector<HTMLElement>('[data-parallax]')
    const precios = fondo?.parentElement
    let alScrollear: (() => void) | null = null
    if (fondo && precios && !sinMovimiento) {
      let pendiente = false
      const actualizar = () => {
        const rect = precios.getBoundingClientRect()
        if (rect.bottom > 0 && rect.top < window.innerHeight) {
          fondo.style.transform = `translate3d(0, ${(rect.top * -0.15).toFixed(1)}px, 0)`
        }
        pendiente = false
      }
      alScrollear = () => {
        if (!pendiente) {
          requestAnimationFrame(actualizar)
          pendiente = true
        }
      }
      window.addEventListener('scroll', alScrollear, { passive: true })
    }

    return () => {
      observador?.disconnect()
      if (alScrollear) window.removeEventListener('scroll', alScrollear)
    }
  }, [])

  return null
}
