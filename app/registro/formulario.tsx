'use client'

import Link from 'next/link'
import { useActionState, useEffect, useState, useTransition, type FormEvent } from 'react'
import { validarSubdominio, LARGO_MAXIMO_SUBDOMINIO } from '@/lib/tenant/subdominio'
import { sugerirSubdominio } from '@/lib/registro/sugerir-subdominio'
import { RUBROS, type Rubro } from '@/lib/registro/rubros'
import type { Disponibilidad } from '@/lib/registro/disponibilidad'
import { registrarEnSitio } from '@/lib/observabilidad/sitio'
import { montoDeLista } from '@/app/sitio/datos'
import { DIAS_DE_TRIAL } from '@/lib/suscripcion/acceso'
import { PROXIMAMENTE } from '@/lib/planes/proximamente'
import { comprobarSubdominio, reenviarConfirmacion, registrarse, type EstadoRegistro } from './acciones'
import { c } from './clases'

const INICIAL: EstadoRegistro = { fase: 'formulario', error: null, campo: null }

/** Lo que espera el chequeo en vivo después de la última tecla. */
const ESPERA_DEL_CHEQUEO_MS = 400

/** Un plan con precio, tal como lo ofrece la pantalla. Lo arma la página con
 *  `preciosDePlanes` (la base) y `PLANES` (la bajada y el destacado). */
export type PlanOfrecido = {
  id: string
  nombre: string
  detalle: string
  destacado: boolean
  monto: number
  /** Lo que incluye y todavía no se puede usar ("Facturación ARCA"). */
  proximas: string[]
}

/**
 * Con qué arranca "Cómo querés empezar". Con un plan pedido por la URL, ese
 * plan. Si no, la prueba gratis, y el plan que queda marcado al pasar a
 * "Empezar con un plan" es el destacado (o el primero, si no hay ninguno).
 */
export function seleccionInicial(
  planes: PlanOfrecido[],
  planInicial: string | null,
): { modo: 'prueba' | 'plan'; planId: string | null } {
  if (planInicial) return { modo: 'plan', planId: planInicial }
  const destacado = planes.find((p) => p.destacado) ?? planes[0]
  return { modo: 'prueba', planId: destacado?.id ?? null }
}

export type LimitesDelFormulario = {
  nombre: number
  claveMinima: number
  claveMaxima: number
}

/**
 * Lo que la persona tipea en "Tu dirección", limpio mientras escribe: sin
 * acentos, en minúsculas, sólo letras, números y guiones, y hasta 63.
 *
 * NO es `sugerirSubdominio`, a propósito: ésa recorta los guiones de los
 * bordes, y aplicada a cada tecla no dejaría escribir "flor-" para llegar a
 * "flor-celulares". El resto de las reglas (largo mínimo, guión en los bordes,
 * reservados) las dice el aviso de abajo del campo, y las vuelve a aplicar el
 * servidor.
 */
export function limpiarSubdominioTipeado(valor: string): string {
  return valor
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, LARGO_MAXIMO_SUBDOMINIO)
}

/** El estado del renglón de abajo de "Tu dirección". */
export type Chequeo = { estado: 'vacio' } | { estado: 'comprobando' } | Disponibilidad

/** El texto y la clase de Juice para cada estado; null = no se muestra nada. */
export function avisoDeDireccion(chequeo: Chequeo): { clase: string; texto: string } | null {
  switch (chequeo.estado) {
    case 'vacio':
      return null
    case 'comprobando':
      return { clase: 'is-checking', texto: 'Comprobando…' }
    case 'disponible':
      return { clase: 'is-available', texto: 'Disponible' }
    case 'tomado':
      return { clase: 'is-taken', texto: 'Ya está tomada' }
    case 'invalido':
      return { clase: 'is-taken', texto: chequeo.motivo.charAt(0).toUpperCase() + chequeo.motivo.slice(1) }
  }
}

/**
 * El chequeo en vivo de la dirección: el formato se decide acá mismo (la
 * misma `validarSubdominio` que el servidor) y sólo una dirección bien formada
 * va a la base, por `comprobarSubdominio`, después de una pausa en el tipeo.
 *
 * El resultado del servidor se guarda JUNTO a la dirección por la que se
 * preguntó, y vale sólo si sigue siendo la del campo: una respuesta lenta de
 * "flor" no puede pintar "Disponible" debajo de "florcita".
 */
export function useChequeoDeDireccion(subdominio: string): Chequeo {
  const [respuesta, setRespuesta] = useState<{ subdominio: string; resultado: Disponibilidad } | null>(null)
  const formato = subdominio ? validarSubdominio(subdominio) : null
  const consultar = formato?.ok === true

  useEffect(() => {
    if (!consultar) return
    let vigente = true
    const espera = setTimeout(() => {
      comprobarSubdominio(subdominio).then(
        (resultado) => {
          if (vigente) setRespuesta({ subdominio, resultado })
        },
        // Si el chequeo falla (red, servidor), el renglón se queda en
        // "Comprobando…": el alta igual valida, y un error acá sería ruido.
        () => {},
      )
    }, ESPERA_DEL_CHEQUEO_MS)
    return () => {
      vigente = false
      clearTimeout(espera)
    }
  }, [subdominio, consultar])

  if (!formato) return { estado: 'vacio' }
  if (!formato.ok) return { estado: 'invalido', motivo: formato.motivo }
  if (respuesta?.subdominio === subdominio) return respuesta.resultado
  return { estado: 'comprobando' }
}

function IconoDeMail() {
  return (
    <div className={c('state-icon')} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="4" width="20" height="16" rx="3" />
        <polyline points="22,6 12,13 2,6" />
      </svg>
    </div>
  )
}

/**
 * "Revisá tu mail" (Juice, segunda tarjeta). La MISMA para todos los casos del
 * alta (spec, *Después de mandar*): lo único que muestra es el mail que la
 * persona tipeó, que viene en `email` desde la action y no de la base.
 */
export function RevisaTuMail({ email }: { email: string }) {
  const [reenvio, setReenvio] = useState<{ ok: true } | { ok: false; error: string } | null>(null)
  const [reenviando, empezar] = useTransition()

  return (
    <section className={c('auth-card state-card')} aria-labelledby="revisa-tu-mail">
      <IconoDeMail />
      <h1 className={c('state-title')} id="revisa-tu-mail">
        Revisá tu mail
      </h1>
      <p className={c('state-body')}>
        Te mandamos un mail a <strong>{email}</strong> para confirmar. Vence en 24 horas.
      </p>
      <div className={c('resend-row')}>
        ¿No te llegó?{' '}
        <button
          type="button"
          className={c('resend-btn')}
          disabled={reenviando}
          onClick={() =>
            empezar(async () => {
              setReenvio(await reenviarConfirmacion(email))
            })
          }
        >
          {reenviando ? 'Reenviando…' : 'Reenviar'}
        </button>
      </div>
      <div
        className={c(`resend-feedback${reenvio ? ' is-visible' : ''}${reenvio && !reenvio.ok ? ' is-error' : ''}`)}
        aria-live="polite"
      >
        {reenvio ? (reenvio.ok ? 'Te reenviamos el mail de confirmación.' : reenvio.error) : null}
      </div>
    </section>
  )
}

/**
 * El mail no salió (Knock caído). Juice no dibujó este caso: es la tarjeta de
 * "Revisá tu mail" con otro texto y el botón principal de Juice. "Probá de
 * nuevo" pasa por `reenviarConfirmacion` (spec, *Después de mandar*: "Lo mismo
 * hace el 'Probá de nuevo' cuando Knock falla"), que responde ok para
 * cualquier mail; con eso se pasa a "Revisá tu mail".
 *
 * El texto del error de la action (MENSAJE_ENVIO) no se repite: el título ya
 * lo dice, y lo útil al lado del botón es revisar el mail tipeado.
 */
export function NoSalioElMail({ email }: { email: string }) {
  const [enviado, setEnviado] = useState(false)
  const [aviso, setAviso] = useState<string | null>(null)
  const [reintentando, empezar] = useTransition()

  if (enviado) return <RevisaTuMail email={email} />

  return (
    <section className={c('auth-card state-card')} aria-labelledby="no-salio-el-mail">
      <IconoDeMail />
      <h1 className={c('state-title')} id="no-salio-el-mail">
        No pudimos mandarte el mail
      </h1>
      <p className={c('state-body')}>
        Revisá que <strong>{email}</strong> esté bien y probá de nuevo en un rato.
      </p>
      <button
          type="button"
          className={c('pill pill-coral state-action')}
          disabled={reintentando}
          onClick={() =>
            empezar(async () => {
              const r = await reenviarConfirmacion(email)
              if (r.ok) setEnviado(true)
              else setAviso(r.error)
            })
          }
        >
          {reintentando ? 'Mandando…' : 'Probá de nuevo'}
        </button>
      <div className={c(`resend-feedback is-error${aviso ? ' is-visible' : ''}`)} aria-live="polite">
        {aviso}
      </div>
    </section>
  )
}

function ErrorDeCampo({ id, error }: { id: string; error: string | null }) {
  if (!error) return null
  return (
    <p className={c('field-error')} id={id}>
      {error}
    </p>
  )
}

/**
 * El formulario de registro (Juice, primera tarjeta), con los campos del spec.
 *
 * **Con JS, el envío lo hace `onSubmit` + la action dentro de una
 * transición**, y no es estilo: si React manejara el submit por `action`,
 * resetearía el formulario cuando la action termina, y un error de validación
 * dejaría a la persona con los siete campos vacíos (la contraseña incluida)
 * para corregir uno. Llamada a mano, la action no dispara el reset y todo
 * queda como estaba.
 *
 * **Y además lleva `action={accion}`**, para el envío SIN JS (antes de
 * hidratar, o con el JS caído). Un `<form>` sin action ni method es un GET a
 * la página misma: el navegador pondría la contraseña en la URL —en el
 * historial, en los logs de Caddy y de Cloudflare—. Con la action de
 * `useActionState`, el HTML del servidor sale con `method="POST"` y el id de
 * la server action, así que sin JS el alta igual funciona por POST. Con JS no
 * se dispara dos veces: React (19.2, ver `FormActionEventPlugin` en
 * react-dom) mira `defaultPrevented` y, si `alEnviar` ya lo cortó, sólo marca
 * el form como pendiente con una action vacía —sin llamarla ni resetear—.
 */
export function FormularioDeRegistro({
  dominio,
  planes,
  planInicial,
  limites,
}: {
  dominio: string
  planes: PlanOfrecido[]
  /** El `?plan=` de la URL, ya verificado por la página contra `planes`. */
  planInicial: string | null
  limites: LimitesDelFormulario
}) {
  const [estado, accion, enviando] = useActionState(registrarse, INICIAL)
  const [, empezar] = useTransition()

  const [nombre, setNombre] = useState('')
  const [subdominio, setSubdominio] = useState('')
  // La dirección sigue al nombre hasta que la persona la toca; si la vacía,
  // vuelve a seguirlo (como en la maqueta de Juice).
  const [editada, setEditada] = useState(false)
  const [rubro, setRubro] = useState<Rubro>('celulares')
  const [mostrarClave, setMostrarClave] = useState(false)
  const inicial = seleccionInicial(planes, planInicial)
  const [modo, setModo] = useState(inicial.modo)
  const [planId, setPlanId] = useState(inicial.planId)

  const chequeo = useChequeoDeDireccion(subdominio)
  const aviso = avisoDeDireccion(chequeo)

  // Tras un error de un campo, el foco va a ese campo.
  useEffect(() => {
    if (estado.fase !== 'formulario' || !estado.campo) return
    const destino = document.querySelector<HTMLElement>(`[data-campo="${estado.campo}"]`)
    destino?.focus()
  }, [estado])

  // Cuando el servidor lo aceptó y el mail salió, sin ningún dato del formulario.
  const enviado = estado.fase === 'enviado'
  const planElegido = (modo === 'plan' && planes.find((p) => p.id === planId)?.nombre) || 'prueba'
  useEffect(() => {
    if (enviado) registrarEnSitio('registro_enviado', { plan: planElegido })
  }, [enviado, planElegido])

  if (estado.fase === 'enviado') return <RevisaTuMail email={estado.email} />
  if (estado.fase === 'sin-envio') return <NoSalioElMail email={estado.email} />

  const errorDe = (campo: string) => (estado.campo === campo ? estado.error : null)
  const errorGeneral = estado.campo === null ? estado.error : null

  function alEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    const datos = new FormData(evento.currentTarget)
    empezar(() => accion(datos))
  }

  return (
    <section className={c('auth-card')} aria-labelledby="registro-titulo">
      <div className={c('auth-header')}>
        <h1 className={c('auth-title')} id="registro-titulo">
          {`Probá Arándano ${DIAS_DE_TRIAL} días gratis`}
        </h1>
        <p className={c('auth-sub')}>Sin tarjeta, tu negocio listo en un minuto.</p>
      </div>

      <form className={c('signup-form')} noValidate action={accion} onSubmit={alEnviar}>
        <div className={c('field')}>
          <label className={c('field-label')} htmlFor="registro-nombre">
            Nombre del negocio
          </label>
          <input
            type="text"
            id="registro-nombre"
            name="nombreNegocio"
            data-campo="nombreNegocio"
            className={c('field-input')}
            placeholder="Ej.: Celulares Flor"
            autoComplete="organization"
            maxLength={limites.nombre}
            required
            value={nombre}
            onChange={(e) => {
              setNombre(e.target.value)
              if (!editada) setSubdominio(sugerirSubdominio(e.target.value))
            }}
            aria-invalid={errorDe('nombreNegocio') ? true : undefined}
            aria-describedby={errorDe('nombreNegocio') ? 'registro-nombre-error' : undefined}
          />
          <ErrorDeCampo id="registro-nombre-error" error={errorDe('nombreNegocio')} />
        </div>

        <div className={c('field')}>
          <label className={c('field-label')} htmlFor="registro-subdominio">
            Tu dirección
          </label>
          <div className={c('domain-group')} data-invalido={errorDe('subdominio') ? 'true' : undefined}>
            <input
              type="text"
              id="registro-subdominio"
              name="subdominio"
              data-campo="subdominio"
              className={c('domain-input')}
              placeholder="celularesflor"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={LARGO_MAXIMO_SUBDOMINIO}
              required
              value={subdominio}
              onChange={(e) => {
                const limpio = limpiarSubdominioTipeado(e.target.value)
                setSubdominio(limpio)
                setEditada(limpio.length > 0)
              }}
              aria-invalid={errorDe('subdominio') ? true : undefined}
              aria-describedby={
                errorDe('subdominio') ? 'registro-subdominio-estado registro-subdominio-error' : 'registro-subdominio-estado'
              }
            />
            <span className={c('domain-suffix')}>.{dominio}</span>
          </div>
          <div
            className={c(`domain-status${aviso ? ` ${aviso.clase}` : ''}`)}
            id="registro-subdominio-estado"
            aria-live="polite"
          >
            {aviso ? (
              <>
                <span className={c('status-dot')} aria-hidden="true" />
                <span>{aviso.texto}</span>
              </>
            ) : null}
          </div>
          <ErrorDeCampo id="registro-subdominio-error" error={errorDe('subdominio')} />
        </div>

        <div className={c('field')}>
          <span className={c('field-label')} id="registro-rubro">
            Rubro
          </span>
          <input type="hidden" name="rubro" value={rubro} />
          <div className={c('segmented')} role="radiogroup" aria-labelledby="registro-rubro">
            {(Object.keys(RUBROS) as Rubro[]).map((clave, i) => (
              <button
                key={clave}
                // El primer radio del grupo recibe el foco si el rubro vuelve con error.
                data-campo={i === 0 ? 'rubro' : undefined}
                type="button"
                className={c(`segmented-btn${rubro === clave ? ' is-active' : ''}`)}
                role="radio"
                aria-checked={rubro === clave}
                onClick={() => setRubro(clave)}
              >
                {RUBROS[clave].etiqueta}
              </button>
            ))}
          </div>
          <ErrorDeCampo id="registro-rubro-error" error={errorDe('rubro')} />
        </div>

        <div className={c('field')}>
          <label className={c('field-label')} htmlFor="registro-duenio">
            Tu nombre
          </label>
          <input
            type="text"
            id="registro-duenio"
            name="duenioNombre"
            data-campo="duenioNombre"
            className={c('field-input')}
            placeholder="Flor Gómez"
            autoComplete="name"
            maxLength={limites.nombre}
            required
            aria-invalid={errorDe('duenioNombre') ? true : undefined}
            aria-describedby={errorDe('duenioNombre') ? 'registro-duenio-error' : undefined}
          />
          <ErrorDeCampo id="registro-duenio-error" error={errorDe('duenioNombre')} />
        </div>

        <div className={c('field')}>
          <label className={c('field-label')} htmlFor="registro-email">
            Mail
          </label>
          <input
            type="email"
            id="registro-email"
            name="email"
            data-campo="email"
            className={c('field-input')}
            placeholder="flor@gmail.com"
            autoComplete="email"
            required
            aria-invalid={errorDe('email') ? true : undefined}
            aria-describedby={errorDe('email') ? 'registro-email-error' : undefined}
          />
          <ErrorDeCampo id="registro-email-error" error={errorDe('email')} />
        </div>

        <div className={c('field')}>
          <label className={c('field-label')} htmlFor="registro-clave">
            Contraseña
          </label>
          <div className={c('password-wrap')}>
            <input
              type={mostrarClave ? 'text' : 'password'}
              id="registro-clave"
              name="clave"
              data-campo="clave"
              className={c('field-input')}
              placeholder={`Mínimo ${limites.claveMinima} caracteres`}
              autoComplete="new-password"
              minLength={limites.claveMinima}
              maxLength={limites.claveMaxima}
              required
              aria-invalid={errorDe('clave') ? true : undefined}
              aria-describedby={errorDe('clave') ? 'registro-clave-error' : undefined}
            />
            {/* Mismo patrón que /login (app/login/formulario.tsx): aria-label
                en vez de texto y aria-pressed con el estado. Los dos ojos son
                los de Juice. */}
            <button
              type="button"
              className={c('password-toggle')}
              aria-label={mostrarClave ? 'Ocultar contraseña' : 'Mostrar contraseña'}
              aria-pressed={mostrarClave}
              onClick={() => setMostrarClave((m) => !m)}
            >
              {mostrarClave ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                  <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                  <line x1="1" y1="1" x2="23" y2="23" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              )}
            </button>
          </div>
          <ErrorDeCampo id="registro-clave-error" error={errorDe('clave')} />
        </div>

        <div className={c('field')}>
          <span className={c('field-label')} id="registro-inicio">
            Cómo querés empezar
          </span>
          <input type="hidden" name="planId" value={modo === 'plan' && planId ? planId : ''} />
          <div className={c('start-options')} role="radiogroup" aria-labelledby="registro-inicio">
            <div className={c(`mode-option${modo === 'prueba' ? ' is-selected' : ''}`)}>
              <button
                type="button"
                className={c('mode-head')}
                role="radio"
                aria-checked={modo === 'prueba'}
                // Primer radio del grupo: recibe el foco si el plan vuelve con error.
                data-campo="planId"
                onClick={() => setModo('prueba')}
              >
                <span className={c('radio-circle')} aria-hidden="true" />
                <span className={c('mode-text')}>
                  <span className={c('mode-title')}>{`Probar ${DIAS_DE_TRIAL} días gratis`}</span>
                  <span className={c('mode-desc')}>Todo lo del plan Profesional, sin tarjeta.</span>
                </span>
              </button>
            </div>

            {/* Sin planes con precio (la base no respondió), no se ofrece
                empezar con uno: la prueba sigue andando sola. */}
            {planes.length > 0 ? (
              <div className={c(`mode-option${modo === 'plan' ? ' is-selected' : ''}`)}>
                <button
                  type="button"
                  className={c('mode-head')}
                  role="radio"
                  aria-checked={modo === 'plan'}
                  onClick={() => setModo('plan')}
                >
                  <span className={c('radio-circle')} aria-hidden="true" />
                  <span className={c('mode-text')}>
                    <span className={c('mode-title')}>Empezar con un plan</span>
                    <span className={c('mode-desc')}>Cuota fija mensual en pesos, IVA incluido.</span>
                  </span>
                </button>

                <div className={c('plan-list')} role="radiogroup" aria-label="Elegí un plan">
                  {planes.map((plan) => {
                    const elegido = modo === 'plan' && planId === plan.id
                    return (
                      <button
                        key={plan.id}
                        type="button"
                        className={c(`plan-item${elegido ? ' is-selected' : ''}`)}
                        role="radio"
                        aria-checked={elegido}
                        data-plan={plan.id}
                        onClick={() => {
                          setModo('plan')
                          setPlanId(plan.id)
                        }}
                      >
                        <span className={c('plan-item-left')}>
                          <span className={c('plan-item-head')}>
                            <span className={c('plan-item-name')}>{plan.nombre}</span>
                            {plan.destacado ? <span className={c('plan-badge')}>Recomendado</span> : null}
                          </span>
                          <span className={c('plan-item-tag')}>{plan.detalle}</span>
                          {plan.proximas.map((funcion) => (
                            <span key={funcion} className={c('plan-item-soon')}>
                              {funcion} <span className={c('soon-badge')}>{PROXIMAMENTE}</span>
                            </span>
                          ))}
                        </span>
                        <span className={c('plan-item-price')}>
                          <span className={c('plan-amount')} style={{ display: 'block' }}>
                            $ {montoDeLista(plan.monto)}
                          </span>
                          <span className={c('plan-period')} style={{ display: 'block' }}>
                            / mes
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}
          </div>
          <ErrorDeCampo id="registro-plan-error" error={errorDe('planId')} />
        </div>

        {/* El honeypot, como el de la landing (app/sitio/formulario.tsx):
            tabIndex y aria-hidden lo sacan del teclado y del lector de
            pantalla — una persona que lo completara perdería su alta en
            silencio. */}
        <div className={c('trampa')} aria-hidden="true">
          <label htmlFor="registro-sitio-web">No completar</label>
          <input id="registro-sitio-web" name="sitio-web" type="text" tabIndex={-1} autoComplete="off" />
        </div>

        {errorGeneral ? (
          <p className={c('form-error')} role="alert">
            {errorGeneral}
          </p>
        ) : null}

        <div className={c('submit-wrap')}>
          <button type="submit" className={c('pill pill-coral')} disabled={enviando}>
            {enviando ? 'Creando…' : 'Crear mi negocio'}
          </button>
        </div>
      </form>

      <p className={c('auth-footer-note')}>
        ¿Ya tenés cuenta? <Link href="/">Entrá desde la dirección de tu negocio.</Link>
      </p>
    </section>
  )
}
