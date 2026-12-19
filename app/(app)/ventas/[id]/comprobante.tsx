'use client'

import { useActionState, useId, useState } from 'react'
import { ChevronDown, CircleAlert, Clock, ShieldAlert } from 'lucide-react'
// De TIPO y no de valor: lib/ventas/factura.ts y lib/facturacion/puerto.ts son
// del servidor (test/limite-cliente-servidor.test.ts).
import type { ComprobanteVisible } from '@/lib/ventas/factura'
import type { Receptor } from '@/lib/facturacion/puerto'
import { facturarDesdeDetalle, reintentarFactura, type EstadoFactura } from '../acciones'
import {
  CamposDelComprador, receptorParaPostear, resumenDelComprador,
} from '@/components/facturacion/comprador'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import estilos from '../tipografia.module.css'

const INICIAL: EstadoFactura = { error: null, aviso: null }

/**
 * La tarjeta "Comprobante" del detalle de una venta (plan 2 de facturación
 * ARCA, Task 7).
 *
 * Composición y jerarquía de la referencia de Juice
 * (`juice-detalle-comprobante`): el título con el estado a la derecha; debajo,
 * la factura autorizada en un recuadro (tipo, número, CAE, vencimiento,
 * receptor) o el aviso de lo que pasó con la acción que corresponde; al pie,
 * los intentos anteriores plegados. Colores, fuentes y radios son los del
 * sistema (`docs/sistema-de-diseno.md`) y los de las otras cards de esta
 * pantalla.
 *
 * Recibe todo ya resuelto a texto (`tarjetaDeComprobante`,
 * lib/ventas/factura.ts): la regla de qué mostrar vive allá, sin sesión, y
 * acá sólo se dibuja.
 */
export function TarjetaComprobante({
  ventaId,
  principal,
  anteriores,
  ofreceFacturar,
  receptorSugerido,
}: {
  ventaId: string
  principal: ComprobanteVisible | null
  anteriores: ComprobanteVisible[]
  ofreceFacturar: boolean
  receptorSugerido: Receptor | null
}) {
  return (
    <>
      <div className="flex items-center justify-between gap-3 border-b px-[14px] py-3 lg:px-[18px] lg:py-[13px]">
        <h2 className={`${estilos.tituloDeCard} text-foreground`}>Comprobante</h2>
        <ChipDeComprobante principal={principal} />
      </div>
      <div className="flex flex-col gap-3 p-[14px] lg:p-4">
        {principal?.estado === 'AUTORIZADO' && <Autorizado c={principal} />}
        {principal && principal.estado !== 'AUTORIZADO' && principal.mensaje && (
          <Aviso estado={principal.estado}>{principal.mensaje}</Aviso>
        )}
        {principal?.reintentable && <Reintentar comprobanteId={principal.id} />}
        {ofreceFacturar && (
          <FacturarVenta
            ventaId={ventaId}
            // Después de un rechazo o de un cierre sin emitir, la venta se
            // vuelve a facturar con un comprobante nuevo.
            texto={principal ? 'Volver a facturar' : 'Facturar'}
            receptorSugerido={receptorSugerido}
          />
        )}
        {anteriores.length > 0 && <Anteriores anteriores={anteriores} />}
      </div>
    </>
  )
}

function ChipDeComprobante({ principal }: { principal: ComprobanteVisible | null }) {
  const tono =
    principal === null
      ? 'bg-muted text-muted-foreground'
      : principal.estado === 'AUTORIZADO'
        ? 'bg-ok-soft text-ok'
        : principal.estado === 'RECHAZADO' || principal.estado === 'CERRADO_SIN_EMITIR'
          ? 'bg-destructive-soft text-destructive'
          : 'bg-warn-soft text-warn'
  return (
    <Badge className={`h-auto border-transparent px-[9px] py-[3px] text-[11px] font-semibold ${tono}`}>
      {principal?.rotulo ?? 'Sin factura'}
    </Badge>
  )
}

function Autorizado({ c }: { c: ComprobanteVisible }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-muted p-[14px]">
      <div className="flex flex-col gap-0.5">
        <span className="text-[10px] font-bold tracking-[0.8px] text-muted-foreground uppercase">
          Comprobante electrónico ARCA
        </span>
        <span className={`${estilos.archivo} text-[17px] font-semibold text-foreground tabular-nums`}>{c.titulo}</span>
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-[12px]">
        <div className="flex flex-col gap-0.5">
          <dt className="text-muted-foreground">CAE</dt>
          <dd className="font-medium text-foreground tabular-nums">{c.cae}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-muted-foreground">Vence</dt>
          <dd className="font-medium text-foreground tabular-nums">{c.vence}</dd>
        </div>
        <div className="col-span-2 flex flex-col gap-0.5">
          <dt className="text-muted-foreground">Receptor</dt>
          <dd className="font-medium text-foreground">{c.receptor}</dd>
        </div>
      </dl>
    </div>
  )
}

/** El `error` del motor tal cual: sus textos ya dicen qué hacer. */
function Aviso({ estado, children }: { estado: ComprobanteVisible['estado']; children: React.ReactNode }) {
  const grave = estado === 'RECHAZADO' || estado === 'CERRADO_SIN_EMITIR' || estado === 'EN_CONFLICTO'
  const Icono = grave ? CircleAlert : estado === 'INDETERMINADO' ? ShieldAlert : Clock
  return (
    <div
      className={`flex gap-[9px] rounded-xl p-3 text-[12px] leading-[1.45] ${
        grave ? 'bg-destructive-soft text-destructive' : 'bg-warn-soft text-foreground'
      }`}
    >
      <Icono aria-hidden="true" className={`mt-px size-[15px] shrink-0 ${grave ? '' : 'text-warn'}`} />
      <p>{children}</p>
    </div>
  )
}

function Resultado({ estado }: { estado: EstadoFactura }) {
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

function Reintentar({ comprobanteId }: { comprobanteId: string }) {
  const [estado, accion, enCurso] = useActionState(reintentarFactura, INICIAL)
  return (
    <form action={accion} className="flex flex-col gap-3">
      <input type="hidden" name="comprobanteId" value={comprobanteId} />
      <Resultado estado={estado} />
      <Button type="submit" className="w-full" disabled={enCurso}>
        {enCurso ? 'Preguntando a ARCA…' : 'Reintentar'}
      </Button>
    </form>
  )
}

function FacturarVenta({
  ventaId,
  texto,
  receptorSugerido,
}: {
  ventaId: string
  texto: string
  receptorSugerido: Receptor | null
}) {
  const [estado, accion, enCurso] = useActionState(facturarDesdeDetalle, INICIAL)
  // Precargado desde el cliente de la venta, si su ficha tiene documento.
  const [condicion, setCondicion] = useState<Receptor['condicion']>(receptorSugerido?.condicion ?? 'CONSUMIDOR_FINAL')
  const [documento, setDocumento] = useState(receptorSugerido?.documento?.numero ?? '')
  const [abierto, setAbierto] = useState(false)
  const id = useId()
  const receptor = receptorParaPostear(condicion, documento)

  return (
    <form action={accion} className="flex flex-col gap-3">
      <input type="hidden" name="ventaId" value={ventaId} />
      {receptor && <input type="hidden" name="receptor" value={JSON.stringify(receptor)} />}

      <div>
        <button
          type="button"
          aria-expanded={abierto}
          aria-controls={`${id}-comprador`}
          onClick={() => setAbierto((a) => !a)}
          className="flex w-full items-center justify-between gap-2 text-left text-sm font-medium text-foreground"
        >
          <span>
            Identificar al comprador <span className="font-normal text-muted-foreground">(opcional)</span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className={`size-4 text-muted-foreground transition-transform ${abierto ? 'rotate-180' : ''}`}
          />
        </button>
        {!abierto && <p className="mt-1 text-xs text-muted-foreground">{resumenDelComprador(receptor)}</p>}
        {abierto && (
          <CamposDelComprador
            id={id}
            condicion={condicion}
            documento={documento}
            alCambiarCondicion={setCondicion}
            alCambiarDocumento={setDocumento}
            deshabilitado={enCurso}
          />
        )}
      </div>

      <Resultado estado={estado} />
      <Button type="submit" className="w-full" disabled={enCurso}>
        {enCurso ? 'Facturando…' : texto}
      </Button>
    </form>
  )
}

function Anteriores({ anteriores }: { anteriores: ComprobanteVisible[] }) {
  return (
    <details className="group border-t pt-3">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[12px] font-semibold text-muted-foreground">
        {`Intentos anteriores (${anteriores.length})`}
        <ChevronDown aria-hidden="true" className="size-4 transition-transform group-open:rotate-180" />
      </summary>
      <ul className="mt-2 flex flex-col">
        {anteriores.map((a) => (
          <li key={a.id} className="flex flex-col gap-0.5 border-b py-2 text-[12px] last:border-b-0 last:pb-0">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-foreground">{a.rotulo}</span>
              <span className="text-muted-foreground tabular-nums">{a.cuando}</span>
            </div>
            {(a.titulo ?? a.mensaje) && <p className="text-muted-foreground">{a.titulo ?? a.mensaje}</p>}
          </li>
        ))}
      </ul>
    </details>
  )
}
