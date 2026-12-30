'use client'

import { useActionState, useState, useTransition, type FormEvent } from 'react'
import { LARGO_MAXIMO_SUBDOMINIO } from '@/lib/tenant/subdominio'
import { avisoDeDireccion, limpiarSubdominioTipeado, useChequeoDeDireccion } from '../formulario'
import { c } from '../clases'
import { confirmarRegistro, type EstadoConfirmacion } from './acciones'
import { LinkVencido } from './tarjetas'

const INICIAL: EstadoConfirmacion = { fase: 'confirmar' }

type Props = {
  token: string
  nombreNegocio: string
  /** `celularesflor.arandano.app`, ya armada con las piezas del entorno. */
  direccion: string
  /** El dominio base, para el sufijo del campo de otra dirección. */
  dominio: string
}

/**
 * "Todo listo para empezar" (Juice, tercera tarjeta) y lo que puede pasar al
 * tocar el botón. Si sale bien, la action redirige al login del local y esta
 * tarjeta no vuelve a pintarse; por eso el "¡Negocio creado!" de Juice
 * (`confirm-done`) no está: el aviso de que salió bien es llegar al login.
 *
 * El botón es un `<form action>` nativo a propósito: sin un solo campo que
 * tipear no hay nada que el reset de React borre (ver `FormularioDeRegistro`),
 * y así confirma aunque el JS todavía no haya cargado —el navegador manda el
 * form, y la action contesta con un 303 al login—.
 */
export function Confirmacion({ token, nombreNegocio, direccion, dominio }: Props) {
  const [estado, accion, enviando] = useActionState(confirmarRegistro, INICIAL)

  if (estado.fase === 'vencido') return <LinkVencido />
  if (estado.fase === 'tomado') {
    return (
      <OtraDireccion
        token={token}
        nombreNegocio={nombreNegocio}
        dominio={dominio}
        estado={estado}
        accion={accion}
        enviando={enviando}
      />
    )
  }

  return (
    <section className={c('auth-card state-card')} aria-labelledby="confirmar-titulo">
      <div className={c('state-icon is-confirm')} aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      </div>
      <h1 className={c('state-title')} id="confirmar-titulo">
        Todo listo para empezar
      </h1>
      <p className={c('state-body')}>
        Vas a crear <strong>{nombreNegocio}</strong> en <strong>{direccion}</strong>
      </p>

      <div className={c('confirm-summary')} aria-label="Resumen de tu negocio">
        <div className={c('confirm-shop')}>{nombreNegocio}</div>
        <div className={c('confirm-url')}>{direccion}</div>
      </div>

      <form className={c('state-form')} action={accion}>
        <input type="hidden" name="token" value={token} />
        <button type="submit" className={c('pill pill-coral')} disabled={enviando}>
          {enviando ? 'Creando tu negocio…' : 'Confirmar y crear mi negocio'}
        </button>
      </form>
    </section>
  )
}

/**
 * "Alguien tomó *x* mientras tanto" (spec, tabla de *Al confirmar*): un solo
 * campo para elegir otra dirección, que vuelve a confirmar con el MISMO token
 * —el token ya prueba que el mail es suyo— y crea el negocio en el acto.
 *
 * El campo es el de "Tu dirección" del formulario de registro, con su limpieza
 * mientras se tipea y su chequeo en vivo (`useChequeoDeDireccion`). Arranca
 * con la dirección tomada, que el chequeo marca "Ya está tomada": es el punto
 * de partida más corto para "flor-2" o "florcelulares".
 *
 * Con JS, `onSubmit` + transición: si React manejara el submit por `action`,
 * resetearía el form al terminar, y un reintento inválido dejaría el campo
 * vacío (mismo motivo que `FormularioDeRegistro`). El `action={accion}` está
 * para el envío sin JS: sin él sería un GET con el token del mail en la URL;
 * con él es el POST de la server action. `alEnviar` hace `preventDefault`, y
 * con eso React no la dispara una segunda vez (ver `FormularioDeRegistro`).
 */
export function OtraDireccion({
  token,
  nombreNegocio,
  dominio,
  estado,
  accion,
  enviando,
}: {
  token: string
  nombreNegocio: string
  dominio: string
  estado: Extract<EstadoConfirmacion, { fase: 'tomado' }>
  accion: (datos: FormData) => void
  enviando: boolean
}) {
  const [subdominio, setSubdominio] = useState(estado.subdominio)
  const [, empezar] = useTransition()
  const aviso = avisoDeDireccion(useChequeoDeDireccion(subdominio))

  function alEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    const datos = new FormData(evento.currentTarget)
    empezar(() => accion(datos))
  }

  return (
    <section className={c('auth-card state-card')} aria-labelledby="otra-direccion-titulo">
      <h1 className={c('state-title')} id="otra-direccion-titulo">
        {estado.subdominio ? (
          <>
            Alguien tomó <strong>{estado.subdominio}</strong> mientras tanto
          </>
        ) : (
          // Sólo si la base rechazó la dirección original sin que nadie la
          // tomara (las listas de reservados de la app y la base divergieron).
          'Elegí otra dirección'
        )}
      </h1>
      <p className={c('state-body')}>
        Elegí otra dirección para <strong>{nombreNegocio}</strong> y lo creamos en el acto.
      </p>

      <form className={c('signup-form state-form state-action')} noValidate action={accion} onSubmit={alEnviar}>
        <input type="hidden" name="token" value={token} />
        <div className={c('field')}>
          <label className={c('field-label')} htmlFor="confirmar-subdominio">
            Tu dirección
          </label>
          <div className={c('domain-group')} data-invalido={estado.error ? 'true' : undefined}>
            <input
              type="text"
              id="confirmar-subdominio"
              name="subdominio"
              className={c('domain-input')}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={LARGO_MAXIMO_SUBDOMINIO}
              required
              value={subdominio}
              onChange={(e) => setSubdominio(limpiarSubdominioTipeado(e.target.value))}
              aria-invalid={estado.error ? true : undefined}
              aria-describedby={estado.error ? 'confirmar-subdominio-estado confirmar-subdominio-error' : 'confirmar-subdominio-estado'}
            />
            <span className={c('domain-suffix')}>.{dominio}</span>
          </div>
          <div
            className={c(`domain-status${aviso ? ` ${aviso.clase}` : ''}`)}
            id="confirmar-subdominio-estado"
            aria-live="polite"
          >
            {aviso ? (
              <>
                <span className={c('status-dot')} aria-hidden="true" />
                <span>{aviso.texto}</span>
              </>
            ) : null}
          </div>
          {estado.error ? (
            <p className={c('field-error')} id="confirmar-subdominio-error">
              {estado.error}
            </p>
          ) : null}
        </div>
        <button type="submit" className={c('pill pill-coral')} disabled={enviando}>
          {enviando ? 'Creando tu negocio…' : 'Crear mi negocio'}
        </button>
      </form>
    </section>
  )
}
