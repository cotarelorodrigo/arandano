'use client'

import { useActionState, useState } from 'react'
import { Info } from 'lucide-react'
import { guardar, verificar, yaDelegue, type EstadoFiscalDePantalla } from './acciones'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ALICUOTAS, ALICUOTA_GENERAL } from '@/lib/facturacion/alicuotas'
import { mostrarCuit } from '@/lib/facturacion/cuit'
// `import type`: configuracion.ts toca Postgres, y este archivo va al navegador
// (test/limite-cliente-servidor.test.ts).
import type { ConfiguracionFiscalDelLocal } from '@/lib/facturacion/configuracion'
import { BloqueoDePlan } from '@/components/bloqueo-de-plan'
import { PROXIMAMENTE, esProxima } from '@/lib/planes/proximamente'
import estilos from './tipografia.module.css'

// Acá y no en acciones.ts: aquel archivo es 'use server' y sólo puede exportar
// funciones async.
const INICIAL: EstadoFiscalDePantalla = { error: null, aviso: null }

type Condicion = ConfiguracionFiscalDelLocal['condicion']

const CONDICIONES: { valor: Condicion; rotulo: string }[] = [
  { valor: 'MONOTRIBUTO', rotulo: 'Monotributo' },
  { valor: 'RESPONSABLE_INSCRIPTO', rotulo: 'Responsable inscripto' },
  { valor: 'EXENTO', rotulo: 'Exento' },
  { valor: 'NO_ALCANZADO', rotulo: 'No alcanzado' },
]

/**
 * Lo que hace el LOCAL en ARCA para delegar (instructivo oficial "Delegación de
 * Webservices ARCA con el Administrador de Relaciones", sección 2.3). El paso 3
 * lleva el CUIT de Arándano, que se dibuja aparte para poder copiarlo.
 *
 * Después de estos cinco hay un sexto que no es del local: Arándano acepta la
 * designación con su propia clave fiscal. Por eso el alta no es autoservicio, y
 * por eso existe el botón "Ya delegué" (spec 2026-11-29, decisión 5).
 */
export const PASOS_DE_DELEGACION = [
  'Entrá a ARCA con tu clave fiscal y abrí el Administrador de Relaciones.',
  'Tocá "Nueva Relación" y buscá el servicio Facturación Electrónica, dentro de Webservices.',
  'En "Representante", cargá el CUIT de Arándano.',
  'Confirmá. ARCA te va a avisar que Arándano también tiene que hacer su parte: es normal.',
  'Volvé acá y tocá "Ya delegué".',
] as const

/**
 * Si el formulario se puede mandar. No es la validación —ésa es del servidor,
 * en `guardarConfiguracionFiscal`—: es para no ofrecer un botón que se sabe que
 * va a rebotar. Un responsable inscripto que emite Factura M o A con leyenda
 * todavía no se puede configurar (spec, decisión 7).
 */
export function puedeGuardar(condicion: Condicion | '', facturaA: 'si' | 'no' | ''): boolean {
  if (condicion === '') return false
  if (condicion === 'RESPONSABLE_INSCRIPTO') return facturaA === 'si'
  return true
}

const ROTULO = 'text-[11px] font-semibold text-foreground-soft'
const GRUPO = 'w-full gap-0.5 rounded-[10px] bg-muted p-[3px]'
const ITEM =
  'flex-1 rounded-lg text-xs font-medium text-muted-foreground data-[state=on]:bg-card data-[state=on]:font-semibold data-[state=on]:text-foreground data-[state=on]:shadow-sm'

function Card({ titulo, accesorio, children }: { titulo: string; accesorio?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="flex flex-col overflow-hidden rounded-2xl border bg-card">
      <div className="flex items-center justify-between gap-3 border-b px-[14px] py-3 lg:px-[18px] lg:py-[13px]">
        <h2 className={`${estilos.tituloDeCard} text-foreground`}>{titulo}</h2>
        {accesorio}
      </div>
      {children}
    </section>
  )
}

/**
 * El pie de una card: los botones. De Juice (2026-12-14,
 * `gen_l6V8GvPI2Ne1P3_buW6ly9gQ`), sólo en escritorio: una banda tenue con
 * borde arriba y los botones a la derecha, separada del cuerpo. En el teléfono
 * queda como estaba: los botones a todo el ancho, debajo de lo último.
 */
const PIE =
  'flex flex-col gap-2 px-[14px] pb-[14px] lg:flex-row lg:justify-end lg:border-t lg:bg-muted/50 lg:px-[18px] lg:py-3'

/** El cuerpo de una card: un poco más de aire entre bloques en escritorio. */
const CUERPO = 'flex flex-col gap-3 p-[14px] lg:gap-[18px] lg:p-[18px]'

function Resultado({ estado }: { estado: EstadoFiscalDePantalla }) {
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

const CHIP = 'h-auto border-transparent px-[9px] py-[3px] text-[11px] font-semibold'

function ChipEstadoFiscal({ configuracion }: { configuracion: ConfiguracionFiscalDelLocal | null }) {
  if (!configuracion) return <Badge className={`${CHIP} bg-muted text-foreground-soft`}>Sin configurar</Badge>
  if (configuracion.estado === 'VERIFICADA') {
    return <Badge className={`${CHIP} bg-ok-soft text-ok`}>Verificada</Badge>
  }
  return <Badge className={`${CHIP} bg-warn-soft text-warn`}>Sin verificar</Badge>
}

/**
 * `soloLectura` es ARCA fuera del plan (funciones por plan, Task 5): los datos
 * se ven, pero no se cambian. Un `<fieldset disabled>` apaga de una todos los
 * controles de adentro —inputs y los botones de los ToggleGroup—, y es HTML:
 * no depende de que cada control se acuerde de su propio `disabled`. Con
 * `contents` no dibuja nada: el layout del formulario queda igual. El botón de
 * guardar ni se dibuja: un botón apagado invita a buscar cómo prenderlo, y eso
 * ya lo dice el bloqueo de arriba. La puerta de verdad es `guardar`, que
 * rechaza igual.
 */
function DatosFiscales({
  configuracion,
  soloLectura,
}: {
  configuracion: ConfiguracionFiscalDelLocal | null
  soloLectura: boolean
}) {
  const [estado, accion, pendiente] = useActionState(guardar, INICIAL)
  // Sin default: la condición fiscal es una afirmación legal. Se pregunta, no
  // se infiere, y un valor preseleccionado es una inferencia.
  const [condicion, setCondicion] = useState<Condicion | ''>(configuracion?.condicion ?? '')
  const [alicuota, setAlicuota] = useState(configuracion?.alicuotaPorDefecto ?? ALICUOTA_GENERAL)
  // Quien ya tiene guardada una configuración de responsable inscripto contestó
  // que sí: de otro modo no se habría guardado.
  const [facturaA, setFacturaA] = useState<'si' | 'no' | ''>(
    configuracion?.condicion === 'RESPONSABLE_INSCRIPTO' ? 'si' : '',
  )
  // CONTROLADOS, los dos: desde React 19 un <form action> resetea sus campos
  // no controlados después de cada envío, también cuando la action devuelve un
  // error. Con `defaultValue`, un CUIT con un dígito mal dejaba el mensaje
  // "Ese CUIT no es válido" arriba de un campo vacío —o, editando, arriba del
  // CUIT guardado, que es válido—. Misma lección que app/(app)/vender/caja.tsx.
  const [cuit, setCuit] = useState(configuracion ? mostrarCuit(configuracion.cuit) : '')
  const [puntoDeVenta, setPuntoDeVenta] = useState(
    configuracion ? String(configuracion.puntoDeVenta) : '',
  )
  const esRi = condicion === 'RESPONSABLE_INSCRIPTO'

  return (
    <Card titulo="Datos fiscales del local" accesorio={<ChipEstadoFiscal configuracion={configuracion} />}>
      <form action={accion} className="flex flex-col">
        <div className={CUERPO}>
          <fieldset disabled={soloLectura} className="contents">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cuit" className={ROTULO}>
                CUIT
              </Label>
              <Input
                id="cuit"
                name="cuit"
                inputMode="numeric"
                autoComplete="off"
                required
                placeholder="20-12345678-6"
                value={cuit}
                onChange={(e) => setCuit(e.target.value)}
                className="h-10 rounded-[9px]"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label className={ROTULO}>Condición fiscal, tal como figura en ARCA</Label>
              <input type="hidden" name="condicion" value={condicion} />
              <ToggleGroup
                type="single"
                value={condicion}
                onValueChange={(v) => {
                  // Radix manda '' al declickear el ítem ya elegido: se ignora, la
                  // condición no vuelve a "ninguna" por un segundo toque.
                  if (v !== '') setCondicion(v as Condicion)
                }}
                className={`${GRUPO} grid grid-cols-2 lg:flex`}
              >
                {CONDICIONES.map((c) => (
                  <ToggleGroupItem key={c.valor} value={c.valor} className={ITEM}>
                    {c.rotulo}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="puntoDeVenta" className={ROTULO}>
                Punto de venta
              </Label>
              <Input
                id="puntoDeVenta"
                name="puntoDeVenta"
                inputMode="numeric"
                autoComplete="off"
                required
                value={puntoDeVenta}
                onChange={(e) => setPuntoDeVenta(e.target.value)}
                className="h-10 rounded-[9px]"
              />
            </div>

            {esRi && (
              <>
                <div className="flex flex-col gap-1.5">
                  <Label className={ROTULO}>IVA por defecto de tus artículos</Label>
                  <input type="hidden" name="alicuotaPorDefecto" value={alicuota} />
                  <ToggleGroup
                    type="single"
                    value={alicuota}
                    onValueChange={(v) => {
                      if (v !== '') setAlicuota(v)
                    }}
                    className={GRUPO}
                  >
                    {ALICUOTAS.map((a) => (
                      <ToggleGroupItem key={a} value={a} className={ITEM}>
                        {a.replace('.', ',')} %
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label className={ROTULO}>¿Emitís Factura A común?</Label>
                  <input type="hidden" name="facturaA" value={facturaA} />
                  <ToggleGroup
                    type="single"
                    value={facturaA}
                    onValueChange={(v) => {
                      if (v === 'si' || v === 'no') setFacturaA(v)
                    }}
                    className={GRUPO}
                  >
                    <ToggleGroupItem value="si" className={ITEM}>
                      Sí
                    </ToggleGroupItem>
                    <ToggleGroupItem value="no" className={ITEM}>
                      No, emito Factura M o A con leyenda
                    </ToggleGroupItem>
                  </ToggleGroup>
                  {facturaA === 'no' && (
                    <p className="text-xs text-foreground-soft">
                      Todavía no soportamos Factura M ni A con leyenda.
                    </p>
                  )}
                </div>
              </>
            )}

          </fieldset>

          <Resultado estado={estado} />
        </div>

        {!soloLectura && (
          <div className={PIE}>
            <Button
              type="submit"
              disabled={pendiente || !puedeGuardar(condicion, facturaA)}
              className="h-12 rounded-[11px] lg:h-[38px] lg:rounded-[9px]"
            >
              {pendiente ? 'Guardando…' : 'Guardar'}
            </Button>
          </div>
        )}
      </form>
    </Card>
  )
}

/**
 * Con `soloLectura` (ARCA fuera del plan) no hay "Ya delegué" ni "Verificar":
 * los dos inician o cambian la delegación, que es justo lo que el plan no
 * permite. Las actions rechazan igual; esto es para no ofrecer botones que se
 * sabe que van a rebotar.
 */
function Delegacion({
  configuracion,
  cuitDeArandano,
  enHomologacion,
  soloLectura,
}: {
  configuracion: ConfiguracionFiscalDelLocal
  cuitDeArandano: string
  enHomologacion: boolean
  soloLectura: boolean
}) {
  const [aviso, avisar, avisando] = useActionState(yaDelegue, INICIAL)
  const [resultado, verificarAhora, verificando] = useActionState(verificar, INICIAL)
  const verificada = configuracion.estado === 'VERIFICADA'
  // El resultado de la última action manda sobre el error guardado: si acaba de
  // verificar bien, el error viejo ya no dice nada.
  const mostrarErrorGuardado = !verificada && !resultado.error && !resultado.aviso && configuracion.ultimoError

  return (
    <Card titulo={verificada ? 'Delegación en ARCA' : 'Delegá la facturación en ARCA'}>
      <div className={CUERPO}>
        {verificada ? (
          <p className="text-sm text-foreground-soft">
            ARCA nos deja operar por tu CUIT. Si alguna vez revocás la delegación, acá vas a verlo
            al verificar.
          </p>
        ) : soloLectura ? (
          // Sin ARCA en el plan: en qué quedó, sin los pasos para seguir —
          // serían instrucciones para algo que el plan no deja hacer.
          <p className="text-sm text-foreground-soft">
            Avisaste que delegaste la facturación en ARCA. La delegación todavía no está verificada.
          </p>
        ) : (
          <>
            <p className="text-sm text-foreground-soft">
              {esProxima('arca') ? 'Arándano va a facturar' : 'Arándano factura'} a nombre de tu negocio. Para eso tenés que autorizarnos una sola vez
              en ARCA, con tu clave fiscal:
            </p>
            {/* Los pasos con su número en un cuadro de acento (Juice,
                2026-12-14): se leen como un trámite y no como un párrafo
                cortado. Sigue siendo un <ol>; el número dibujado es
                decorativo, la lista ya los numera. */}
            <ol className="flex flex-col gap-2.5 text-sm text-foreground lg:gap-3">
              {PASOS_DE_DELEGACION.map((paso, i) => (
                <li key={paso} className="flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className={`${estilos.numeroDePaso} flex size-6 shrink-0 items-center justify-center rounded-md bg-accent text-primary`}
                  >
                    {i + 1}
                  </span>
                  <span className="pt-0.5">{paso}</span>
                </li>
              ))}
            </ol>
            <div className="flex flex-col gap-0.5 rounded-[10px] bg-muted px-3 py-2.5 lg:px-4 lg:py-3.5">
              <span className={ROTULO}>CUIT de Arándano</span>
              <span className={`${estilos.cuit} tabular-nums text-foreground select-all`}>
                {mostrarCuit(cuitDeArandano)}
              </span>
            </div>
            {/* La aclaración del punto de venta, como banda tenue con su ícono
                (Juice, 2026-12-14): es una condición, no una nota al pie. */}
            <div className="flex items-start gap-2 rounded-[10px] bg-muted/60 px-3 py-2.5 text-xs leading-[1.5] text-foreground-soft">
              <Info aria-hidden="true" className="mt-px size-[14px] shrink-0 text-muted-foreground" />
              <p>
                El punto de venta tiene que estar dado de alta en ARCA como Web Services (“Factura
                Electrónica – Monotributo – Web Services” o “RECE para aplicativo y Web Services”).
                Uno de “Comprobantes en línea” no sirve.
              </p>
            </div>
            {enHomologacion && (
              <p className="text-xs text-foreground-soft">
                En homologación no se delega: la autorización se crea en WSASS con este CUIT como
                representado.
              </p>
            )}
          </>
        )}

        {mostrarErrorGuardado && (
          <Alert variant="destructive">
            <AlertDescription>{configuracion.ultimoError}</AlertDescription>
          </Alert>
        )}
        <Resultado estado={aviso} />
        <Resultado estado={resultado} />
      </div>

      {!soloLectura && (
        <div className={PIE}>
          {!verificada && (
            <form action={avisar} className="contents">
              <Button
                type="submit"
                variant="outline"
                disabled={avisando}
                className="h-12 rounded-[11px] lg:h-[38px] lg:rounded-[9px]"
              >
                {avisando ? 'Avisando…' : 'Ya delegué'}
              </Button>
            </form>
          )}
          <form action={verificarAhora} className="contents">
            <Button
              type="submit"
              variant={verificada ? 'outline' : 'default'}
              disabled={verificando}
              className="h-12 rounded-[11px] lg:h-[38px] lg:rounded-[9px]"
            >
              {verificando ? 'Preguntándole a ARCA…' : 'Verificar'}
            </Button>
          </form>
        </div>
      )}
    </Card>
  )
}

/**
 * Todo lo que dibuja /facturacion, en un componente que se puede renderizar
 * suelto: la página (page.tsx) sólo abre sesión, lee y le pasa los datos.
 *
 * Con la facturación apagada no se dibuja NADA más que el aviso: ni el
 * formulario ni los pasos. Es el estado normal de producción hasta que Arándano
 * tenga su certificado de producción, y un formulario que no puede guardar es
 * peor que no mostrar ninguno.
 *
 * Con ARCA fuera del plan del local (funciones por plan, Task 5; spec
 * 2026-12-03, decisión 11) la configuración se ve pero no se inicia ni se
 * cambia: el bloqueo arriba, los datos ya guardados en sólo lectura, y sin
 * configuración no hay nada que ver, así que queda sólo el bloqueo. El entorno
 * va primero: con la facturación apagada en Arándano ningún plan la prende, y
 * prometer "disponible en <plan>" sería mentir.
 */
export function CuerpoFacturacion({
  disponible,
  configuracion,
  cuitDeArandano,
  enHomologacion,
  arcaEnElPlan,
  planConArca,
}: {
  disponible: boolean
  configuracion: ConfiguracionFiscalDelLocal | null
  /** `null` sólo cuando `disponible` es `false`. */
  cuitDeArandano: string | null
  enHomologacion: boolean
  /** `funcionesDelRequest(...).tiene('arca')`. Obligatorio y sin default: un
   *  default `true` sería fallar abierto si alguien se olvida de pasarlo. */
  arcaEnElPlan: boolean
  /** El plan activo más barato que incluye ARCA, para el bloqueo. */
  planConArca: string | null
}) {
  if (!disponible || !cuitDeArandano) {
    return (
      <div className="p-[14px] lg:p-6">
        <Alert>
          <AlertDescription>
            La facturación electrónica todavía no está disponible en Arándano.
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  const soloLectura = !arcaEnElPlan

  return (
    <div className="flex max-w-[640px] flex-col gap-3 p-[14px] lg:gap-4 lg:p-6">
      {/* `esDuenio` fijo: la página exige dueño antes de dibujar nada. */}
      {soloLectura && <BloqueoDePlan funcion="arca" plan={planConArca} que="Facturar con ARCA" esDuenio />}
      {/* Con el bloqueo no hace falta: ya dice que es próximamente. */}
      {!soloLectura && esProxima('arca') && (
        <Alert>
          <AlertDescription>
            Emitir comprobantes: {PROXIMAMENTE.toLowerCase()}. Mientras tanto podés dejar listos tus
            datos fiscales y la delegación en ARCA.
          </AlertDescription>
        </Alert>
      )}
      {(!soloLectura || configuracion) && (
        <DatosFiscales configuracion={configuracion} soloLectura={soloLectura} />
      )}
      {/* En sólo lectura, la delegación sólo si hay algo hecho que mostrar:
          verificada, o avisada y todavía sin verificar. Si nunca se avisó, la
          card sólo tendría los pasos para iniciarla, que el plan no deja. */}
      {configuracion &&
        (!soloLectura ||
          configuracion.estado === 'VERIFICADA' ||
          configuracion.delegacionAvisadaEn !== null) && (
        <Delegacion
          configuracion={configuracion}
          cuitDeArandano={cuitDeArandano}
          enHomologacion={enHomologacion}
          soloLectura={soloLectura}
        />
      )}
    </div>
  )
}
