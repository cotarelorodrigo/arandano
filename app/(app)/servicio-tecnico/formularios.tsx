'use client'

import type { ReactNode } from 'react'
import { useActionState, useId, useState } from 'react'
import Link from 'next/link'
import { Search, Check, Printer, EyeOff, Ban } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Encabezado } from '@/components/shell/encabezado'
import { cn } from '@/lib/utils'
// Dos módulos y no uno: `ClienteEncontrado` es un import de TIPO desde
// administrar.ts (no arrastra nada), pero `rotuloOrdenesPrevias` tiene que
// venir de rotulos.ts — ese archivo explica largo por qué, con el bug real
// que costó importar la función desde administrar.ts en un Client Component.
import type { ClienteEncontrado } from '@/lib/clientes/administrar'
import { rotuloOrdenesPrevias } from '@/lib/clientes/rotulos'
import { ESTADO_VISUAL } from '@/lib/ordenes-de-trabajo/estados'
import { montoSinSigno } from '@/lib/formato/mostrar'
import type { EstadoServicio } from './acciones'
// El tipo del enum, no `string`: así el compilador atrapa que la pantalla le
// pase un estado que no existe, en vez de que lo descubra el server action en
// runtime. Es un import de tipo, así que no arrastra nada al bundle del cliente.
import type { EstadoOrden } from '@/generated/prisma/client'
import estilos from './tipografia.module.css'

/**
 * El VALOR del bloque "HACE" del paño de estado (design/arandano.pen, nodo
 * `zxEY5`): "hoy" / "1 día" / "N días", SIN el prefijo "hace" — el rótulo de
 * arriba ("HACE", nodo `r5gSLT`) ya lo dice en su propia línea; repetirlo acá
 * daría "HACE / hace 6 días". Vive acá y no en `[id]/page.tsx` porque
 * `PanelEstado`, su único consumidor, es quien lo necesita — page.tsx sólo
 * calcula el NÚMERO de días (`diasEnElLocal`) y se lo pasa.
 */
export function textoDeAntiguedad(dias: number): string {
  if (dias === 0) return 'hoy'
  return dias === 1 ? '1 día' : `${dias} días`
}

// Vive acá y no en acciones.ts: ese archivo es 'use server' y no puede exportar
// constantes. Ver el comentario allá y test/use-server.test.ts.
export const INICIAL: EstadoServicio = { error: null, aviso: null }

export function Aviso({ estado }: { estado: EstadoServicio }) {
  if (!estado.error && !estado.aviso) return null
  return (
    <Alert variant={estado.error ? 'destructive' : 'default'} className="mt-4">
      <AlertDescription>{estado.error ?? estado.aviso}</AlertDescription>
    </Alert>
  )
}

/**
 * Una card con encabezado en Archivo + contenido (design/arandano.pen, frame
 * `lIt3K`: nodos `fosaH`/`nfs4t`/`u1pjn`/`H6LDCm`, cada uno con el mismo par
 * Encabezado/Contenido). Copiada y no importada desde
 * `app/(app)/inventario/formularios.tsx` (que tiene la misma
 * `CardDelFormulario`): cada pantalla arma la suya, mismo criterio que
 * `ventanaDePaginas` en `page.tsx` de este mismo módulo.
 */
function CardConEncabezado({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border bg-card">
      <div className="border-b px-[18px] py-[13px]">
        <h2 className={cn(estilos.tituloDeCard, 'text-foreground')}>{titulo}</h2>
      </div>
      <div className="flex flex-col gap-3 p-[18px]">{children}</div>
    </div>
  )
}

// El <form> real de la recepción es invisible y sólo carga la clave de
// idempotencia (mismo mecanismo que FORM_BAJA_ARTICULO en
// app/(app)/inventario/formularios.tsx). Hace falta: el buscador de cliente
// (design/arandano.pen, nodo `o7KdEy`) necesita SU PROPIO <form> de método
// GET, y un <form> no puede anidar otro — así que ningún campo real de esta
// pantalla puede vivir DENTRO del <form> que dispara `recibirEquipo`. Cada
// input de las cards de más abajo apunta acá con el atributo HTML
// `form={FORM_RECEPCION}`, sin importar dónde queden en el DOM.
const FORM_RECEPCION = 'form-recepcion'

// El pie del teléfono (design/arandano.pen, nodo "Pie" de `H1Wm6`): 50px de
// alto y radio 12 para los botones — Task 9 del ciclo móvil. Constante propia
// y no importada de app/(app)/inventario/formularios.tsx: cada pantalla arma
// la suya, mismo criterio que CardConEncabezado más arriba.
const CLASES_BOTON_PIE = 'h-[50px] rounded-[12px]'

/**
 * Un resultado del buscador de cliente (design/arandano.pen, nodos `w8JWU`
 * SELECCIONADO / `i8yfrS` no seleccionado, dentro de `x0iSE3` "Resultados"):
 * card clickeable con nombre, teléfono y "N órdenes previas" — no un
 * `<select>`. La selección es estado de React (`clienteId` en
 * `FormularioRecepcion`) y no un radio nativo: este componente YA es
 * 'use client' por `useActionState`, así que no hay pureza que preservar, y
 * el estado también es lo que permite deseleccionar al tipear en "Cliente
 * nuevo" (ver `onFocus` más abajo) — algo que un grupo de radios nativo no
 * ofrece sin JavaScript propio de todos modos.
 */
function ResultadoDeCliente({
  cliente,
  seleccionado,
  onSeleccionar,
}: {
  cliente: ClienteEncontrado
  seleccionado: boolean
  onSeleccionar: () => void
}) {
  return (
    <button
      type="button"
      onClick={onSeleccionar}
      aria-pressed={seleccionado}
      className={cn(
        'flex w-full items-center justify-between gap-3 border-b px-[14px] py-[11px] text-left last:border-b-0',
        seleccionado ? 'bg-accent' : 'bg-card hover:bg-muted',
      )}
    >
      <div className="flex flex-col gap-0.5">
        <span className={cn('text-sm font-semibold', seleccionado ? 'text-primary' : 'text-foreground')}>
          {cliente.nombre}
        </span>
        <span className={cn('text-[11px]', seleccionado ? 'text-primary' : 'text-muted-foreground')}>
          {cliente.telefono ? `${cliente.telefono} · ` : ''}
          {rotuloOrdenesPrevias(cliente.ordenesPrevias)}
        </span>
      </div>
      {/* La tilde SÓLO en el seleccionado (relevamiento, §9.4): el no
          seleccionado no lleva ningún ícono en su lugar. */}
      {seleccionado ? <Check aria-hidden="true" className="size-4 shrink-0 text-primary" /> : null}
    </button>
  )
}

/**
 * La recepción entera (design/arandano.pen, frame `lIt3K`): el `<Encabezado>`
 * con sus acciones, el `<form>` invisible que dispara `recibirEquipo`, y las
 * cuatro cards del cuerpo — mismo criterio de "un solo componente" que
 * `FichaDeArticulo` en `/inventario`: el botón "Guardar e imprimir ticket"
 * vive en el Topbar, lejos en el DOM de los campos que dispara, así que sólo
 * un componente que llame una vez a `useActionState` puede repartir
 * `pendiente` a los dos lugares sin que queden desincronizados.
 */
export function FormularioRecepcion({
  accion,
  clientes,
  busquedaCliente,
  claveIdempotencia,
}: {
  accion: (e: EstadoServicio, d: FormData) => Promise<EstadoServicio>
  // Lo que devolvió el buscador de la pantalla, no "los primeros 50": ver el
  // comentario de nuevo/page.tsx.
  clientes: ClienteEncontrado[]
  busquedaCliente: string
  claveIdempotencia: string
}) {
  const [estado, ejecutar, pendiente] = useActionState(accion, INICIAL)
  // '' = nadie elegido de la lista → se crea un cliente nuevo con lo tipeado
  // más abajo. Estado de React y no un radio nativo: ver el comentario de
  // ResultadoDeCliente.
  const [clienteId, setClienteId] = useState('')
  const id = useId()

  return (
    <>
      <Encabezado
        titulo="Recibir un equipo"
        subtitulo="Queda la orden abierta y sale el ticket con las dos copias"
        atras="/servicio-tecnico"
        acciones={
          <>
            <Button asChild variant="ghost">
              <Link href="/servicio-tecnico">Cancelar</Link>
            </Button>
            <Button type="submit" form={FORM_RECEPCION} disabled={pendiente}>
              <Printer aria-hidden="true" className="size-[15px]" />
              {pendiente ? 'Guardando…' : 'Guardar e imprimir ticket'}
            </Button>
          </>
        }
      />

      {/* Ver el comentario de FORM_RECEPCION más arriba: este <form> no tiene
          ningún campo visible propio, sólo la clave de idempotencia — la
          generó el servidor una vez por carga de la pantalla, y es lo que
          hace que el doble click no imprima dos tickets con números
          distintos para un solo equipo. */}
      <form id={FORM_RECEPCION} action={ejecutar} className="hidden" aria-hidden="true">
        <input type="hidden" name="claveIdempotencia" value={claveIdempotencia} />
      </form>

      <div className="flex flex-col gap-3 px-[14px] py-3 lg:gap-4 lg:p-6">
        <Aviso estado={estado} />

        {/* Mobile-first (Task 9 del ciclo móvil, frame `H1Wm6`): las cuatro
            cards se apilan en una sola columna en el teléfono —el orden del
            DOM ya coincide con el que dibuja la maqueta, Cliente/Equipo antes
            que Qué le pasa/Qué se imprime—, y quedan en las dos columnas de
            hoy en escritorio. */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:gap-4">
          <div className="flex flex-col gap-3 lg:flex-1 lg:gap-4">
            <CardConEncabezado titulo="1 · Cliente">
              {/* El buscador: <form> de método GET, PROPIO y no anidado en
                  FORM_RECEPCION (un <form> no puede anidar otro). Recarga la
                  pantalla con `?cliente=...`, como antes de este ciclo — el
                  precio es que lo que se haya tipeado del equipo se pierde,
                  y por eso este campo va primero en el cuerpo. */}
              <form action="/servicio-tecnico/nuevo">
                <div className="relative">
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-[13px] size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    name="cliente"
                    defaultValue={busquedaCliente}
                    aria-label="Buscar cliente por nombre o teléfono"
                    placeholder="Buscar por nombre o teléfono"
                    className="h-[42px] rounded-[9px] border-input bg-card pl-9 text-sm"
                  />
                </div>
              </form>

              {/* El aviso del precio de buscar (hallazgo I4 de la review
                  final): el comportamiento nunca cambió —este buscador sigue
                  siendo un <form> GET que recarga y descarta lo tipeado del
                  equipo—, pero el ciclo lo sacó de la pantalla y lo dejó sólo
                  en el comentario de arriba. Mismo tratamiento (11px,
                  --muted-foreground) que la ayuda permanente del buscador del
                  tablero (page.tsx, "Buscar alcanza también a las entregadas
                  y anuladas"). El `.pen` calla acá —no dibuja ninguna nota—,
                  pero su silencio no es instrucción de sacarla: es el mismo
                  criterio que ya aplicó bien este ciclo en el tablero. */}
              <p className="text-[11px] text-muted-foreground">
                Buscá primero: al buscar se recarga la pantalla y se pierde lo que hayas cargado del
                equipo.
              </p>

              {/* Un único hidden con el valor de la selección: reemplaza al
                  <select> de antes de este ciclo. */}
              <input type="hidden" name="clienteId" value={clienteId} form={FORM_RECEPCION} />

              {/* Sólo si el buscador de arriba trajo algo. Sin resultados no
                  hay lista que mostrar, y una lista vacía invita a elegir
                  mal. */}
              {clientes.length > 0 ? (
                <div className="flex flex-col overflow-hidden rounded-[10px] border">
                  {clientes.map((c) => (
                    <ResultadoDeCliente
                      key={c.id}
                      cliente={c}
                      seleccionado={clienteId === c.id}
                      onSeleccionar={() => setClienteId(c.id)}
                    />
                  ))}
                </div>
              ) : busquedaCliente ? (
                <p className="text-sm text-muted-foreground">
                  No apareció ningún cliente con «{busquedaCliente}». Cargalo acá abajo como nuevo.
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Buscalo arriba si ya vino alguna vez; si es la primera, cargalo acá abajo.
                </p>
              )}

              <div className="flex flex-col gap-[10px] rounded-[10px] bg-background p-[13px]">
                <p className="text-xs font-semibold text-foreground-soft">
                  ¿No aparece? Cargalo acá y se crea con la orden
                </p>
                <div className="flex gap-[10px]">
                  <div className="flex flex-1 flex-col gap-[5px]">
                    <Label htmlFor={`${id}-nombre`} className="text-[11px] font-semibold text-foreground-soft">
                      Nombre
                    </Label>
                    <Input
                      id={`${id}-nombre`}
                      name="clienteNombre"
                      form={FORM_RECEPCION}
                      placeholder="Nombre y apellido"
                      className="h-10 rounded-[9px]"
                      // Tipear acá significa "no, es otro cliente": si había
                      // uno elegido de la lista, se deselecciona solo. Sin
                      // esto, crearOrden ignoraría en silencio lo tipeado acá
                      // —"nunca los dos", ver acciones.ts— y la orden nacía a
                      // nombre de quien había quedado seleccionado antes.
                      onFocus={() => setClienteId('')}
                    />
                  </div>
                  <div className="flex w-[190px] flex-col gap-[5px]">
                    <Label htmlFor={`${id}-tel`} className="text-[11px] font-semibold text-foreground-soft">
                      Teléfono
                    </Label>
                    <Input
                      id={`${id}-tel`}
                      name="clienteTelefono"
                      form={FORM_RECEPCION}
                      inputMode="tel"
                      placeholder="11 0000-0000"
                      className="h-10 rounded-[9px]"
                      onFocus={() => setClienteId('')}
                    />
                  </div>
                </div>
              </div>
            </CardConEncabezado>

            <CardConEncabezado titulo="2 · Equipo">
              <div className="flex gap-[10px]">
                <div className="flex flex-1 flex-col gap-[5px]">
                  <Label htmlFor={`${id}-marca`} className="text-[11px] font-semibold text-foreground-soft">
                    Marca
                  </Label>
                  <Input id={`${id}-marca`} name="equipoMarca" form={FORM_RECEPCION} required className="h-10 rounded-[9px]" />
                </div>
                <div className="flex flex-1 flex-col gap-[5px]">
                  <Label htmlFor={`${id}-modelo`} className="text-[11px] font-semibold text-foreground-soft">
                    Modelo
                  </Label>
                  <Input id={`${id}-modelo`} name="equipoModelo" form={FORM_RECEPCION} required className="h-10 rounded-[9px]" />
                </div>
              </div>
              {/* Corrección del coordinador tras el reporte de la Task 9:
                  design/arandano.pen (frame H1Wm6) dibuja IMEI (`vFqyt`) y
                  Clave (`nXu5B`) como dos filas de ANCHO COMPLETO en el
                  teléfono, no la fila fija de dos campos que sigue trayendo
                  escritorio — a diferencia de "Marca"/"Modelo" (`w6yjn`), que
                  la maqueta sí dibuja en una sola fila. */}
              <div className="flex flex-col gap-3 lg:flex-row lg:gap-[10px]">
                <div className="flex flex-col gap-[5px] lg:flex-1">
                  <Label htmlFor={`${id}-serie`} className="text-[11px] font-semibold text-foreground-soft">
                    IMEI o número de serie
                  </Label>
                  <Input id={`${id}-serie`} name="equipoSerie" form={FORM_RECEPCION} className="h-10 rounded-[9px]" />
                </div>
                <div className="flex flex-col gap-[5px] lg:w-[190px]">
                  <Label htmlFor={`${id}-clave`} className="text-[11px] font-semibold text-foreground-soft">
                    Clave de desbloqueo
                  </Label>
                  <Input id={`${id}-clave`} name="claveDesbloqueo" form={FORM_RECEPCION} className="h-10 rounded-[9px]" />
                </div>
              </div>
              <div className="flex items-start gap-2 rounded-[9px] bg-warn-soft p-[11px]">
                <EyeOff aria-hidden="true" className="mt-0.5 size-[14px] shrink-0 text-warn" />
                {/* Se dice en la pantalla y no sólo en el spec: quien tipea
                    la clave tiene que saber que no va a salir en el papel. */}
                <p className="text-[11px] leading-[1.4] text-warn">
                  La clave queda guardada en la orden pero NO se imprime en el ticket.
                </p>
              </div>
            </CardConEncabezado>
          </div>

          <div className="flex flex-col gap-3 lg:w-[420px] lg:shrink-0 lg:gap-4">
            <CardConEncabezado titulo="3 · Qué le pasa">
              <div className="flex flex-col gap-[5px]">
                <Label htmlFor={`${id}-falla`} className="text-[11px] font-semibold text-foreground-soft">
                  Falla declarada por el cliente
                </Label>
                <Textarea
                  id={`${id}-falla`}
                  name="fallaDeclarada"
                  form={FORM_RECEPCION}
                  required
                  className="h-24"
                />
              </div>
              <div className="flex flex-col gap-[5px]">
                <Label htmlFor={`${id}-acc`} className="text-[11px] font-semibold text-foreground-soft">
                  Accesorios entregados
                </Label>
                <Input
                  id={`${id}-acc`}
                  name="accesorios"
                  form={FORM_RECEPCION}
                  placeholder="cargador, funda, chip"
                  className="h-10 rounded-[9px]"
                />
              </div>
              <div className="flex flex-col gap-[5px]">
                <Label htmlFor={`${id}-danos`} className="text-[11px] font-semibold text-foreground-soft">
                  Daños visibles
                </Label>
                <Input id={`${id}-danos`} name="danosVisibles" form={FORM_RECEPCION} className="h-10 rounded-[9px]" />
              </div>
            </CardConEncabezado>

            <CardConEncabezado titulo="Qué se imprime">
              <ul className="flex flex-col gap-[9px]">
                {[
                  'Dos copias en una sola impresión: la del cliente y la del local.',
                  'La línea de corte va una vez, entre las dos copias.',
                  'El número de orden va grande en las dos.',
                  'La clave de desbloqueo no se imprime.',
                ].map((texto) => (
                  <li key={texto} className="flex items-start gap-[9px]">
                    <Check aria-hidden="true" className="mt-0.5 size-[14px] shrink-0 text-ok" />
                    <span className="text-xs leading-[1.45] text-foreground-soft">{texto}</span>
                  </li>
                ))}
              </ul>
            </CardConEncabezado>
          </div>
        </div>
      </div>

      {/* El pie del teléfono (design/arandano.pen, nodo "Pie" de `H1Wm6`):
          los mismos "Cancelar"/"Guardar e imprimir ticket" del Topbar,
          repetidos — `lg:hidden`, atados al MISMO `<form id="form-recepcion">`
          por el atributo `form=` (nunca por `id=`) y al mismo `pendiente`.
          "Cancelar" cambia de variant acá — `outline`, con borde —, porque el
          `ghost` de escritorio no tiene fondo ni borde, y sin ninguno de los
          dos un botón "Cancelar" al pie de un teléfono es un área táctil
          invisible; mismo criterio que ya usó Task 7 en /inventario. El
          texto del botón primario es más corto acá que en el Topbar
          ("Guardar e imprimir", nodo `O0unea`, sin "ticket"): a 390px de
          ancho, junto a "Cancelar", "...ticket" no entra — la maqueta lo
          acorta y este componente sigue esa redacción. */}
      <div className="sticky bottom-0 z-10 flex items-center gap-[10px] border-t bg-card p-[14px] lg:hidden">
        <Button asChild variant="outline" className={`shrink-0 ${CLASES_BOTON_PIE}`}>
          <Link href="/servicio-tecnico">Cancelar</Link>
        </Button>
        <Button
          type="submit"
          form={FORM_RECEPCION}
          disabled={pendiente}
          className={`flex-1 ${CLASES_BOTON_PIE}`}
        >
          <Printer aria-hidden="true" className="size-[15px]" />
          {pendiente ? 'Guardando…' : 'Guardar e imprimir'}
        </Button>
      </div>
    </>
  )
}

/**
 * Un botón de transición dentro del paño (design/arandano.pen, nodos `qw3KT`
 * Listo / `J0QkFo` Sin reparación / `G13RSW` Rechazado, dentro de `H15q5`
 * "Transiciones"): el PRIMERO de `siguientes` es el camino principal —sólido,
 * blanco sobre el violeta del paño—, el resto es "fantasma" —10% de opacidad
 * blanca sobre el mismo violeta, con borde al 33%—. La regla "primero =
 * principal" sale del propio orden de `TRANSICIONES` (lib/ordenes-de-trabajo/
 * estados.ts): en cada fila, la primera transición ya es la que el spec del
 * módulo documenta como el camino que más se usa (p. ej. `EN_REPARACION`
 * empieza en `LISTO`, no en `SIN_REPARACION`).
 *
 * El ícono es el de `ESTADO_VISUAL[hasta]` — el mismo mapeo que ya pinta el
 * chip del tablero y la bitácora, no uno inventado para este botón.
 */
function BotonDeTransicion({
  hasta,
  nombre,
  principal,
  disabled,
  alAbrir,
}: {
  hasta: EstadoOrden
  nombre: string
  principal: boolean
  disabled: boolean
  /** Con esto el botón no transiciona: abre un paso previo (el de cobro). Es
   *  `type="button"` y sin `name`/`value`. Ojo que eso cambia qué hace Enter
   *  en la nota: ver el submit deshabilitado al principio del `<form>` de
   *  `PanelEstado`. */
  alAbrir?: () => void
}) {
  const { Icono } = ESTADO_VISUAL[hasta]
  return (
    <button
      {...(alAbrir
        ? { type: 'button' as const, onClick: alAbrir }
        : { type: 'submit' as const, name: 'hasta', value: hasta })}
      disabled={disabled}
      className={cn(
        // h-11 (44px) w-full en el teléfono (design/arandano.pen, frame
        // `B3noN`, nodo `W8tnTz`: los tres botones apilados a 44px de alto,
        // ancho completo) — lg: los vuelve a lo de hoy, 40px lado a lado.
        'flex h-11 w-full items-center justify-center gap-[7px] rounded-[9px] px-[14px] text-[13px] font-semibold whitespace-nowrap lg:h-10 lg:w-auto',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--marca-foreground)] disabled:pointer-events-none disabled:opacity-50',
        principal
          ? 'bg-[var(--marca-foreground)] text-[var(--marca)]'
          : 'bg-[color-mix(in_srgb,var(--marca-foreground)_10%,transparent)] text-[var(--marca-foreground)] border border-[color-mix(in_srgb,var(--marca-foreground)_33%,transparent)] hover:bg-[color-mix(in_srgb,var(--marca-foreground)_16%,transparent)]',
      )}
    >
      <Icono aria-hidden="true" className="size-[15px]" />
      {nombre}
    </button>
  )
}

// Los campos que se escriben sobre el violeta del paño de estado (la nota y
// el cobro): el mismo tinte translúcido de los botones fantasma.
const CAMPO_EN_EL_PANO =
  'border-[color-mix(in_srgb,var(--marca-foreground)_33%,transparent)] bg-[color-mix(in_srgb,var(--marca-foreground)_10%,transparent)] text-[var(--marca-foreground)] placeholder:text-[color-mix(in_srgb,var(--marca-foreground)_55%,transparent)]'

/**
 * El paño "ESTADO ACTUAL" (design/arandano.pen, nodo `Av47M`, 748×183, fill
 * `--marca`): rótulo + estado + tiempo transcurrido arriba, "MOVER A" y los
 * botones de transición abajo. Reemplaza al `<p>` de texto plano que un ciclo
 * anterior bajó al cuerpo esperando exactamente este paño (comentario que
 * vivía en `[id]/page.tsx`).
 *
 * `siguientes` son las que **`TRANSICIONES` devuelve de verdad**, no las que
 * dibuja la maqueta: para `EN_REPARACION` el `.pen` muestra Listo/Sin
 * reparación/Rechazado, y el grafo real de este módulo es Listo/Presupuestado/
 * Sin reparación —sin Rechazado—. Cambiar esos botones sería rediseñar el
 * flujo del negocio, no la pantalla; ver "Las dos decisiones, ya tomadas" del
 * plan de este ciclo.
 */
export function PanelEstado({
  accion,
  ordenId,
  estado,
  siguientes,
  nombres,
  diasEnEstado,
  cobro,
}: {
  accion: (e: EstadoServicio, d: FormData) => Promise<EstadoServicio>
  ordenId: string
  estado: EstadoOrden
  siguientes: readonly EstadoOrden[]
  nombres: Record<EstadoOrden, string>
  diasEnEstado: number
  /** `null` sin el permiso `COSTOS`: "Entregado" entrega directo, como antes
   *  de este ciclo, y lo cobrado queda para quien sí lo tenga (card "Plata"). */
  cobro: { precarga: string } | null
}) {
  const [estadoAccion, ejecutar, pendiente] = useActionState(accion, INICIAL)
  const id = useId()
  // El estado en el que se abrió el paso, no un booleano: cuando la entrega
  // sale bien la orden cambia de estado y el paso se cierra solo, sin efecto
  // que lo resetee. Si la entrega falla, el estado no cambia y el paso queda
  // abierto con el error a la vista. Y una segunda entrega (después de una
  // garantía) arranca con el paso cerrado, no heredado de la primera.
  const [cobrandoEn, setCobrandoEn] = useState<EstadoOrden | null>(null)
  const cobrando = cobro !== null && cobrandoEn === estado && siguientes.includes('ENTREGADO')
  const entregadoAbreElPaso = cobro !== null && !cobrando && siguientes.includes('ENTREGADO')

  return (
    <div
      // p-4 (16px) en el teléfono (design/arandano.pen, frame `B3noN`, nodo
      // `u27AIe`), p-[18px] (el de hoy) en escritorio.
      className="flex flex-col gap-3 rounded-2xl p-4 lg:gap-4 lg:px-6 lg:py-[22px]"
      style={{ backgroundColor: 'var(--marca)' }}
    >
      {/* De Juice (2026-12-14, `gen_UND0o3Uj338qE3chI7Pampni`), sólo en
          escritorio: más aire, una línea que separa "dónde está" de "a dónde
          puede ir", y la nota en la misma fila que los botones. */}
      <div className="flex items-center justify-between lg:items-end lg:border-b lg:border-[color-mix(in_srgb,var(--marca-foreground)_20%,transparent)] lg:pb-4">
        <div className="flex flex-col gap-[3px]">
          <span
            className="text-[10px] font-bold tracking-[1.2px]"
            style={{ color: 'var(--marca-soft)' }}
          >
            ESTADO ACTUAL
          </span>
          <span
            className={cn(estilos.archivo, 'text-[26px] font-semibold')}
            style={{ color: 'var(--marca-foreground)' }}
          >
            {nombres[estado]}
          </span>
        </div>
        <div className="flex flex-col items-end gap-[3px]">
          <span
            className="text-[10px] font-bold tracking-[1.2px]"
            style={{ color: 'var(--marca-soft)' }}
          >
            HACE
          </span>
          <span
            className={cn(estilos.archivo, 'text-[20px] font-semibold')}
            style={{ color: 'var(--marca-foreground)' }}
          >
            {textoDeAntiguedad(diasEnEstado)}
          </span>
        </div>
      </div>

      {siguientes.length > 0 ? (
        <form action={ejecutar} className="flex flex-col gap-3">
          {/* Enter en la nota envía el form con su PRIMER submit. Con
              "Entregado" convertido en el botón que abre el paso de cobro,
              ese primer submit pasaba a ser otra transición —desde Listo,
              "En reparación": Enter devolvía la orden al taller— o, si
              Entregado era la única, no quedaba ninguno y el form viajaba
              sin `hasta`. Un submit deshabilitado primero cancela el envío
              implícito (así lo define HTML): con el paso cerrado, Enter no
              hace nada. Con el paso abierto no hace falta, el único submit
              es "Confirmar entrega". */}
          {entregadoAbreElPaso ? (
            <button type="submit" disabled hidden aria-hidden="true" tabIndex={-1} />
          ) : null}
          <input type="hidden" name="ordenId" value={ordenId} />
          <span
            className="text-[10px] font-bold tracking-[1.2px]"
            style={{ color: 'var(--marca-dim)' }}
          >
            MOVER A
          </span>
          {/* Único escritor de EventoOrden.nota (hallazgo C1 de la review
              final): sin este campo ninguna bitácora nueva puede dejar
              contexto de por qué pasó cada cosa — la maqueta no lo dibuja
              (modela reposo, no la interacción de escribir), pero SÍ dibuja
              notas ya escritas en 4 de los 5 eventos de ejemplo de la
              bitácora, así que las da por existentes. Mismo tratamiento de
              rótulo (11px/600) que ya usa la card "Cliente nuevo" de la
              recepción, con el color adaptado al paño violeta en vez de
              --foreground-soft, que acá sería casi invisible; y el mismo
              tinte translúcido (10%/33% de --marca-foreground) que ya usan
              los botones "fantasma" de este mismo paño para lo que no es el
              camino principal. */}
          <div className={cn('flex flex-col gap-3', !cobrando && 'lg:flex-row lg:flex-wrap lg:items-end')}>
            <div className="flex flex-col gap-[5px] lg:min-w-[220px] lg:flex-1">
              <Label
                htmlFor={`${id}-nota`}
                className="text-[11px] font-semibold"
                style={{ color: 'var(--marca-dim)' }}
              >
                Nota (opcional)
              </Label>
              <Input
                id={`${id}-nota`}
                name="nota"
                placeholder="qué pasó"
                className={CAMPO_EN_EL_PANO}
              />
            </div>
            {/* Apilados en el teléfono, lado a lado (con wrap) en escritorio —
                Task 9 del ciclo móvil, mismo frame `W8tnTz`. */}
            {cobrando ? (
              <>
                <PasoDeCobro precarga={cobro.precarga} pendiente={pendiente} />
                <button
                  type="button"
                  onClick={() => setCobrandoEn(null)}
                  disabled={pendiente}
                  className="self-start text-[12px] font-semibold underline-offset-2 hover:underline disabled:opacity-50"
                  style={{ color: 'var(--marca-dim)' }}
                >
                  Volver
                </button>
              </>
            ) : (
              <div className="flex flex-col gap-2 lg:flex-row lg:flex-wrap">
                {siguientes.map((s, i) => (
                  <BotonDeTransicion
                    key={s}
                    hasta={s}
                    nombre={nombres[s]}
                    principal={i === 0}
                    disabled={pendiente}
                    alAbrir={cobro && s === 'ENTREGADO' ? () => setCobrandoEn(estado) : undefined}
                  />
                ))}
              </div>
            )}
          </div>
          {/* Copy visible y no sólo comentario de código: es literalmente lo
              que ya explicaba FormularioEstado antes de este ciclo, ahora en
              pantalla (design/arandano.pen, nodo `m0NPy`). */}
          <p className="text-[11px] leading-[1.45]" style={{ color: 'var(--marca-dim)' }}>
            Sólo aparecen las transiciones legales desde acá. El servidor las vuelve a validar:
            esconder un botón no es una validación.
          </p>
          <Aviso estado={estadoAccion} />
        </form>
      ) : (
        <p className="text-[11px]" style={{ color: 'var(--marca-dim)' }}>
          Esta orden no se puede mover más.
        </p>
      )}
    </div>
  )
}

/**
 * El paso "¿Cuánto cobraste?" que reemplaza a los botones de transición
 * cuando quien tiene `COSTOS` toca "Entregado" (spec del ciclo, decisión 2).
 * Vive DENTRO del `<form>` de `PanelEstado`, así que `ordenId` y la nota
 * viajan junto con `montoCobrado`, y `moverEstado` guarda el cobro y entrega
 * en la misma transacción.
 *
 * Vacío es válido (equipo devuelto sin reparar y sin cobrar la revisión): el
 * campo no es `required`. Una sola copia, responsive: no hay versión de
 * escritorio y de teléfono que mantener en paralelo.
 */
export function PasoDeCobro({ precarga, pendiente }: { precarga: string; pendiente: boolean }) {
  const id = useId()
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-[5px]">
        <Label
          htmlFor={`${id}-cobrado`}
          className="text-[11px] font-semibold"
          style={{ color: 'var(--marca-dim)' }}
        >
          ¿Cuánto cobraste?
        </Label>
        <Input
          id={`${id}-cobrado`}
          name="montoCobrado"
          inputMode="decimal"
          defaultValue={precarga}
          placeholder="0,00"
          className={cn('h-10 rounded-[9px]', CAMPO_EN_EL_PANO)}
        />
      </div>
      <BotonDeTransicion hasta="ENTREGADO" nombre="Confirmar entrega" principal disabled={pendiente} />
    </div>
  )
}

/**
 * Card "Plata" (spec del ciclo de ganancia por orden, decisión 6): costo del
 * repuesto, lo cobrado y la ganancia. No tiene nodo en design/arandano.pen;
 * copia el esqueleto de "Falla declarada y diagnóstico" (título en Archivo,
 * campos con el rótulo 11px/600 y el botón outline a la derecha) para que se
 * lea como parte de la misma ficha.
 *
 * Los montos llegan formateados ("$ 28.000,00"), y la ganancia —o la frase
 * de qué falta— ya resuelta: la cuenta es de `Prisma.Decimal` y se hace en el
 * servidor (`datosDeCardPlata`, `[id]/page.tsx`). Acá no se vuelve a parsear
 * texto para restar, y no se importa lib/ordenes-de-trabajo/plata.ts, que
 * trae `Prisma` en runtime y no tiene lugar en un módulo cliente. Los campos se precargan con `montoSinSigno`, el mismo formato
 * que el presupuesto del diagnóstico, que `aDecimalOpcional` lee de vuelta.
 *
 * - El costo se edita en cualquier estado; lo cobrado, recién cuando la orden
 *   pasó por Entregado (`entregada`): antes no hay cobro que anotar, y se
 *   muestra el presupuesto como referencia. El servidor lo rechaza igual
 *   (`SIN_ENTREGAR`): esconder el campo no es la validación.
 * - Anulada: sólo lectura, sin `<form>`.
 *
 * Una sola copia, responsive.
 */
export function CardPlata({
  accion,
  ordenId,
  costo,
  montoCobrado,
  montoEstimado,
  ganancia,
  falta,
  entregada,
  anulada,
}: {
  accion: (e: EstadoServicio, d: FormData) => Promise<EstadoServicio>
  ordenId: string
  costo: string | null
  montoCobrado: string | null
  montoEstimado: string | null
  ganancia: string | null
  /** La frase de qué falta (`fraseDeFalta`), cuando no hay ganancia. */
  falta: string | null
  entregada: boolean
  anulada: boolean
}) {
  const [estado, ejecutar, pendiente] = useActionState(accion, INICIAL)
  const id = useId()

  const referenciaDelCobro = montoEstimado ? `Presupuesto: ${montoEstimado}` : 'Sin presupuesto'
  // Antes de entregar, el campo de cobrado no existe: la frase de `falta`
  // pediría algo que la card no ofrece. Sólo se pide lo que se puede cargar.
  const valorGanancia = entregada
    ? (ganancia ?? falta ?? '—')
    : costo === null
      ? 'Falta cargar el costo'
      : 'Se calcula al entregar'
  const filaGanancia = (
    <FilaDePlata
      clave="Ganancia"
      valor={valorGanancia}
      apagado={ganancia === null}
    />
  )

  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border bg-card">
      <div className="border-b px-[18px] py-[13px]">
        <h2 className={cn(estilos.tituloDeCard, 'text-foreground')}>Plata</h2>
      </div>
      {anulada ? (
        <div className="flex flex-col">
          <FilaDePlata clave="Costo del repuesto" valor={costo ?? '—'} />
          <FilaDePlata
            clave="Cobrado"
            valor={entregada ? (montoCobrado ?? '—') : referenciaDelCobro}
            apagado={!entregada}
          />
          {filaGanancia}
        </div>
      ) : (
        <form action={ejecutar} className="flex flex-col gap-3 p-[18px]">
          <input type="hidden" name="ordenId" value={ordenId} />
          <div className="flex flex-col gap-3 lg:flex-row">
            <div className="flex flex-1 flex-col gap-[5px]">
              <Label htmlFor={`${id}-costo`} className="text-[11px] font-semibold text-foreground-soft">
                Costo del repuesto
              </Label>
              <Input
                id={`${id}-costo`}
                name="costo"
                inputMode="decimal"
                defaultValue={costo ? montoSinSigno(costo) : ''}
                className="h-10 rounded-[9px]"
              />
            </div>
            <div className="flex flex-1 flex-col gap-[5px]">
              {entregada ? (
                <>
                  <Label htmlFor={`${id}-cobrado`} className="text-[11px] font-semibold text-foreground-soft">
                    Cobrado
                  </Label>
                  <Input
                    id={`${id}-cobrado`}
                    name="montoCobrado"
                    inputMode="decimal"
                    defaultValue={montoCobrado ? montoSinSigno(montoCobrado) : ''}
                    className="h-10 rounded-[9px]"
                  />
                </>
              ) : (
                <>
                  <span className="text-[11px] font-semibold text-foreground-soft">Cobrado</span>
                  <span className="flex h-10 items-center text-sm text-muted-foreground">
                    {referenciaDelCobro}
                  </span>
                </>
              )}
            </div>
          </div>
          <div className="-mx-[18px] border-t">{filaGanancia}</div>
          <div className="flex justify-end">
            <Button type="submit" variant="outline" disabled={pendiente}>
              {pendiente ? 'Guardando…' : 'Guardar'}
            </Button>
          </div>
          <Aviso estado={estado} />
        </form>
      )}
    </div>
  )
}

/** La fila clave/valor de las cards de la ficha (`FilaClaveValor` en
 *  `[id]/page.tsx`), copiada y no importada: page.tsx es un Server Component
 *  y esto es un módulo cliente. `apagado` es para lo que no es un monto
 *  (una referencia, o la frase de qué falta). */
function FilaDePlata({ clave, valor, apagado = false }: { clave: string; valor: string; apagado?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b px-[18px] py-[10px] last:border-b-0">
      <span className="text-xs text-muted-foreground">{clave}</span>
      <span className={cn('text-sm font-medium', apagado ? 'text-muted-foreground' : 'text-foreground')}>
        {valor}
      </span>
    </div>
  )
}

/**
 * "Falla declarada y diagnóstico" (design/arandano.pen, nodo `QbeSO`
 * "Diagnóstico"): fila con el textarea de diagnóstico (flexible) y el
 * presupuesto (190px), alineados abajo (`items-end`) porque el textarea es
 * más alto que el input — y el botón "Guardar diagnóstico", outline, a la
 * derecha (nodo `un4Rv`).
 */
export function FormularioDiagnostico({
  accion,
  ordenId,
  diagnostico,
  montoEstimado,
}: {
  accion: (e: EstadoServicio, d: FormData) => Promise<EstadoServicio>
  ordenId: string
  diagnostico: string
  montoEstimado: string
}) {
  const [estado, ejecutar, pendiente] = useActionState(accion, INICIAL)
  const id = useId()

  return (
    <form action={ejecutar} className="flex flex-col gap-3">
      <input type="hidden" name="ordenId" value={ordenId} />
      <div className="flex items-end gap-3">
        <div className="flex flex-1 flex-col gap-[5px]">
          <Label htmlFor={`${id}-diag`} className="text-[11px] font-semibold text-foreground-soft">
            Diagnóstico del técnico
          </Label>
          <Textarea id={`${id}-diag`} name="diagnostico" defaultValue={diagnostico} className="h-16" />
        </div>
        <div className="flex w-[190px] flex-col gap-[5px]">
          <Label htmlFor={`${id}-monto`} className="text-[11px] font-semibold text-foreground-soft">
            Presupuesto
          </Label>
          <Input
            id={`${id}-monto`}
            name="montoEstimado"
            inputMode="decimal"
            defaultValue={montoEstimado}
            className="h-10 rounded-[9px]"
          />
        </div>
      </div>
      <div className="flex justify-end">
        <Button type="submit" variant="outline" disabled={pendiente}>
          {pendiente ? 'Guardando…' : 'Guardar diagnóstico'}
        </Button>
      </div>
      <Aviso estado={estado} />
    </form>
  )
}

// Los dos <form> que "Reimprimir ticket" y "Anular orden" disparan desde el
// Topbar (ver el comentario de FichaDeOrden). Reimprimir es sólo un <Link>,
// sin acción de servidor, así que no necesita un id — el único que hace
// falta es el de anular.
const FORM_ANULAR = 'form-anular-orden'

/**
 * "Anular orden" del Topbar, con confirmación en dos pasos (hallazgo M5 de la
 * review final): mismo mecanismo que ya elige `AnularVenta`
 * (app/(app)/ventas/formularios.tsx) para "esto es irreversible pero
 * frecuente" —el patrón que `CLAUDE.md` documenta para ese caso—, y no un
 * `confirm()` del navegador ni una anulación deshacible. Sin esto, el botón
 * quedaba pegado a "Reimprimir ticket" —el que más se aprieta en esta
 * pantalla— y un solo click disparaba algo sin vuelta atrás.
 *
 * El primer render es SIEMPRE el botón sin confirmar: `confirmando` nace en
 * `false` y este componente no tiene forma de empezar armado.
 */
// `className` es puramente de tamaño (Corrección del coordinador tras el
// reporte de la Task 9): este mismo componente se renderiza DOS VECES —
// compacto en el Topbar (sin className extra, como siempre) y a 46px de
// alto/ancho completo al final del cuerpo en el teléfono (frame `B3noN`,
// nodo `Jq2Rf`)—, y el mecanismo de confirmación en dos pasos (hallazgo M5
// de la review final) no se toca: sigue siendo el mismo `useState` local,
// la maqueta sólo dibuja el reposo.
function BotonAnular({ anulando, className }: { anulando: boolean; className?: string }) {
  const [confirmando, setConfirmando] = useState(false)

  if (confirmando) {
    return (
      <>
        <Button type="submit" form={FORM_ANULAR} variant="destructive" disabled={anulando} className={className}>
          {anulando ? 'Anulando…' : 'Sí, anular'}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setConfirmando(false)} className={className}>
          Cancelar
        </Button>
      </>
    )
  }

  return (
    // type="button" y SIN form=: a propósito no está atado al <form> de
    // anular. Si lo estuviera, este primer click ya anularía la orden —
    // exactamente lo que este componente existe para no hacer.
    <Button
      type="button"
      variant="outline"
      onClick={() => setConfirmando(true)}
      className={cn('border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive', className)}
    >
      <Ban aria-hidden="true" className="size-[15px]" />
      Anular orden
    </Button>
  )
}

/**
 * La ficha entera de una orden (design/arandano.pen, frame `XVOe5`): el
 * `<Encabezado>` con "Reimprimir ticket" y "Anular orden" en sus acciones, el
 * `<form>` invisible que dispara `anular`, y las dos columnas del cuerpo que
 * `[id]/page.tsx` ya arma (`cabecera`: el aviso de anulada y el paño, a todo el
 * ancho; `columnaIzquierda`: Cliente, Equipo, Falla y Plata;
 * `columnaDerecha`: la bitácora).
 *
 * Un solo componente y no dos, mismo motivo que `FichaDeArticulo` en
 * `/inventario`: "Anular orden" vive en el Topbar (design/arandano.pen, nodo
 * `ASCfS`), lejos en el DOM del resto del cuerpo, y sólo un componente que
 * llame una vez a `useActionState` puede repartir `pendiente` al botón de
 * arriba sin que quede desincronizado.
 */
export function FichaDeOrden({
  titulo,
  subtitulo,
  ordenId,
  anulada,
  puedeAnular,
  accionAnular,
  cabecera,
  columnaIzquierda,
  columnaDerecha,
}: {
  titulo: string
  subtitulo: ReactNode
  ordenId: string
  anulada: boolean
  puedeAnular: boolean
  accionAnular: (e: EstadoServicio, d: FormData) => Promise<EstadoServicio>
  /** Lo que va a todo el ancho arriba de las dos columnas (el aviso de
   *  anulada y el paño de estado). Va primero en el DOM, así que en el
   *  teléfono el orden de lectura no cambia. */
  cabecera?: ReactNode
  columnaIzquierda: ReactNode
  columnaDerecha: ReactNode
}) {
  const [estadoAnular, ejecutarAnular, anulando] = useActionState(accionAnular, INICIAL)
  // Quien tenga ORDENES_ANULAR, y sólo si no está anulada ya: la action lo
  // revalida con exigirPermiso('ORDENES_ANULAR') y con ORDEN_ANULADA —
  // esconder el botón acá es comodidad, no el permiso real.
  const seOfreceAnular = puedeAnular && !anulada

  return (
    <>
      <Encabezado
        titulo={titulo}
        subtitulo={subtitulo}
        atras="/servicio-tecnico"
        // Corrección del coordinador tras el reporte de la Task 9: el frame
        // `B3noN` dibuja `printer` como accionMovil con tono 'suave' —no una
        // ranura apagada—, mismo criterio que /ventas/[id] (la acción de
        // reimprimir ya existe en el Topbar; esto es la forma que toma en el
        // teléfono, no una acción nueva). Sin esto, "Reimprimir ticket"
        // desaparecía bajo 1024px sin reaparecer en ningún lado.
        accionMovil={{
          icono: Printer,
          etiqueta: 'Reimprimir ticket',
          href: `/servicio-tecnico/${ordenId}/ticket`,
          tono: 'suave',
        }}
        acciones={
          <>
            <Button asChild variant="outline">
              <Link href={`/servicio-tecnico/${ordenId}/ticket`}>
                <Printer aria-hidden="true" className="size-[15px]" />
                Reimprimir ticket
              </Link>
            </Button>
            {seOfreceAnular ? <BotonAnular anulando={anulando} /> : null}
          </>
        }
      />

      {seOfreceAnular ? (
        <form id={FORM_ANULAR} action={ejecutarAnular} className="hidden" aria-hidden="true">
          <input type="hidden" name="ordenId" value={ordenId} />
        </form>
      ) : null}

      <div className="flex flex-col gap-3 px-[14px] py-3 lg:gap-4 lg:p-6">
        <Aviso estado={estadoAnular} />
        {cabecera}
        {/* Mobile-first (Task 9 del ciclo móvil, frame `B3noN`): las dos
            columnas se apilan en el teléfono —columnaIzquierda (paño, Cliente,
            Equipo, Falla y diagnóstico) antes que columnaDerecha (la
            bitácora)—, y quedan lado a lado en escritorio como hoy. */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:gap-4">
          {/* Anchos proporcionales de Juice (1.45 / 1, 2026-12-14,
              `gen_UND0o3Uj338qE3chI7Pampni`) en vez de la bitácora fija en
              380 px: con el paño ya a todo el ancho arriba, la izquierda
              guarda Cliente y Equipo lado a lado sin apretarlos a 1024 px. */}
          <div className="flex flex-col gap-3 lg:min-w-0 lg:flex-[1.45] lg:gap-4">{columnaIzquierda}</div>
          <div className="flex flex-col gap-3 lg:min-w-0 lg:flex-1 lg:gap-4">{columnaDerecha}</div>
        </div>

        {/* "Anular orden" en el teléfono (corrección del coordinador, frame
            `B3noN`, nodo `Jq2Rf`): 46px de alto, ancho completo, al final del
            cuerpo — no en un pie fijo, porque esta pantalla no tiene "Pie"
            (spec §2: no está en la lista de pantallas con acciones al pie).
            En escritorio sigue viviendo sólo en el Topbar (`acciones`,
            `hidden lg:flex`), así que este bloque es `lg:hidden`. Mismo
            `BotonAnular`, mismo mecanismo de confirmación — sólo cambia el
            tamaño (className).

            La guarda es `seOfreceAnular` —el permiso `ORDENES_ANULAR` Y que
            la orden no esté ya anulada—, la MISMA que la copia del Topbar, y
            no el `puedeAnular` pelado: el merge del ciclo de permisos
            (2026-08-26) renombró la prop a `puedeAnular` y el derivado a
            `seOfreceAnular`, así que dejar acá el nombre viejo compilaba,
            pero ofrecía anular una orden ya anulada — y contra un `<form
            id="form-anular-orden">` que en ese caso ni existe. Las dos copias
            del botón se guardan con la misma expresión, y
            `formularios.test.tsx` lo fija contando ocurrencias. */}
        {seOfreceAnular ? (
          <div className="flex gap-[10px] lg:hidden">
            <BotonAnular anulando={anulando} className="h-[46px] flex-1 rounded-[12px]" />
          </div>
        ) : null}
      </div>
    </>
  )
}
