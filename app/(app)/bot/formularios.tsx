'use client'

import { useEffect, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Bot, Link2, MessageCircle, Plus, Smartphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Textarea } from '@/components/ui/textarea'
import { CLASES_RANURA_MOVIL } from '@/components/shell/encabezado'
import { BloqueoDePlan } from '@/components/bloqueo-de-plan'
import { cn } from '@/lib/utils'
import {
  MODOS,
  MS_CONFIRMACION_TODOS,
  esModo,
  leyendaDelModo,
  tocarModo,
  type Modo,
} from '@/lib/bot/modo'
import { TOPE_NUMEROS_DE_PRUEBA, mostrarNumeroDePrueba } from '@/lib/bot/numeros-de-prueba'
import estilos from './tipografia.module.css'
import {
  agregarNumeroDePruebaDelLocal,
  cambiarModoDelBot,
  confirmarNumeroDelLocal,
  desconectarNumero,
  generarEnlaceDeConexion,
  guardarInformacionDelLocal,
  quitarNumeroDePruebaDelLocal,
  type EstadoBot,
} from './acciones'

/**
 * `INICIAL` vive acá y no en `acciones.ts`: un archivo `'use server'` sólo
 * puede exportar funciones async, y un `export const` ahí tira abajo la
 * pantalla en runtime con el build en verde. Lo fija `test/use-server.test.ts`.
 */
export const INICIAL: EstadoBot = { error: null, aviso: null, enlace: null }

/** El tope de la información del local. Igual que `TOPE_INSTRUCCIONES` de
 *  `lib/bot/prompt.ts`, repetido acá porque ese módulo llega a Prisma y un
 *  import de valor desde un archivo `'use client'` arrastraría `pg` al bundle
 *  — el bug que `test/limite-cliente-servidor.test.ts` existe para atrapar. */
const TOPE = 2000

/** Igual que `TOPE_A_QUE_SE_DEDICA` de `lib/bot/prompt.ts`, repetido acá por el
 *  mismo motivo que el de arriba. */
const TOPE_DEDICACION = 200

export type NumeroOfrecido = { phoneNumberId: string; numeroVisible: string | null }

export type VistaDelBot = {
  conectado: boolean
  numeroVisible: string | null
  conectadoEn: string | null
  modo: Modo
  /** La lista de prueba, con la fecha del último mensaje ya formateada en el
   *  servidor (huso de Buenos Aires). */
  numerosDePrueba: { id: string; digitos: string; ultimoMensajeEn: string | null }[]
  aQueSeDedica: string
  instrucciones: string
  respuestasDelMes: number
  /** Entrantes con MODO_PRUEBA este mes. Cero fuera de prueba. */
  sinRespuestaEnPrueba: number
  topeMensual: number
  esDuenio: boolean
  kapsoListo: boolean
  modeloListo: boolean
  /** Los que Kapso reporta y todavía no se confirmaron. */
  numeros: NumeroOfrecido[]
  /** Si el bot está en el plan del local (funciones por plan, Task 5). Sin él
   *  la pantalla se ve igual, con el bloqueo arriba y los controles que
   *  cambian al bot apagados. */
  enElPlan: boolean
  /** El plan activo más barato que incluye el bot, para el bloqueo. */
  planConBot: string | null
}

/**
 * Lanza el toast con el resultado ya en la mano.
 *
 * Función normal en el mismo handler que ejecuta la acción, NUNCA un
 * `useEffect` sobre `useActionState`: un efecto está atado al ciclo de vida del
 * componente, y con cada `revalidatePath` el componente se desmonta y se lleva
 * el aviso puesto. Los errores no se auto-descartan porque dicen qué corregir;
 * los éxitos sí. La clave es estable por acción, o sonner apila una copia por
 * cada vez que se toca el mismo control.
 */
function avisar(resultado: EstadoBot, clave: string): EstadoBot {
  if (resultado.error) toast.error(resultado.error, { id: clave, duration: Infinity })
  else if (resultado.aviso) toast.success(resultado.aviso, { id: clave })
  return resultado
}

const TITULO = cn(estilos.tituloDeCard, 'text-foreground')
const AYUDA = 'text-xs leading-relaxed text-foreground-soft'

/** El paño tenue de las notas que acompañan a un control (Juice, 2026-12-14,
 *  `gen_eIknMN8K6FuRcpQClnkN84WI`): la aclaración de "El número" y la leyenda
 *  del modo se leen como un aparte, no como un párrafo más. */
const PANO = 'lg:rounded-lg lg:bg-muted lg:px-[13px] lg:py-[11px]'

/**
 * Una card de la pantalla. En escritorio, con más aire entre el título y lo de
 * adentro (Juice). `icono` es para la invitación a conectar: el ícono en un
 * cuadro de acento arriba del título, como los vacíos de /clientes y /caja.
 */
function Seccion({
  titulo,
  icono: Icono,
  children,
}: {
  titulo: string
  icono?: React.ComponentType<{ className?: string }>
  children: React.ReactNode
}) {
  return (
    <Card className="gap-0 p-[14px] lg:p-[18px]">
      {Icono && (
        <div aria-hidden="true" className="mb-3 flex size-11 items-center justify-center rounded-lg bg-accent text-primary">
          <Icono className="size-[22px]" />
        </div>
      )}
      <h2 className={TITULO}>{titulo}</h2>
      <div className="mt-3 flex flex-col gap-3 lg:mt-4 lg:gap-4">{children}</div>
    </Card>
  )
}

/**
 * El disparador de conexión del Topbar, en sus dos copias.
 *
 * Las dos las gobierna el MISMO `esDuenio`. Un botón duplicado con una guarda
 * en una sola copia es el defecto que el merge del ciclo del teléfono dejó
 * documentado, y por eso `test/permisos-en-las-dos-copias.test.ts` cuenta las
 * apariciones en las dos direcciones.
 */
export function BotonDeConexion({
  esDuenio,
  kapsoListo,
  movil,
}: {
  esDuenio: boolean
  kapsoListo: boolean
  movil?: boolean
}) {
  const [enCurso, empezar] = useTransition()
  const [enlace, setEnlace] = useState<string | null>(null)

  if (!esDuenio || !kapsoListo) return null

  const pedir = () =>
    empezar(async () => {
      const r = avisar(await generarEnlaceDeConexion(), 'bot-enlace')
      if (r.enlace) setEnlace(r.enlace)
    })

  // `Button asChild` y no un `<a>` con clases de color propias: los tokens del
  // botón de acción sólo se nombran dentro de components/ui/, y
  // test/sistema-de-diseno.test.ts lo verifica —sobre el texto del archivo, así
  // que ni siquiera se pueden nombrar en un comentario como éste. Escribir el
  // par a mano acá es exactamente el bug que ese caso existe para atrapar.
  if (enlace) {
    return (
      <Button asChild size={movil ? 'icon' : 'sm'} className={movil ? CLASES_RANURA_MOVIL : undefined}>
        <a href={enlace} target="_blank" rel="noreferrer" aria-label="Abrir el enlace de conexión">
          <Link2 className="size-4" />
          {movil ? null : 'Abrir el enlace'}
        </a>
      </Button>
    )
  }

  return (
    <Button
      type="button"
      size={movil ? 'icon' : 'sm'}
      className={movil ? CLASES_RANURA_MOVIL : undefined}
      disabled={enCurso}
      onClick={pedir}
      aria-label="Conectar mi WhatsApp"
    >
      <Smartphone className="size-4" />
      {movil ? null : 'Conectar mi WhatsApp'}
    </Button>
  )
}

function Conexion({ vista }: { vista: VistaDelBot }) {
  const [enCurso, empezar] = useTransition()

  if (!vista.kapsoListo) {
    return (
      <Seccion titulo="Conectá el WhatsApp del local" icono={Smartphone}>
        <p className={AYUDA}>
          La integración con WhatsApp todavía no está configurada en este servidor. Cuando lo esté,
          vas a poder conectar el número del local desde acá.
        </p>
      </Seccion>
    )
  }

  if (vista.conectado) {
    return (
      <Seccion titulo="El número">
        {/* En escritorio, el número y "Desconectar" en la misma línea, y la
            aclaración abajo en su paño (Juice): primero qué número es, después
            qué se puede hacer con él. En el teléfono, el orden de siempre
            —número, fecha, aclaración, botón—: los dos envoltorios son
            `contents` y el botón va al final con `order-last`. */}
        <div className="contents lg:flex lg:items-start lg:justify-between lg:gap-4">
          <div className="contents lg:flex lg:flex-col lg:gap-1">
            <p className="text-base font-semibold text-foreground">{vista.numeroVisible ?? '—'}</p>
            {vista.conectadoEn && <p className={AYUDA}>Conectado el {vista.conectadoEn}.</p>}
          </div>
          {vista.esDuenio && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="order-last self-start lg:order-none lg:shrink-0"
              disabled={enCurso}
              onClick={() =>
                empezar(async () => {
                  avisar(await desconectarNumero(), 'bot-desconectar')
                })
              }
            >
              Desconectar
            </Button>
          )}
        </div>
        <p className={cn(AYUDA, PANO)}>
          Seguís usando WhatsApp desde tu celular como siempre: el bot contesta sobre el mismo
          número, sin sacarte la aplicación.
        </p>
      </Seccion>
    )
  }

  // Sin el bot en el plan no se conecta un número nuevo (las acciones lo
  // rechazan igual): ni confirmar el que Kapso reporta ni la invitación a
  // generar el enlace. El bloqueo de arriba ya dice por qué. Lo de arriba
  // —el número conectado y Desconectar— sí sigue: sacar algo nunca se bloquea.
  if (!vista.enElPlan) return null

  if (vista.numeros.length > 0) {
    return (
      <Seccion titulo="Encontramos tu número">
        <p className={AYUDA}>
          Kapso ya tiene conectado {vista.numeros.length === 1 ? 'este número' : 'estos números'}.
          Confirmá cuál usa el local y el bot queda listo para prender.
        </p>
        {vista.numeros.map((n) => (
          <div
            key={n.phoneNumberId}
            className="flex flex-col gap-2 rounded-md border border-border p-3 lg:flex-row lg:items-center lg:justify-between"
          >
            <span className="text-sm font-semibold text-foreground">
              {n.numeroVisible ?? n.phoneNumberId}
            </span>
            {vista.esDuenio && (
              <Button
                type="button"
                size="sm"
                disabled={enCurso}
                onClick={() =>
                  empezar(async () => {
                    avisar(await confirmarNumeroDelLocal(n.phoneNumberId), 'bot-confirmar')
                  })
                }
              >
                Es este, conectalo
              </Button>
            )}
          </div>
        ))}
      </Seccion>
    )
  }

  return (
    <Seccion titulo="Conectá el WhatsApp del local" icono={Smartphone}>
      <p className={AYUDA}>
        El bot contesta sobre el número que ya usás. Seguís atendiendo desde la aplicación de
        WhatsApp Business en tu celular; el bot responde en paralelo cuando vos no estás.
      </p>
      <p className={AYUDA}>
        Para conectarlo hace falta la cuenta de Facebook del negocio. Generá el enlace desde el
        botón de arriba y abrilo —si la cuenta la tenés en el celular, abrilo ahí.
      </p>
      {!vista.esDuenio && (
        <p className={AYUDA}>El número lo conecta el dueño del local.</p>
      )}
    </Seccion>
  )
}

const ETIQUETA_DEL_MODO: Record<Modo, string> = {
  APAGADO: 'Apagado',
  PRUEBA: 'Sólo prueba',
  TODOS: 'Todos',
}

const PASTILLA = 'flex-1 rounded-lg text-xs font-medium text-muted-foreground data-[state=on]:bg-card'

/**
 * Las clases de cada pastilla del segmentado.
 *
 * En reposo (`OiQLY`, nodo `DE1zR`) la elegida va en card y en semibold. Con la
 * confirmación de «Todos» armada (variante `Gmg0q`), «Todos» se pinta con el
 * par `--warn`/`--warn-soft` y la del modo actual conserva el fondo pero apaga
 * el texto: la atención va a la pastilla que pide el segundo toque, que es la
 * que manda el bot a clientes reales. La leyenda de abajo ya cambiaba; el color
 * es lo que la maqueta le suma.
 *
 * El `hover:` del ámbar repite el fondo a propósito: el `Toggle` trae
 * `hover:bg-muted hover:text-foreground`, que le sacaría el color justo
 * mientras el puntero está encima.
 */
export function clasesDePastilla(pastilla: Modo, armadoTodos: boolean): string {
  if (!armadoTodos) return cn(PASTILLA, 'data-[state=on]:font-semibold data-[state=on]:text-foreground')
  if (pastilla === 'TODOS') {
    return cn(PASTILLA, 'bg-warn-soft font-semibold text-warn hover:bg-warn-soft hover:text-warn')
  }
  return PASTILLA
}

/**
 * A quién le contesta el bot: nadie, sólo los números de prueba, o todos.
 *
 * Un segmentado y no un switch más un toggle de prueba: tres estados reales, y
 * ninguna combinación de dos controles que haya que leer junta para saber qué
 * pasa con el próximo mensaje.
 *
 * **Pasar a Todos pide dos toques** (`tocarModo`, lib/bot/modo.ts). Es la única
 * transición que manda el bot a clientes reales, y con tres pastillas juntas un
 * toque de más sobre la vecina alcanza para hacerlo sin querer. La confirmación
 * vive en la leyenda de abajo y se desarma sola: mismo mecanismo que
 * `AnularVenta`, sin diálogo.
 */
function ModoDelBot({ vista }: { vista: VistaDelBot }) {
  const [enCurso, empezar] = useTransition()
  const [modo, setModo] = useState<Modo>(vista.modo)
  const [armadoTodos, setArmadoTodos] = useState(false)

  useEffect(() => {
    if (!armadoTodos) return
    const t = setTimeout(() => setArmadoTodos(false), MS_CONFIRMACION_TODOS)
    return () => clearTimeout(t)
  }, [armadoTodos])

  if (!vista.conectado) return null

  const tocar = (valor: string) => {
    // Radix manda '' al tocar el ítem ya elegido: un modo nunca queda vacío.
    if (!esModo(valor)) return
    const r = tocarModo({ modo, armadoTodos }, valor)
    setArmadoTodos(r.armadoTodos)
    const nuevo = r.cambiarA
    if (!nuevo) return

    const antes = modo
    setModo(nuevo)
    empezar(async () => {
      const resultado = avisar(await cambiarModoDelBot(nuevo), 'bot-modo')
      // Rollback si el servidor lo rechazó: el control no puede quedar diciendo
      // algo distinto de lo que la base guardó.
      if (resultado.error) {
        setModo(antes)
        return
      }
      // Al empezar a probar también: es justo cuando conviene enterarse.
      if (nuevo === 'APAGADO') return
      if (!vista.aQueSeDedica.trim()) {
        // Primero éste: sin saber a qué se dedica el local, el bot contesta
        // como "un comercio" cualquiera, que es peor que no saber los horarios.
        toast('El bot todavía no sabe a qué se dedica tu local: va a hablar en genérico hasta que se lo cargues.', {
          id: 'bot-sin-dedicacion',
        })
      } else if (!vista.instrucciones.trim()) {
        toast('El bot va a contestar sólo precios y disponibilidad hasta que cargues la información del local.', {
          id: 'bot-sin-info',
        })
      }
    })
  }

  return (
    <Seccion titulo="El bot">
      <ToggleGroup
        type="single"
        value={modo}
        onValueChange={tocar}
        disabled={enCurso}
        aria-label="A quién le contesta el bot"
        className="w-full gap-0.5 rounded-[10px] bg-muted p-[3px]"
      >
        {MODOS.map((m) => (
          <ToggleGroupItem key={m} value={m} className={clasesDePastilla(m, armadoTodos)}>
            {ETIQUETA_DEL_MODO[m]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <p className={cn(AYUDA, PANO, armadoTodos && 'font-semibold text-foreground')} aria-live="polite">
        {leyendaDelModo({ modo, cantidadNumeros: vista.numerosDePrueba.length, armadoTodos })}
      </p>
      {!vista.modeloListo && (
        <p className="rounded-md bg-muted p-3 text-xs leading-relaxed text-foreground">
          Falta configurar el modelo en este servidor, así que el bot no puede responder todavía.
          Los mensajes que lleguen quedan guardados.
        </p>
      )}
    </Seccion>
  )
}

/**
 * La lista de números a los que el bot les contesta en «Sólo prueba».
 *
 * Se ve en cualquier modo con número conectado, para poder armarla antes de
 * pasar a prueba. Cada número muestra si ya escribió alguien que coincida con
 * él, y ésa es la verificación del número: la comparación es por los últimos
 * 10 dígitos, así que uno tipeado con 0 y 15 no coincide con nadie y se queda
 * en "Todavía no escribió" aunque el dueño se escriba desde ese celular.
 *
 * Los errores van por toast y no inline, con el mismo `avisar` que el resto de
 * la pantalla: el campo es uno solo y el mensaje dice qué corregir.
 */
function NumerosDePrueba({ vista }: { vista: VistaDelBot }) {
  const [enCurso, empezar] = useTransition()
  const [texto, setTexto] = useState('')

  if (!vista.conectado) return null

  const lleno = vista.numerosDePrueba.length >= TOPE_NUMEROS_DE_PRUEBA

  const agregar = () =>
    empezar(async () => {
      const r = avisar(await agregarNumeroDePruebaDelLocal(texto), 'bot-numero-agregar')
      if (!r.error) setTexto('')
    })

  const quitar = (id: string) =>
    empezar(async () => {
      avisar(await quitarNumeroDePruebaDelLocal(id), `bot-numero-quitar-${id}`)
    })

  return (
    <Seccion titulo="Números de prueba">
      <p className={AYUDA}>Con el bot en «Sólo prueba», contesta únicamente a estos números.</p>
      <form
        className="flex flex-col gap-2 lg:flex-row"
        onSubmit={(e) => {
          e.preventDefault()
          agregar()
        }}
      >
        {/* Sin el bot en el plan, agregar se apaga y quitar no: sacar algo
            nunca se bloquea (Ruling 10). Por eso el fieldset envuelve sólo
            el alta y no la sección entera. */}
        <fieldset disabled={!vista.enElPlan} className="contents">
          <Label htmlFor="bot-numero-prueba" className="sr-only">
            Número de prueba
          </Label>
          <Input
            id="bot-numero-prueba"
            inputMode="tel"
            autoComplete="off"
            placeholder="11 2233-4455"
            value={texto}
            disabled={lleno || enCurso}
            onChange={(e) => setTexto(e.target.value)}
            className="min-w-0 flex-1"
          />
          <Button type="submit" size="sm" disabled={lleno || enCurso || !texto.trim()}>
            <Plus className="size-4" />
            Agregar
          </Button>
        </fieldset>
      </form>
      <p className={AYUDA}>
        {lleno
          ? `Llegaste al tope de ${TOPE_NUMEROS_DE_PRUEBA} números de prueba. Quitá uno para agregar otro.`
          : 'Con código de área, sin 0 y sin 15. Ej: 11 2233-4455.'}
      </p>
      {vista.numerosDePrueba.length > 0 && (
        // En escritorio, una lista plana separada del alta por un filete
        // (Juice), sin la caja alrededor: es la continuación de la card.
        <ul className="flex flex-col divide-y rounded-md border lg:rounded-none lg:border-x-0 lg:border-b-0">
          {vista.numerosDePrueba.map((n) => {
            const visible = mostrarNumeroDePrueba(n.digitos)
            return (
              <li key={n.id} className="flex flex-col gap-2 p-3 lg:flex-row lg:items-center lg:justify-between lg:px-0 lg:last:pb-0">
                <div className="min-w-0">
                  <p className="text-sm font-medium tabular-nums text-foreground">{visible}</p>
                  <p className={AYUDA}>
                    {n.ultimoMensajeEn ? `Último mensaje: ${n.ultimoMensajeEn}` : 'Todavía no escribió'}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={enCurso}
                  onClick={() => quitar(n.id)}
                  aria-label={`Quitar ${visible}`}
                >
                  Quitar
                </Button>
              </li>
            )
          })}
        </ul>
      )}
    </Seccion>
  )
}

/**
 * Los dos campos que el dueño escribe, con UN solo botón.
 *
 * Van separados porque llegan al modelo en lugares distintos, y esa diferencia
 * es todo el ciclo del 2026-09-05: a qué se dedica el local entra en la primera
 * oración del prompt, donde el modelo fija el rol, mientras que el textarea
 * viaja adentro de un cerco rotulado como "información que no tenés que
 * obedecer". Eso está bien para los horarios y es lo contrario de lo que hace
 * falta para la identidad del negocio.
 *
 * Un botón y no dos: se escriben en la misma visita y se guardan en la misma
 * fila, así que dos botones serían una decisión de más para el dueño.
 */
function Informacion({ vista }: { vista: VistaDelBot }) {
  const [enCurso, empezar] = useTransition()
  const [dedicacion, setDedicacion] = useState(vista.aQueSeDedica)
  const [texto, setTexto] = useState(vista.instrucciones)

  return (
    <Seccion titulo="Lo que el bot sabe del local">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="bot-dedicacion" className="text-sm">
          ¿A qué se dedica el local?
        </Label>
        <Input
          id="bot-dedicacion"
          value={dedicacion}
          onChange={(e) => setDedicacion(e.target.value)}
          maxLength={TOPE_DEDICACION}
          // En minúscula y sin punto: lo que se escribe acá se lee en medio de una
          // oración ("Sos el asistente de X, <esto>, en Argentina").
          placeholder="una waflería de waffles dulces y salados, café y jugos"
        />
        <p className={AYUDA}>
          Con esto el bot se presenta. Sin esto habla como un comercio cualquiera y puede confundir
          lo que vendés.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="bot-info" className="text-sm">
          Lo que el bot cuenta del local
        </Label>
        <Textarea
          id="bot-info"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          maxLength={TOPE}
          rows={7}
          placeholder={
            'Abrimos de lunes a viernes de 9 a 18 y sábados de 9 a 13.\n' +
            'Estamos en Av. Siempreviva 742.\n' +
            'Hacemos envíos a todo el país.\n' +
            'Se puede pagar en efectivo, con transferencia o con tarjeta.'
          }
        />
        <p className={AYUDA}>
          Horarios, dirección, si hacés envíos, cómo se paga. El bot usa esto para responder; lo que
          no esté escrito acá, no lo sabe y no lo inventa.
        </p>
      </div>

      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] text-foreground-soft">
          {texto.length} de {TOPE}
        </span>
        <Button
          type="button"
          size="sm"
          disabled={enCurso}
          onClick={() =>
            empezar(async () => {
              avisar(
                await guardarInformacionDelLocal({
                  aQueSeDedica: dedicacion,
                  instrucciones: texto,
                }),
                'bot-info',
              )
            })
          }
        >
          Guardar
        </Button>
      </div>
    </Seccion>
  )
}

function Consumo({ vista }: { vista: VistaDelBot }) {
  if (!vista.conectado) return null
  const usado = vista.respuestasDelMes
  const tope = vista.topeMensual
  const porcentaje = tope > 0 ? Math.min(100, Math.round((usado / tope) * 100)) : 0
  const lleno = usado >= tope

  // Un solo template string y no fragmentos JSX: renderToStaticMarkup separa
  // los fragmentos con `<!-- -->`, y la oración dejaría de poder buscarse
  // entera en el test.
  const sinRespuesta = vista.sinRespuestaEnPrueba
  const enPrueba =
    vista.modo === 'PRUEBA' && sinRespuesta > 0
      ? `Mientras estuvo en prueba te escribieron ${sinRespuesta} ${
          sinRespuesta === 1 ? 'cliente que no recibió' : 'clientes que no recibieron'
        } respuesta.`
      : null

  return (
    <Seccion titulo="Este mes">
      <p className="text-2xl font-semibold text-foreground">
        {usado}
        <span className="text-base font-normal text-foreground-soft"> de {tope}</span>
      </p>
      <Progress value={porcentaje} />
      <p className={AYUDA}>
        {lleno
          ? 'Llegaste al tope del mes: el bot dejó de contestar. Los mensajes que lleguen se siguen guardando.'
          : 'Respuestas que dio el bot este mes. El contador vuelve a cero el primero de cada mes.'}
      </p>
      {enPrueba && <p className={AYUDA}>{enPrueba}</p>}
    </Seccion>
  )
}

function QueContesta() {
  return (
    <Seccion titulo="Qué contesta">
      {/* Lo que sí hace, en el color del texto; lo que no, abajo y aparte, en
          el secundario (Juice): se lee primero qué contesta. */}
      <ul className={cn(AYUDA, 'flex flex-col gap-2 lg:gap-[11px] lg:text-foreground')}>
        <li className="flex gap-2">
          <MessageCircle className="mt-0.5 size-3.5 shrink-0" />
          Precios y disponibilidad de los artículos de tu catálogo.
        </li>
        <li className="flex gap-2">
          <Bot className="mt-0.5 size-3.5 shrink-0" />
          La información del local que cargues acá al lado.
        </li>
      </ul>
      <p className={cn(AYUDA, 'lg:border-t lg:pt-4')}>
        No toma pedidos, no reserva, no cobra y no ve tus ventas, tus clientes ni tus costos. Si no
        puede resolver algo, avisa que responde una persona del local.
      </p>
    </Seccion>
  )
}

export function CuerpoBot({ vista }: { vista: VistaDelBot }) {
  return (
    // Apilado en el teléfono y en fila recién en `lg:`, con el ancho fijo
    // TAMBIÉN prefijado: un `flex` sin prefijo con un hermano de ancho fijo
    // lleva la otra columna a cero abajo de ~424 px. Es el defecto que
    // /formas-de-pago tuvo y que `test/responsive.test.ts` no puede atrapar —
    // su umbral mira desbordes, y esto es un colapso.
    //
    // El bloqueo del plan va arriba, a todo el ancho, y por eso el envoltorio
    // de afuera es una columna: las dos columnas de siempre quedan adentro.
    <div className="flex flex-col gap-3 p-[14px] lg:gap-4 lg:p-6">
      {!vista.enElPlan && (
        <BloqueoDePlan funcion="bot" plan={vista.planConBot} que="El bot de WhatsApp" esDuenio={vista.esDuenio} />
      )}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-3 lg:gap-4">
          <Conexion vista={vista} />
          {/* Sin el bot en el plan, lo que cambia qué hace el bot se ve pero
              no se toca: un `<fieldset disabled>` apaga de una todos los
              controles de adentro —el segmentado, los campos, los botones—,
              sin depender de que cada uno se acuerde de su `disabled`. Con
              `contents` no dibuja nada. Conexion queda afuera a propósito:
              Desconectar sigue andando; y Números de prueba apaga sólo el
              alta, porque quitar tampoco se bloquea. */}
          <fieldset disabled={!vista.enElPlan} className="contents">
            <ModoDelBot vista={vista} />
          </fieldset>
          {/* Afuera del fieldset: apaga sólo el alta por su cuenta, porque
              quitar un número sigue andando sin el plan. */}
          <NumerosDePrueba vista={vista} />
          <fieldset disabled={!vista.enElPlan} className="contents">
            <Informacion vista={vista} />
          </fieldset>
        </div>
        <div className="flex w-full flex-col gap-3 lg:w-[360px] lg:gap-4">
          <Consumo vista={vista} />
          <QueContesta />
        </div>
      </div>
    </div>
  )
}
