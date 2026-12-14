'use client'

import { useState } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Label } from '@/components/ui/label'
import { ALICUOTAS } from '@/lib/facturacion/alicuotas'

/**
 * Radix no admite un `SelectItem` con `value=""`, así que "La del local" necesita
 * un valor propio. Se traduce a cadena vacía antes de tocar el estado y de ahí
 * al `<input type="hidden">`: este string no sale nunca del componente. Mismo
 * recurso que `SelectorDeCategoria`.
 */
const DEL_LOCAL = '__local__'

/** `'10.5'` → "10,5 %": como se escribe en Argentina. */
export function textoDeAlicuota(alicuota: string): string {
  return `${alicuota.replace('.', ',')} %`
}

/**
 * Las opciones en el orden en que se ofrecen: "La del local" primero, después
 * cada alícuota de ARCA. Aparte del componente porque el contenido de un
 * `<Select>` cerrado no existe en el HTML, y la lista es lo que hay que probar.
 */
export function opcionesDeIva(): { valor: string; texto: string }[] {
  return [
    { valor: '', texto: 'La del local' },
    ...ALICUOTAS.map((a) => ({ valor: a, texto: textoDeAlicuota(a) })),
  ]
}

/**
 * La alícuota de IVA del artículo, compartida por el alta y la ficha por la
 * misma razón que `SelectorDeCategoria` y `SelectorDeMoneda`: dos
 * implementaciones del mismo control terminan divergiendo.
 *
 * Emite `alicuotaIva` por un hidden: `''` es "la del local" (el artículo no
 * declara la suya y al facturar usa la que el local configuró). Quien lo
 * monta decide si se dibuja —sólo para un responsable inscripto—; el servidor
 * no se fía de eso: ver `guardarArticulo`.
 */
export function SelectorDeIva({ valorInicial = null }: { valorInicial?: string | null }) {
  const [valor, setValor] = useState<string>(valorInicial ?? '')

  return (
    <div className="flex flex-col gap-2">
      <input type="hidden" name="alicuotaIva" value={valor} />
      <Label htmlFor="alicuotaIva">IVA</Label>
      <Select
        value={valor === '' ? DEL_LOCAL : valor}
        onValueChange={(v) => setValor(v === DEL_LOCAL ? '' : v)}
      >
        <SelectTrigger id="alicuotaIva" className="h-10! w-full rounded-[9px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {opcionesDeIva().map((o) => (
            <SelectItem key={o.valor} value={o.valor === '' ? DEL_LOCAL : o.valor}>
              {o.texto}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
