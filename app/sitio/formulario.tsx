'use client'

import { useActionState, useEffect, useId } from 'react'
import { registrarEnSitio } from '@/lib/observabilidad/sitio'
import { DIAS_DE_TRIAL } from '@/lib/suscripcion/acceso'
import { enviarLead, type EstadoLead } from './acciones'
import { c } from './clases'
import { Dialogo } from './interacciones'

// El estado inicial vive acá y no en acciones.ts: ese archivo es 'use server' y
// sólo puede exportar funciones async. Mismo patrón que login, usuarios,
// inventario y ventas; test/use-server.test.ts lo fija.
const INICIAL: EstadoLead = { error: null, enviado: false }

/** Lo que dice el botón que envía: exactamente lo que pasa al apretarlo. */
export const TEXTO_DEL_BOTON = 'Que me escriban'

/**
 * La pantalla de gracias, sin hooks y exportada aparte: este repo no tiene
 * jsdom, y `renderToStaticMarkup` no puede disparar la transición de
 * `useActionState` a `enviado: true`. Separada, se puede afirmar que sin
 * número no dibuja un `wa.me` que manda a la nada.
 *
 * El texto NO es el de Juice ("En unos minutos te escribimos por WhatsApp"):
 * el alta la hace una persona, no hay plazo que prometer, y quien dejó un mail
 * no espera un WhatsApp. Es la `.modal-success` de Juice con el texto de lo
 * que pasa de verdad.
 */
export function PantallaDeGracias({ whatsapp }: { whatsapp: string }) {
  return (
    <div className={c('modal-success')} style={{ display: 'block' }}>
      ¡Listo! Recibimos tus datos. Te escribimos a la brevedad para dejarte el local armado.
      {whatsapp ? (
        <>
          {' '}
          Si querés apurarlo,{' '}
          <a
            className={c('enterprise-link')}
            href={`https://wa.me/${whatsapp}`}
            data-clic="whatsapp"
            data-lugar="gracias"
          >
            mandanos un WhatsApp
          </a>
          .
        </>
      ) : null}
    </div>
  )
}

/**
 * El diálogo "¿Preferís que te contactemos?", conectado a `enviarLead`.
 *
 * DESDE EL REGISTRO PÚBLICO (2026-12-19) ES EL CAMINO SECUNDARIO: el principal
 * es `/registro`, donde cada uno arma su local solo. Éste queda para quien
 * prefiere que le escriba una persona, y para Premium ("Escribinos y lo
 * armamos a medida"). Por eso el título ya no invita a probar —eso lo hace el
 * link— sino que dice lo que este formulario hace.
 *
 * UN SOLO CAMPO. Juice dibujó un segundo, "Nombre o rubro de tu local
 * (opcional)", que el servidor no guarda: `enviarLead` recibe un contacto y
 * nada más (Task 5 del cierre del rediseño), y un campo que se descarta en
 * silencio le hace escribir a alguien algo que nadie va a leer. Se fue.
 *
 * Los `id` salen de `useId()` y no están escritos a mano: si el formulario se
 * llega a montar dos veces, dos `id` fijos chocarían y el <label> quedaría
 * apuntando al campo equivocado (Critical C2 de la review final del cierre).
 *
 * El honeypot va escondido con posición absoluta y no con display:none: varios
 * bots saltean los campos ocultos por CSS obvio. tabIndex y aria-hidden lo
 * sacan del camino del teclado y del lector de pantalla — si una persona lo
 * completa, su lead se pierde en silencio, que es la peor falla posible acá.
 */
export function DialogoDePrueba({ whatsapp }: { whatsapp: string }) {
  const [estado, accion, enviando] = useActionState(enviarLead, INICIAL)
  const idContacto = useId()
  const idHoneypot = useId()
  const idTitulo = useId()

  // Cuando el servidor lo guardó, y sin el contacto, que es un dato personal.
  useEffect(() => {
    if (estado.enviado) registrarEnSitio('lead_enviado')
  }, [estado.enviado])

  return (
    <Dialogo cual="prueba" idTitulo={idTitulo}>
      <h3 className={c('modal-title')} id={idTitulo}>
        ¿Preferís que te contactemos?
      </h3>
      <p className={c('modal-desc')}>
        Dejanos tu WhatsApp o mail y te armamos el local con tu propia dirección (ej. tulocal.arandano.app) y datos
        de ejemplo, con {DIAS_DE_TRIAL} días gratis para probarlo.
      </p>

      {estado.enviado ? (
        <PantallaDeGracias whatsapp={whatsapp} />
      ) : (
        <form action={accion}>
          {estado.error ? (
            <p role="alert" className={c('modal-desc')}>
              {estado.error}
            </p>
          ) : null}
          <label htmlFor={idContacto} style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
            Tu WhatsApp o tu mail
          </label>
          <input
            id={idContacto}
            type="text"
            className={c('modal-input')}
            name="contacto"
            placeholder="Tu WhatsApp o email"
            required
            maxLength={200}
            autoComplete="off"
          />
          <div style={{ position: 'absolute', top: 0, left: -9999, width: 0, height: 0, overflow: 'hidden' }} aria-hidden="true">
            <label htmlFor={idHoneypot}>No completar</label>
            <input id={idHoneypot} name="sitio-web" type="text" tabIndex={-1} autoComplete="off" />
          </div>
          <button type="submit" className={c('pill pill-coral modal-submit')} disabled={enviando}>
            {enviando ? 'Enviando...' : TEXTO_DEL_BOTON}
          </button>
        </form>
      )}
    </Dialogo>
  )
}
