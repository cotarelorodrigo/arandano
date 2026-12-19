'use client'

import { useActionState, useState } from 'react'
import { cambiarDePlan, darDeBaja, suscribir, type EstadoDeSuscripcion } from './acciones'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

// Acá y no en acciones.ts: aquel archivo es 'use server' y sólo puede exportar
// funciones async.
const INICIAL: EstadoDeSuscripcion = { error: null, aviso: null }

/**
 * Un plan tal como lo dibuja la pantalla: con la plata y las fechas ya
 * formateadas en el servidor (`lib/formato/mostrar`), así no cruza ningún
 * `Date` la frontera ni se formatea con el huso del navegador.
 */
export type PlanDePantalla = {
  clave: 'BASICO' | 'NEGOCIO' | 'PROFESIONAL'
  nombre: string
  vigente: string
  /** La suba anunciada: "Desde el 01/01/2027: $ 89.900,00". */
  proximo: { monto: string; desde: string } | null
  actual: boolean
  /**
   * El plan que el dueño eligió al registrarse (`/suscripcion?plan=<id>`):
   * sólo se resalta en `ElegirPlan`, no cambia qué hace ningún botón.
   */
  preseleccionado?: boolean
}

const ROTULO = 'text-[11px] font-semibold text-foreground-soft'

function Resultado({ estado }: { estado: EstadoDeSuscripcion }) {
  if (estado.error) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{estado.error}</AlertDescription>
      </Alert>
    )
  }
  if (estado.aviso) {
    return (
      <Alert>
        <AlertDescription>{estado.aviso}</AlertDescription>
      </Alert>
    )
  }
  return null
}

function Precio({ plan }: { plan: PlanDePantalla }) {
  return (
    <div className="flex flex-col gap-0.5">
      <p className="text-[15px] font-semibold text-foreground">{plan.nombre}</p>
      <p className="text-sm text-foreground">
        {plan.vigente} <span className="text-muted-foreground">por mes</span>
      </p>
      {plan.proximo ? (
        <p className="text-xs text-warn">
          Desde el {plan.proximo.desde}: {plan.proximo.monto} por mes.
        </p>
      ) : null}
    </div>
  )
}

/**
 * Sin suscripción autorizada: los tres planes y el mail de Mercado Pago.
 *
 * Un solo formulario con un botón de envío por plan (`name="clave"`): el plan
 * elegido viaja en el botón que se tocó, así que funciona igual sin
 * JavaScript. La action redirige al checkout de Mercado Pago.
 */
export function ElegirPlan({ planes, mailInicial }: { planes: PlanDePantalla[]; mailInicial: string }) {
  const [estado, accion, pendiente] = useActionState(suscribir, INICIAL)
  // Controlado: desde React 19 un <form action> resetea sus campos no
  // controlados después de cada envío, también cuando vuelve un error — un
  // mail mal tipeado desaparecería abajo del "revisá el mail".
  const [mail, setMail] = useState(mailInicial)

  return (
    <form action={accion} className="flex flex-col gap-3 lg:gap-[14px]">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="payerEmail" className={ROTULO}>
          Mail de tu cuenta de Mercado Pago
        </Label>
        <Input
          id="payerEmail"
          name="payerEmail"
          type="email"
          autoComplete="email"
          required
          value={mail}
          onChange={(e) => setMail(e.target.value)}
          className="h-10 rounded-[9px]"
        />
        <p className="text-xs text-muted-foreground">Tiene que ser el mail de la cuenta con la que vas a pagar.</p>
      </div>

      <Resultado estado={estado} />

      <ul className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        {planes.map((p) => (
          <li
            key={p.clave}
            data-preseleccionado={p.preseleccionado ? 'true' : undefined}
            className={`flex flex-col justify-between gap-3 rounded-xl border bg-card p-[14px] ${p.preseleccionado ? 'border-primary ring-1 ring-primary' : ''}`}
          >
            <Precio plan={p} />
            {p.preseleccionado ? (
              <p className="text-xs font-semibold text-primary">El plan que elegiste al registrarte</p>
            ) : null}
            <Button
              type="submit"
              name="clave"
              value={p.clave}
              disabled={pendiente}
              autoFocus={p.preseleccionado}
              className="h-12 rounded-[11px] lg:h-[38px] lg:rounded-[9px]"
            >
              Elegir {p.nombre}
            </Button>
          </li>
        ))}
      </ul>
    </form>
  )
}

/** Con suscripción autorizada: pasar a otro plan. */
export function CambiarPlan({ planes }: { planes: PlanDePantalla[] }) {
  const [estado, accion, pendiente] = useActionState(cambiarDePlan, INICIAL)
  const otros = planes.filter((p) => !p.actual)

  return (
    <form action={accion} className="flex flex-col gap-3">
      <Resultado estado={estado} />
      <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {otros.map((p) => (
          <li key={p.clave} className="flex flex-col justify-between gap-3 rounded-xl border bg-card p-[14px]">
            <Precio plan={p} />
            <Button
              type="submit"
              name="clave"
              value={p.clave}
              variant="outline"
              disabled={pendiente}
              className="h-12 rounded-[11px] lg:h-[38px] lg:rounded-[9px]"
            >
              Pasar a {p.nombre}
            </Button>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        Sin prorrateo: el próximo débito ya sale con el precio del plan nuevo.
      </p>
    </form>
  )
}

/**
 * La baja, detrás de una confirmación que dice que es irreversible y hasta
 * cuándo sigue andando el local (spec, *Cambiar de plan y darse de baja*).
 * `activoHasta` null: el local ya está suspendido y no hay fecha que prometer.
 *
 * El botón que confirma es un submit común y no `AlertDialogAction`: aquél
 * cierra el diálogo al tocarlo, y un error de Mercado Pago tiene que verse
 * acá adentro. Si sale bien, la pantalla se revalida, la suscripción deja de
 * estar viva y este componente entero desaparece con el diálogo.
 */
export function DarDeBaja({ activoHasta }: { activoHasta: string | null }) {
  const [estado, accion, pendiente] = useActionState(darDeBaja, INICIAL)

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="destructive" className="h-12 rounded-[11px] lg:h-[38px] lg:rounded-[9px]">
          Dar de baja
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <form action={accion} className="flex flex-col gap-4">
          <AlertDialogHeader>
            <AlertDialogTitle>¿Dar de baja la suscripción?</AlertDialogTitle>
            <AlertDialogDescription>
              Es irreversible: Mercado Pago deja de cobrarte y, para volver, vas a tener que suscribirte de
              nuevo.{activoHasta ? ` El local sigue activo hasta el ${activoHasta}.` : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Resultado estado={estado} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pendiente}>Cancelar</AlertDialogCancel>
            <Button type="submit" variant="destructive" disabled={pendiente}>
              {pendiente ? 'Dando de baja…' : 'Dar de baja'}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}
