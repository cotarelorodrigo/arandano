'use client'

import type { KeyboardEvent } from 'react'
// De TIPO y no de valor: `lib/facturacion/puerto.ts` es del servidor, y un
// import de valor desde este archivo cliente lo arrastraría al bundle
// (test/limite-cliente-servidor.test.ts).
import type { Receptor } from '@/lib/facturacion/puerto'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

/**
 * Identificar al comprador de una factura: la condición frente al IVA y el DNI
 * o CUIT. Lo usan las dos pantallas desde donde se factura —el cobro de
 * /vender y la tarjeta "Comprobante" del detalle de una venta—, y las dos
 * postean el mismo campo `receptor`, que el servidor lee con la misma función
 * (`receptorDelFormulario`, lib/facturacion/receptor.ts).
 */

export const CONDICIONES: { valor: Receptor['condicion']; rotulo: string }[] = [
  { valor: 'CONSUMIDOR_FINAL', rotulo: 'Consumidor final' },
  { valor: 'MONOTRIBUTO', rotulo: 'Monotributo' },
  { valor: 'RESPONSABLE_INSCRIPTO', rotulo: 'Responsable inscripto' },
  { valor: 'EXENTO', rotulo: 'Exento' },
  { valor: 'NO_ALCANZADO', rotulo: 'No alcanzado' },
]

export const SIN_IDENTIFICAR = 'Sin identificar, se factura a consumidor final.'

/**
 * El `receptor` que viaja al servidor, o null para no mandar ninguno
 * (consumidor final sin identificar, el caso de casi toda venta).
 *
 * Un solo campo para DNI y CUIT, como en la referencia: quien cobra tipea lo
 * que el cliente le dicta, con o sin guiones. Once dígitos es un CUIT; menos,
 * un DNI. Lo que no sean 7 a 11 dígitos, o un DNI para quien no es
 * consumidor final, lo rechaza el servidor con un texto que dice qué
 * corregir — esta función no decide, sólo arma.
 */
export function receptorParaPostear(condicion: Receptor['condicion'], documento: string): Receptor | null {
  const numero = documento.replace(/\D/g, '')
  if (numero === '' && documento.trim() === '') {
    return condicion === 'CONSUMIDOR_FINAL' ? null : { condicion, documento: null }
  }
  return { condicion, documento: { tipo: numero.length === 11 ? 'CUIT' : 'DNI', numero } }
}

/** La línea que resume al comprador con el bloque plegado. */
export function resumenDelComprador(receptor: Receptor | null): string {
  if (!receptor?.documento) return SIN_IDENTIFICAR
  const rotulo = CONDICIONES.find((c) => c.valor === receptor.condicion)?.rotulo
  return `${rotulo} · ${receptor.documento.tipo} ${receptor.documento.numero}`
}

/**
 * Los dos campos, sin estado propio: quien los usa guarda condición y
 * documento (el cobro los arranca vacíos en cada venta; el detalle, desde el
 * cliente de la venta).
 */
export function CamposDelComprador({
  id,
  condicion,
  documento,
  alCambiarCondicion,
  alCambiarDocumento,
  alTeclearDocumento,
  deshabilitado = false,
}: {
  id: string
  condicion: Receptor['condicion']
  documento: string
  alCambiarCondicion: (c: Receptor['condicion']) => void
  alCambiarDocumento: (d: string) => void
  // El cobro suma acá que Esc no arme el vaciado del carrito.
  alTeclearDocumento?: (e: KeyboardEvent<HTMLInputElement>) => void
  deshabilitado?: boolean
}) {
  // Lo mismo que rechaza el servidor (`receptorDelFormulario`): quien no es
  // consumidor final se factura con CUIT, y un CUIT son once dígitos.
  const faltaCuit = condicion !== 'CONSUMIDOR_FINAL' && documento.replace(/\D/g, '').length !== 11
  return (
    <div id={`${id}-comprador`} className="mt-3 flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-condicion`} className="text-xs text-foreground-soft">
          Condición frente al IVA
        </Label>
        <Select
          value={condicion}
          onValueChange={(v) => alCambiarCondicion(v as Receptor['condicion'])}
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
          onChange={(e) => alCambiarDocumento(e.target.value)}
          // Enter no envía el formulario desde acá (el envío implícito de un
          // input de texto): facturar es siempre un botón, nunca un Enter
          // que se escapó tipeando el documento.
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault()
            alTeclearDocumento?.(e)
          }}
          inputMode="numeric"
          autoComplete="off"
          placeholder="30.123.456 o 20-30123456-7"
          disabled={deshabilitado}
          className="tabular-nums"
        />
        <p className={`text-xs ${faltaCuit ? 'text-warn' : 'text-muted-foreground'}`}>
          {faltaCuit ? 'Para esa condición frente al IVA hace falta el CUIT del comprador.' : SIN_IDENTIFICAR}
        </p>
      </div>
    </div>
  )
}
