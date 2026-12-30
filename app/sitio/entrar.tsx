'use client'

import { useId, useState } from 'react'
import { validarSubdominio } from '@/lib/tenant/subdominio'
import { c } from './clases'
import { Dialogo } from './interacciones'

/**
 * Cómo se direcciona un tenant en ESTE entorno.
 *
 * Las arma el servidor con `piezasDeOrigen()` (lib/auth/origen.ts) y bajan por
 * props: este componente es de cliente y no puede leer el entorno.
 */
export type BaseDeTenant = {
  /**
   * Los dos valores de la lista blanca de `piezasDeOrigen()`, y no `string`.
   *
   * No es prolijidad de tipos: este valor termina en `window.location.href` unas
   * líneas más abajo, y el protocolo sale de `x-forwarded-proto`, que lo elige
   * quien alcanza la app sin pasar por Caddy (ver lib/auth/origen.ts). Con el
   * tipo abierto, el día que alguien arme un `base` a mano desde el header
   * crudo, un `javascript:` de scheme compila sin chistar.
   */
  protocolo: 'http' | 'https'
  dominio: string
  /** Ya viene con los dos puntos, o vacío. */
  puerto: string
}

/**
 * A dónde mandar a alguien que dice tener cuenta.
 *
 * Exportada y pura para poder probarla: la navegación es del navegador, la
 * decisión es nuestra. Devuelve null cuando lo tipeado no puede ser un
 * subdominio — ahí la pantalla lo dice en vez de mandar a un 404.
 *
 * Reusa validarSubdominio, que es la misma función que usa el alta de tenant:
 * dos listas de reservados o dos ideas de qué caracteres valen serían dos cosas
 * que se desincronizan.
 *
 * El protocolo y el puerto tampoco se cablean, por lo mismo: esto decía
 * `https://` y ningún puerto, que es correcto en producción y en dev apunta a
 * una dirección inexistente — la app ahí se sirve por HTTP en el 3000. El único
 * entorno donde este botón se prueba a mano era el único donde no funcionaba.
 */
export function destinoDeSubdominio(crudo: string, base: BaseDeTenant): string | null {
  const subdominio = crudo.trim().toLowerCase()
  if (!validarSubdominio(subdominio).ok) return null
  return `${base.protocolo}://${subdominio}.${base.dominio}${base.puerto}`
}

/**
 * El formulario de "Ya tengo cuenta": la dirección del local y a ella.
 *
 * Desde el rediseño de Juice vive en un diálogo con las clases del de prueba
 * (`modal-title`, `modal-input`, `pill pill-coral`) en vez de abrirse en la
 * barra: Juice dibujó "Ya tengo cuenta" como un link del encabezado, sin
 * lugar para un campo al lado. El campo se enfoca solo al abrirse (Minor 17
 * de la review final del cierre).
 */
export function Entrar({ base }: { base: BaseDeTenant }) {
  const [valor, setValor] = useState('')
  const [error, setError] = useState(false)
  const id = useId()

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const destino = destinoDeSubdominio(valor, base)
        if (!destino) {
          setError(true)
          return
        }
        window.location.href = destino
      }}
    >
      {error ? (
        <p role="alert" className={c('modal-desc')}>
          Esa no es una dirección válida: es lo que va antes de .{base.dominio}
        </p>
      ) : null}
      <label htmlFor={id} style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
        Nombre de tu negocio
      </label>
      <input
        id={id}
        type="text"
        className={c('modal-input')}
        value={valor}
        onChange={(e) => {
          setValor(e.target.value)
          setError(false)
        }}
        placeholder="tunegocio"
        aria-invalid={error}
        autoComplete="off"
        autoFocus
      />
      <button type="submit" className={c('pill pill-coral modal-submit')}>
        Entrar
      </button>
    </form>
  )
}

export function DialogoDeCuenta({ base }: { base: BaseDeTenant }) {
  const idTitulo = useId()
  return (
    <Dialogo cual="cuenta" idTitulo={idTitulo}>
      <h3 className={c('modal-title')} id={idTitulo}>
        Entrá a tu local
      </h3>
      <p className={c('modal-desc')}>
        Escribí la dirección de tu local: lo que va antes de .{base.dominio}
      </p>
      <Entrar base={base} />
    </Dialogo>
  )
}
