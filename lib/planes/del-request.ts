import { cache } from 'react'
import type { TenantResuelto } from '@/lib/tenant/resolver'
import { funcionesDelLocal, type FuncionesDelLocal } from './funciones'

/**
 * Un Map por request. `cache()` sin argumentos devuelve el mismo objeto
 * durante todo el request y uno nuevo en el siguiente.
 *
 * No se cachea `funcionesDelLocal` directo porque `cache()` compara cada
 * argumento por identidad: el objeto tenant y el Date de "ahora" son
 * distintos en cada llamador, y cada pregunta sería un miss. La clave tiene
 * que ser el id del tenant, y para eso hace falta el Map.
 */
const delRequest = cache(() => new Map<string, Promise<FuncionesDelLocal>>())

/**
 * `funcionesDelLocal` memorizada por request, como `permisosDe`
 * (lib/permisos/consultar.ts): el layout, la página y las acciones de un mismo
 * request preguntan cada uno lo suyo, y la consulta corre a lo sumo una vez.
 *
 * "Ahora" queda el de la primera pregunta: dentro de un request es uno solo.
 */
export const funcionesDelRequest = (
  tenant: Pick<TenantResuelto, 'id' | 'accesoHasta' | 'planId'>,
  ahora: Date = new Date(),
): Promise<FuncionesDelLocal> => {
  const memo = delRequest()
  let funciones = memo.get(tenant.id)
  if (!funciones) {
    funciones = funcionesDelLocal(tenant, ahora)
    memo.set(tenant.id, funciones)
  }
  return funciones
}
