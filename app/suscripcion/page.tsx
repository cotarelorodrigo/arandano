import Link from 'next/link'
import { ArrowLeft, LogOut } from 'lucide-react'
import { exigirDuenioParaSuscripcion, type Sesion } from '@/lib/auth/sesion'
import { formatearFechaCorta, formatearPrecio } from '@/lib/formato/mostrar'
import { finDeGracia, graciaSilenciosa } from '@/lib/suscripcion/acceso'
import { configuracionMercadoPago } from '@/lib/suscripcion/configuracion'
import { suscripcionDelLocal } from '@/lib/suscripcion/consultar'
import { puertoMercadoPago } from '@/lib/suscripcion/mercadopago'
import { preciosDePlanes, type PrecioPlan } from '@/lib/suscripcion/precios'
import { ErrorDeMercadoPago, type EstadoSuscripcionMp } from '@/lib/suscripcion/puerto'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import estilosEncabezado from '@/components/shell/encabezado.module.css'
import { salir } from '@/app/(app)/acciones'
import { CambiarPlan, DarDeBaja, ElegirPlan, type PlanDePantalla } from './formularios'

// El estado cambia por webhooks de Mercado Pago, que no pasan por ninguna
// action de esta pantalla: nada de lo que muestra se puede cachear.
export const dynamic = 'force-dynamic'

/**
 * Suscribirse, cambiar de plan y darse de baja (spec
 * 2026-12-02-suscripcion-mercado-pago, *Suscribirse* y *Cambiar de plan y
 * darse de baja*). Sólo el dueño, con el acceso que sea: es la única pantalla
 * que un local suspendido por falta de pago sigue sirviendo (decisión 11).
 *
 * Los estados, en orden de precedencia:
 *
 * 1. **Exento** (`accesoHasta === null`): una línea y nada más. Es lo que ve
 *    el canario, y lo que asserta el smoke.
 * 2. **Sin credenciales de Mercado Pago**: el estado del local, y que el cobro
 *    todavía no está disponible. No es un 500: el barrido del smoke la visita.
 * 3. **Suscripción autorizada**: cambiar de plan y dar de baja. Con el acceso
 *    atrasado (gracia pasado el silencio del Ruling 12, o suspendido), pagar
 *    con otro medio en lugar de cambiar de plan (Ruling 14).
 * 4. **Sin suscripción autorizada** (ninguna, o una pending abandonada): los
 *    tres planes y el mail de Mercado Pago.
 *
 * **Al volver de Mercado Pago no se confía en el query string**: si la base
 * todavía dice `pending`, se le pregunta a Mercado Pago. El webhook puede
 * tardar más que la vuelta del dueño, y lo que Mercado Pago contesta es la
 * verdad. Si Mercado Pago no responde, vale lo que diga la base.
 */
export default async function PaginaSuscripcion({
  searchParams,
}: {
  searchParams?: Promise<{ plan?: string | string[] }>
} = {}) {
  // `?plan=<id>` lo trae el registro público (el plan que el dueño eligió
  // antes de confirmar el mail). Es sólo una sugerencia visual: se resalta si
  // coincide con un plan activo de la lista y, si no (id viejo, inventado,
  // repetido), la pantalla se ve como siempre. No se usa para nada más: el
  // plan que se contrata sigue siendo el del botón que se toque.
  const planPedido = (await searchParams)?.plan
  const sesion = await exigirDuenioParaSuscripcion()
  const { tenant } = sesion
  const ahora = new Date()

  if (tenant.accesoHasta === null) {
    return (
      <Marco sesion={sesion}>
        <p className="text-sm text-foreground">Este local no tiene cobro.</p>
      </Marco>
    )
  }
  const accesoHasta = tenant.accesoHasta

  const configuracion = configuracionMercadoPago()
  const [precios, viva] = await Promise.all([preciosDePlanes(ahora), suscripcionDelLocal(tenant.id)])

  let estadoMp: string | null = viva?.estadoMp ?? null
  let recienAutorizada = false
  if (configuracion && viva && viva.estadoMp === 'pending') {
    const leido = await estadoEnMercadoPago(configuracion.accessToken, viva.mpPreapprovalId)
    if (leido) {
      recienAutorizada = leido === 'authorized'
      estadoMp = leido
    }
  }
  const autorizada = estadoMp === 'authorized'
  // Ruling 14 (revisión final, I1): Mercado Pago no cancela la suscripción
  // hasta el tercer débito rechazado, así que un local en gracia o suspendido
  // suele seguir con una authorized viva. Ahí cambiarle el monto no sirve: lo
  // que necesita es pagar con otro medio. No durante el silencio del Ruling
  // 12: el débito puede estar por acreditarse, y otro medio sería pagar dos
  // veces el mismo mes.
  const atrasado =
    tenant.acceso === 'suspendido_por_pago' ||
    (tenant.acceso === 'gracia' && !graciaSilenciosa({ estado: tenant.estado, accesoHasta }, ahora))
  // Hasta cuándo sigue andando si da de baja: suspendido, ya no anda.
  const andaHasta =
    tenant.acceso === 'suspendido_por_pago'
      ? null
      : formatearFechaCorta(tenant.acceso === 'gracia' ? finDeGracia(accesoHasta) : accesoHasta)

  const planes: PlanDePantalla[] = precios.map((p) => ({
    ...planDePantalla(p, tenant.planId),
    preseleccionado: typeof planPedido === 'string' && p.planId === planPedido,
  }))
  const planActual = precios.find((p) => p.planId === tenant.planId) ?? null

  return (
    <Marco sesion={sesion}>
      {recienAutorizada ? (
        <Alert className="border-transparent bg-ok-soft text-ok">
          <AlertDescription className="text-ok">Listo. El primer cobro entra en unos minutos.</AlertDescription>
        </Alert>
      ) : null}

      <Card titulo="Estado del local">
        <div className="flex flex-col gap-1 p-[14px] lg:p-[18px]">
          <p className="text-sm text-foreground">
            {lineaDeEstado({ tenant, accesoHasta, autorizada, ahora })}
          </p>
          {planActual ? (
            <p className="text-sm text-muted-foreground">
              Plan {planActual.nombre}: {formatearPrecio(String(planActual.vigente))} por mes.
            </p>
          ) : null}
        </div>
      </Card>

      {!configuracion ? (
        <p className="text-sm text-foreground">El cobro todavía no está disponible.</p>
      ) : autorizada ? (
        <>
          {atrasado ? (
            <Card titulo="Pagar con otro medio">
              <div className="flex flex-col gap-3 p-[14px] lg:p-[18px]">
                <p className="text-sm text-muted-foreground">
                  Suscribite de nuevo con otra tarjeta o cuenta de Mercado Pago. La suscripción actual se da de
                  baja antes de crear la nueva, así no se te cobra dos veces.
                </p>
                <ElegirPlan planes={planes} mailInicial={viva?.payerEmail ?? sesion.usuario.email} />
              </div>
            </Card>
          ) : (
            <Card titulo="Cambiar de plan">
              <div className="p-[14px] lg:p-[18px]">
                <CambiarPlan planes={planes} />
              </div>
            </Card>
          )}
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
            {andaHasta ? (
              <p className="text-xs text-muted-foreground">Si das de baja, el local sigue andando hasta el {andaHasta}.</p>
            ) : (
              <span />
            )}
            <DarDeBaja activoHasta={andaHasta} />
          </div>
        </>
      ) : (
        <Card titulo="Elegí tu plan">
          <div className="p-[14px] lg:p-[18px]">
            <ElegirPlan planes={planes} mailInicial={viva?.payerEmail ?? sesion.usuario.email} />
          </div>
        </Card>
      )}
    </Marco>
  )
}

/** El estado en Mercado Pago, o `null` si no contestó (vale lo de la base). */
async function estadoEnMercadoPago(token: string, id: string): Promise<EstadoSuscripcionMp | null> {
  try {
    return (await puertoMercadoPago(token).leerSuscripcion(id)).estado
  } catch (e) {
    if (e instanceof ErrorDeMercadoPago) return null
    throw e
  }
}

function lineaDeEstado({
  tenant,
  accesoHasta,
  autorizada,
  ahora,
}: {
  tenant: Sesion['tenant']
  accesoHasta: Date
  autorizada: boolean
  ahora: Date
}): string {
  const suspende = formatearFechaCorta(finDeGracia(accesoHasta))
  // Un trial vencido nunca pagó: no se le dice que un pago falló (ruling 7,
  // mismo criterio que el aviso de components/suscripcion/aviso-de-cobro.tsx,
  // cuyo "Elegir plan" lo trae justo a esta línea).
  const trial = tenant.estado === 'TRIAL'
  if (tenant.acceso === 'suspendido_por_pago') {
    if (trial) return 'Tu prueba terminó y el local está suspendido. Elegí un plan para volver a usarlo.'
    // Con una authorized viva, "elegí un plan" no se entendería: ya tiene uno
    // y el débito no entró (Ruling 14).
    if (autorizada) return `El local está suspendido por falta de pago desde el ${suspende}. Pagá con otro medio para volver a usarlo.`
    return `El local está suspendido por falta de pago desde el ${suspende}. Elegí un plan para volver a usarlo.`
  }
  // Ruling 12: los primeros días de gracia de un local que paga no se dice que
  // el pago no entró — casi siempre es el webhook del cobro que no llegó.
  if (tenant.acceso === 'gracia' && graciaSilenciosa({ estado: tenant.estado, accesoHasta }, ahora)) {
    if (autorizada) return `Activo. El débito del ${formatearFechaCorta(accesoHasta)} se está procesando.`
    return `Activo hasta el ${formatearFechaCorta(accesoHasta)}.`
  }
  if (tenant.acceso === 'gracia') {
    if (trial) return `Tu prueba terminó. El local sigue andando hasta el ${suspende}: elegí un plan antes para no perder el acceso.`
    return `El pago no entró. El local sigue andando hasta el ${suspende}, y después se suspende.`
  }
  if (trial) return `En prueba hasta el ${formatearFechaCorta(accesoHasta)}.`
  if (autorizada) return `Activo. Próximo débito: ${formatearFechaCorta(accesoHasta)}.`
  return `Activo hasta el ${formatearFechaCorta(accesoHasta)}.`
}

function planDePantalla(p: PrecioPlan, planActualId: string | null): PlanDePantalla {
  return {
    clave: p.clave,
    nombre: p.nombre,
    vigente: formatearPrecio(String(p.vigente)),
    proximo: p.proximo
      ? { monto: formatearPrecio(String(p.proximo.monto)), desde: formatearFechaCorta(p.proximo.desde) }
      : null,
    actual: p.planId === planActualId,
  }
}

function Card({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col overflow-hidden rounded-2xl border bg-card">
      <h2 className="border-b px-[14px] py-3 text-[15px] font-semibold text-foreground lg:px-[18px] lg:py-[13px]">
        {titulo}
      </h2>
      {children}
    </section>
  )
}

/**
 * El encabezado propio de esta pantalla. No es `<Encabezado>`
 * (components/shell/encabezado.tsx) porque aquél trae el `SidebarTrigger`, y
 * acá no hay sidebar (ver app/suscripcion/layout.tsx); el <h1> sí paga la
 * misma clase, para que el título se lea igual que en el resto de la app.
 *
 * "Volver" sólo si hay adónde: a un local suspendido por pago, cualquier otra
 * pantalla lo trae de vuelta acá. "Salir" siempre, porque para ese mismo dueño
 * ésta es la única pantalla y el sidebar con el botón no existe.
 */
function Marco({ sesion, children }: { sesion: Sesion; children: React.ReactNode }) {
  const puedeVolver = sesion.tenant.acceso !== 'suspendido_por_pago'
  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b bg-card px-3 lg:h-[66px] lg:gap-4 lg:px-7">
        {puedeVolver ? (
          <Link
            href="/"
            aria-label="Volver"
            className="flex size-[38px] shrink-0 items-center justify-center rounded-[10px]"
          >
            <ArrowLeft aria-hidden="true" className="size-[21px]" />
          </Link>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-px">
          <h1 className={`${estilosEncabezado.titulo} truncate text-foreground`}>Suscripción</h1>
          <p className="truncate text-[11px] text-muted-foreground">{sesion.tenant.nombre}</p>
        </div>
        <form action={salir}>
          <Button type="submit" variant="ghost" size="icon" aria-label="Salir">
            <LogOut aria-hidden="true" />
          </Button>
        </form>
      </header>
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-[14px] lg:p-7">{children}</div>
    </>
  )
}
