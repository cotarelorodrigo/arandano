import type { ReceptorPedido } from './comprobantes'
import type { CondicionDelReceptor } from './puerto'

const CONDICIONES_DEL_RECEPTOR: readonly CondicionDelReceptor[] = [
  'CONSUMIDOR_FINAL',
  'MONOTRIBUTO',
  'RESPONSABLE_INSCRIPTO',
  'EXENTO',
  'NO_ALCANZADO',
]

/**
 * El receptor que armó el formulario. 11 dígitos es un CUIT, 7 u 8 un DNI y
 * vacío ninguno de los dos (consumidor final anónimo). Los separadores que
 * tipea el cajero (guiones, puntos, espacios) se ignoran. Cualquier otra
 * cantidad devuelve el aviso: no se adivina qué quiso decir.
 */
export function receptorDelFormulario(datos: FormData): ReceptorPedido | { aviso: string } {
  const crudaCondicion = String(datos.get('receptor_condicion') ?? '') || 'CONSUMIDOR_FINAL'
  if (!CONDICIONES_DEL_RECEPTOR.includes(crudaCondicion as CondicionDelReceptor)) {
    return { aviso: 'No se entendió la condición del cliente frente al IVA.' }
  }
  const condicion = crudaCondicion as CondicionDelReceptor
  const documento = String(datos.get('receptor_documento') ?? '').replace(/[\s.\-]/g, '')
  if (documento === '') return { condicion }
  if (/^\d{11}$/.test(documento)) return { condicion, cuit: documento }
  if (/^\d{7,8}$/.test(documento)) return { condicion, dni: documento }
  return { aviso: 'El documento tiene que ser un CUIT (11 números) o un DNI (7 u 8 números).' }
}

