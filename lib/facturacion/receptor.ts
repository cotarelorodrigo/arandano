import { ErrorFiscal } from './errores'
import type { Receptor } from './puerto'

const CONDICIONES: readonly Receptor['condicion'][] = [
  'CONSUMIDOR_FINAL', 'MONOTRIBUTO', 'RESPONSABLE_INSCRIPTO', 'EXENTO', 'NO_ALCANZADO',
]

/**
 * El comprador que mandó una pantalla (`receptor`, JSON de `Receptor`): el
 * cobro de /vender y la tarjeta "Comprobante" del detalle de una venta postean
 * el mismo campo, armado por el mismo componente
 * (`components/facturacion/comprador.tsx`), así que lo lee la misma función.
 * Ausente o vacío = consumidor final sin identificar, que es casi toda venta
 * de mostrador.
 *
 * Tira `ErrorFiscal` con un texto para el mostrador. Campo por campo contra
 * una lista blanca, por lo mismo que los pagos: es un JSON que armó el
 * navegador.
 *
 * `siguePaso` se agrega a los textos: el cobro dice desde dónde se vuelve a
 * intentar (la venta ya está cobrada); el detalle, que ya es ese lugar, no.
 */
export function receptorDelFormulario(datos: FormData, siguePaso = ''): Receptor {
  const crudo = String(datos.get('receptor') ?? '').trim()
  if (crudo === '') return { condicion: 'CONSUMIDOR_FINAL', documento: null }

  const fiscal = (texto: string) => new ErrorFiscal('DATOS_DE_FACTURA', siguePaso ? `${texto} ${siguePaso}` : texto)
  const ilegible = () => fiscal('No se entendió el comprador que llegó.')
  let r: { condicion?: unknown; documento?: unknown }
  try {
    r = JSON.parse(crudo)
  } catch {
    throw ilegible()
  }
  if (r === null || typeof r !== 'object') throw ilegible()

  const condicion = r.condicion as Receptor['condicion']
  if (!CONDICIONES.includes(condicion)) throw ilegible()

  let documento: Receptor['documento'] = null
  if (r.documento !== null && r.documento !== undefined) {
    const d = r.documento as { tipo?: unknown; numero?: unknown }
    if (typeof d !== 'object' || (d.tipo !== 'DNI' && d.tipo !== 'CUIT')) throw ilegible()
    const numero = typeof d.numero === 'string' ? d.numero : ''
    if (!/^\d{7,11}$/.test(numero)) {
      throw fiscal('El DNI o CUIT del comprador tiene que tener entre 7 y 11 números.')
    }
    documento = { tipo: d.tipo, numero }
  }
  // Quien no es consumidor final va a ARCA siempre con CUIT: la librería no
  // acepta otro documento ahí (`aInputDeFacturas`). Un DNI, o un "CUIT" corto,
  // llegaría hasta `validar` y volvería como "No pudimos armar la factura":
  // acá se dice qué corregir.
  if (condicion !== 'CONSUMIDOR_FINAL' && (documento?.tipo !== 'CUIT' || documento.numero.length !== 11)) {
    throw fiscal('Para esa condición frente al IVA hace falta el CUIT del comprador.')
  }
  return { condicion, documento }
}
