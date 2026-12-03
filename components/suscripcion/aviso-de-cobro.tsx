import Link from 'next/link'
import { AlertTriangle, CalendarClock, TrendingDown, TrendingUp } from 'lucide-react'
import type { RolUsuario } from '@/lib/auth/sesion'
import { formatearFechaCorta, formatearPrecio } from '@/lib/formato/mostrar'
import { diasRestantes, type Aviso } from '@/lib/suscripcion/avisos'

/**
 * Las franjas de cobro que van arriba de cada pantalla de la app (las arma
 * `avisosDeCobro`, lib/suscripcion/avisos.ts; las dibuja app/(app)/layout.tsx).
 *
 * El copy sale del plan (Task 8) y del spec. Tonos, con el criterio de
 * docs/sistema-de-diseno.md (*Los tres estados*): la gracia es ámbar —"mirá
 * esto", todavía se puede resolver— y no rojo; trial y suba son información,
 * en el gris de siempre.
 *
 * Qué avisos llegan acá lo decide `avisosDeCobro`, no este archivo: entre
 * otras cosas, el silencio de los primeros días de gracia de un local que paga
 * (Ruling 12, `DIAS_DE_GRACIA_SILENCIOSA`). Si llega una gracia, se dibuja.
 *
 * `role="status"` y no `alert`: se dibuja en cada pantalla, y un lector de
 * pantalla que interrumpe en cada navegación entrena a ignorarlo.
 */
export function AvisosDeCobro({ avisos, rol, ahora }: { avisos: Aviso[]; rol: RolUsuario; ahora: Date }) {
  if (avisos.length === 0) return null
  return (
    <div className="flex flex-col">
      {avisos.map((a) => (
        <AvisoDeCobro key={a.tipo === 'recorte' ? `recorte-${a.rotulo}-${a.desde.getTime()}` : a.tipo} aviso={a} rol={rol} ahora={ahora} />
      ))}
    </div>
  )
}

const FRANJA = 'flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-2.5 text-[13px] lg:px-7'
const BOTON = 'shrink-0 font-semibold underline underline-offset-3'

function AvisoDeCobro({ aviso, rol, ahora }: { aviso: Aviso; rol: RolUsuario; ahora: Date }) {
  if (aviso.tipo === 'gracia') {
    return (
      <div role="status" data-aviso="gracia" className={`${FRANJA} bg-warn-soft text-warn`}>
        <AlertTriangle aria-hidden="true" className="size-4 shrink-0" />
        {rol === 'DUENO' && aviso.trialVencido ? (
          <>
            <span className="min-w-0 flex-1">
              Tu prueba terminó. Elegí un plan antes del {formatearFechaCorta(aviso.suspendeEl)} para no perder
              el acceso.
            </span>
            <Link href="/suscripcion" className={BOTON}>
              Elegir plan
            </Link>
          </>
        ) : rol === 'DUENO' ? (
          <>
            <span className="min-w-0 flex-1">
              Tu pago no entró. Si no se regulariza, el local se suspende el{' '}
              {formatearFechaCorta(aviso.suspendeEl)}.
            </span>
            <Link href="/suscripcion" className={BOTON}>
              Ir a suscripción
            </Link>
          </>
        ) : (
          <span className="min-w-0 flex-1">Hay un problema con el pago del local. Avisale al dueño.</span>
        )}
      </div>
    )
  }

  if (aviso.tipo === 'trial') {
    const n = diasRestantes(aviso.hasta, ahora)
    return (
      <div role="status" data-aviso="trial" className={`${FRANJA} bg-muted text-foreground`}>
        <CalendarClock aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          {n === 1 ? 'Te queda 1 día de prueba.' : `Te quedan ${n} días de prueba.`}
        </span>
        <Link href="/suscripcion" className={BOTON}>
          Elegir plan
        </Link>
      </div>
    )
  }

  if (aviso.tipo === 'recorte') {
    // Una cantidad lleva `{n}` en el rótulo ("{n} usuarios"); un interruptor
    // es el nombre a secas. Con eso alcanza para distinguirlos sin cargar la
    // clave de la función en el aviso.
    const cantidad = aviso.rotulo.includes('{n}')
    return (
      <div role="status" data-aviso="recorte" className={`${FRANJA} bg-muted text-foreground`}>
        <TrendingDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          {cantidad
            ? `Desde el ${formatearFechaCorta(aviso.desde)}, tu plan pasa a ${aviso.rotulo.replace('{n}', String(aviso.valor))}.`
            : `Desde el ${formatearFechaCorta(aviso.desde)}, tu plan deja de incluir ${aviso.rotulo}.`}
        </span>
      </div>
    )
  }

  return (
    <div role="status" data-aviso="suba" className={`${FRANJA} bg-muted text-foreground`}>
      <TrendingUp aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        Desde el {formatearFechaCorta(aviso.desde)}, tu plan {aviso.plan} pasa a{' '}
        {formatearPrecio(String(aviso.monto))} por mes.
      </span>
    </div>
  )
}
