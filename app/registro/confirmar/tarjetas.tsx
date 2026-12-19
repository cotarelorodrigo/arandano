import Link from 'next/link'
import { c } from '../clases'

/**
 * "El link venció" (spec, tabla de *Al confirmar*: "El link venció. Volvé a
 * registrarte." + botón). Juice no dibujó este caso: es la tarjeta de estado
 * de "Revisá tu mail" con otro ícono y el botón principal de Juice.
 *
 * Vale para vencido Y para inexistente (un link mal copiado, uno de un
 * pendiente reemplazado por otro registro con el mismo mail): para la persona
 * los dos se arreglan igual, registrándose de nuevo.
 *
 * Sin hooks: la usan la página (servidor) y la confirmación (cliente), cuando
 * el link vence entre que se abrió la página y se tocó el botón.
 */
export function LinkVencido() {
  return (
    <section className={c('auth-card state-card')} aria-labelledby="link-vencido">
      <div className={c('state-icon')} aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="10" />
          <polyline points="12 6 12 12 16 14" />
        </svg>
      </div>
      <h1 className={c('state-title')} id="link-vencido">
        El link venció
      </h1>
      <p className={c('state-body')}>Volvé a registrarte y te mandamos uno nuevo. Dura 24 horas.</p>
      <Link href="/registro" className={c('pill pill-coral state-action')}>
        Volver a registrarme
      </Link>
    </section>
  )
}
