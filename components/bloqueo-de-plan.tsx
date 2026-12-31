import Link from 'next/link'
import { Lock } from 'lucide-react'
import type { Interruptor } from '@/lib/planes/funciones'
import { dondeEstaDisponible } from '@/lib/planes/proximamente'

/**
 * Lo que dibuja una pantalla cuya función no está en el plan del local (spec
 * docs/superpowers/specs/2026-12-03-funciones-por-plan-design.md, decisión 4):
 * **lo bloqueado se ve, no se esconde**. El dueño se entera de qué plan lo
 * incluye y llega a cambiarlo en un toque — la función también vende.
 *
 * `plan` es `FuncionesDelLocal.disponibleEn(...)`: el plan activo más barato
 * que la incluye. `null` cuando ninguno la tiene (un recorte, o una excepción
 * por debajo del plan): ahí no se promete un plan que no existe ni se manda a
 * /suscripcion, que sería mandarlo a ningún lado.
 *
 * `funcion` decide si se dice que está o que va a estar
 * (lib/planes/proximamente.ts).
 *
 * `que` es el sujeto de la oración ("El bot de WhatsApp", "Facturar con
 * ARCA"): singular y masculino, porque el copy concuerda con "incluido".
 *
 * El link sólo para el dueño (`esDuenio`, que por default es `false`): a
 * cualquier otro rol /suscripcion le da 403, y un link a un 403 es peor que
 * ninguno. Falla cerrado como el resto: olvidarse de pasarlo esconde el link,
 * no lo muestra de más. Mismo criterio que las franjas de cobro
 * (components/suscripcion/aviso-de-cobro.tsx).
 *
 * Gris y no ámbar, con el criterio de docs/sistema-de-diseno.md (*Los tres
 * estados*): no hay nada que esté mal ni que haya que resolver ya, es
 * información — el mismo tono que las franjas de trial y de suba. Y
 * `role="status"`, no `alert`, por lo mismo que ellas.
 */
export function BloqueoDePlan({
  funcion,
  plan,
  que,
  esDuenio = false,
}: {
  funcion: Interruptor
  plan: string | null
  que: string
  esDuenio?: boolean
}) {
  return (
    <div
      role="status"
      data-bloqueo-de-plan=""
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border bg-muted px-[14px] py-3 text-[13px] text-foreground lg:px-[18px]"
    >
      <Lock aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        {dondeEstaDisponible(funcion, que, plan)}
      </span>
      {plan && esDuenio ? (
        <Link href="/suscripcion" className="shrink-0 font-semibold underline underline-offset-3">
          Cambiar de plan
        </Link>
      ) : null}
    </div>
  )
}
