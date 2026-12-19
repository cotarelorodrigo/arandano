'use client'

import { useId, useState } from 'react'
import Link from 'next/link'
import { ChevronDown } from 'lucide-react'
// De TIPO y no de valor: `generated/prisma` y `lib/facturacion/puerto.ts` son
// del servidor, y un import de valor desde este archivo cliente los arrastraría
// al bundle (test/limite-cliente-servidor.test.ts).
import type { CondicionFiscal } from '@/generated/prisma/client'
import type { Receptor } from '@/lib/facturacion/puerto'
import type { EstadoCobro } from './acciones'
import { detenerEscapeGlobal } from './caja'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

/**
 * "Facturar" en el cobro (plan 2 de facturación ARCA, Task 6), y la línea de
 * la factura en el cartel de venta cobrada.
 *
 * Composición y jerarquía de la referencia de Juice (`juice-cobro-facturar`):
 * una caja con el título y el interruptor a la derecha; encendida, debajo de
 * una línea, "Identificar al comprador" plegado con su resumen. Colores,
 * fuentes y radios son los del sistema (`docs/sistema-de-diseno.md`).
 *
 * **Arranca apagado en cada venta.** `PuntoDeVenta` lo remonta con la misma
 * `key` que al selector de cliente, que cambia al cobrar bien y al vaciar el
 * carrito: facturar es una decisión de ESA venta, y dejarlo encendido le
 * emitiría una factura a la siguiente sin que nadie lo haya pedido.
 *
 * Vive ADENTRO del `<form>` de cobro y postea por campos ocultos, así que el
 * botón del pie del teléfono —afuera del form, atado por el atributo `form`—
 * los manda igual: el atributo envía el form entero, con todos sus campos.
 */

/** Lo que `page.tsx` resuelve con `facturacionParaCobrar`. */
export type FacturacionDelCobro = { lista: boolean; condicion: CondicionFiscal | null }

const CONDICIONES: { valor: Receptor['condicion']; rotulo: string }[] = [
  { valor: 'CONSUMIDOR_FINAL', rotulo: 'Consumidor final' },
  { valor: 'MONOTRIBUTO', rotulo: 'Monotributo' },
  { valor: 'RESPONSABLE_INSCRIPTO', rotulo: 'Responsable inscripto' },
  { valor: 'EXENTO', rotulo: 'Exento' },
  { valor: 'NO_ALCANZADO', rotulo: 'No alcanzado' },
]

const SIN_IDENTIFICAR = 'Sin identificar, se factura a consumidor final.'

/**
 * El `receptor` que viaja al servidor, o null para no mandar ninguno
 * (consumidor final sin identificar, el caso de casi toda venta).
 *
 * Un solo campo para DNI y CUIT, como en la referencia: quien cobra tipea lo
 * que el cliente le dicta, con o sin guiones. Once dígitos es un CUIT; menos,
 * un DNI. Lo que no sean 7 a 11 dígitos lo rechaza el servidor con un texto
 * que dice qué corregir — esta función no decide, sólo arma.
 */
export function receptorParaPostear(condicion: Receptor['condicion'], documento: string): Receptor | null {
  const numero = documento.replace(/\D/g, '')
  if (numero === '' && documento.trim() === '') {
    return condicion === 'CONSUMIDOR_FINAL' ? null : { condicion, documento: null }
  }
  return { condicion, documento: { tipo: numero.length === 11 ? 'CUIT' : 'DNI', numero } }
}

export function Facturar({
  facturacion,
  deshabilitado = false,
  inicial,
}: {
  facturacion: FacturacionDelCobro
  deshabilitado?: boolean
  // SÓLO PARA TESTS, como `lineasIniciales` de `PuntoDeVenta`: sin jsdom no
  // hay clics, y ésta es la forma de afirmar sobre un control encendido.
  inicial?: { encendido?: boolean; abierto?: boolean; condicion?: Receptor['condicion']; documento?: string }
}) {
  const [encendido, setEncendido] = useState(inicial?.encendido ?? false)
  const [abierto, setAbierto] = useState(inicial?.abierto ?? false)
  const [condicion, setCondicion] = useState<Receptor['condicion']>(inicial?.condicion ?? 'CONSUMIDOR_FINAL')
  const [documento, setDocumento] = useState(inicial?.documento ?? '')
  const id = useId()

  // Las tres puertas (facturación encendida, ARCA en el plan, local verificado)
  // las resolvió el servidor: si alguna está cerrada, el control no existe.
  if (!facturacion.lista) return null

  const receptor = encendido ? receptorParaPostear(condicion, documento) : null
  const faltaDocumento = condicion !== 'CONSUMIDOR_FINAL' && documento.trim() === ''
  const resumen =
    receptor?.documento
      ? `${CONDICIONES.find((c) => c.valor === condicion)?.rotulo} · ${receptor.documento.tipo} ${receptor.documento.numero}`
      : SIN_IDENTIFICAR

  return (
    <div className="mx-4 mb-3 rounded-lg border bg-muted/40 p-4 data-[encendido=true]:border-foreground/25" data-encendido={encendido}>
      {encendido && <input type="hidden" name="facturar" value="1" />}
      {receptor && <input type="hidden" name="receptor" value={JSON.stringify(receptor)} />}

      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={`${id}-switch`} className="flex flex-col items-start gap-1">
          <span className="text-sm font-medium text-foreground">Facturar a ARCA</span>
          <span className="text-xs font-normal text-muted-foreground">Emitir el comprobante electrónico al cobrar</span>
        </Label>
        <Switch
          id={`${id}-switch`}
          checked={encendido}
          onCheckedChange={setEncendido}
          disabled={deshabilitado}
        />
      </div>

      {encendido && (
        <div className="mt-3 border-t pt-3">
          {/* Todos los botones de acá adentro son `type="button"`: este bloque
              vive dentro del <form> de cobro, y uno sin tipo cobraría la venta
              (la misma regla que `ElegirCliente`). */}
          <button
            type="button"
            aria-expanded={abierto}
            aria-controls={`${id}-comprador`}
            onClick={() => setAbierto((a) => !a)}
            className="flex w-full items-center justify-between gap-2 text-left text-sm font-medium text-foreground"
          >
            Identificar al comprador
            <ChevronDown
              aria-hidden="true"
              className={`size-4 text-muted-foreground transition-transform ${abierto ? 'rotate-180' : ''}`}
            />
          </button>
          {!abierto && <p className="mt-1 text-xs text-muted-foreground">{resumen}</p>}

          {abierto && (
            <div id={`${id}-comprador`} className="mt-3 flex flex-col gap-3">
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-condicion`} className="text-xs text-foreground-soft">
                  Condición frente al IVA
                </Label>
                <Select
                  value={condicion}
                  onValueChange={(v) => setCondicion(v as Receptor['condicion'])}
                  disabled={deshabilitado}
                >
                  <SelectTrigger id={`${id}-condicion`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CONDICIONES.map((c) => (
                      <SelectItem key={c.valor} value={c.valor}>
                        {c.rotulo}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-documento`} className="text-xs text-foreground-soft">
                  DNI o CUIT
                </Label>
                <Input
                  id={`${id}-documento`}
                  value={documento}
                  onChange={(e) => setDocumento(e.target.value)}
                  // Enter no envía el cobro desde acá (el envío implícito de un
                  // input de texto) y Esc no arma el vaciado del carrito: las
                  // mismas dos reglas que el campo de "Detalles".
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.preventDefault()
                    detenerEscapeGlobal(e)
                  }}
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="30.123.456 o 20-30123456-7"
                  disabled={deshabilitado}
                  className="tabular-nums"
                />
                <p className={`text-xs ${faltaDocumento ? 'text-warn' : 'text-muted-foreground'}`}>
                  {faltaDocumento ? 'Para esa condición hace falta el CUIT del comprador.' : SIN_IDENTIFICAR}
                </p>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * La línea de la factura en el cartel de venta cobrada. Autorizada, el número
 * y el CAE; si no, lo que dijo el motor —qué hacer— y el enlace a la venta,
 * que es desde donde se reintenta o se vuelve a facturar.
 */
export function LineaDeFactura({
  factura,
  ventaId,
}: {
  factura: NonNullable<EstadoCobro['factura']>
  ventaId: string
}) {
  if (factura.estado === 'AUTORIZADO') {
    return (
      <span className="block tabular-nums">
        Factura {factura.clase} {factura.numero} · CAE {factura.cae}
      </span>
    )
  }
  return (
    <span className="block text-warn">
      {factura.mensaje}{' '}
      <Link href={`/ventas/${ventaId}`} className="underline">
        Ver la venta
      </Link>
    </span>
  )
}
