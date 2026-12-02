import { pool } from '@/lib/db'
import { accesoEfectivo, type Acceso } from '@/lib/suscripcion/acceso'

/**
 * Lo que devuelve `resolver_tenant_acceso`, más `acceso`, ni un campo más.
 *
 * A propósito NO es el modelo `Tenant` de Prisma: tiparlo así afirmaría que se
 * leyeron columnas que la función no devuelve, y el primer acceso a una de
 * ellas daría `undefined` en lugar de un error de compilación.
 *
 * `acceso` es el único campo que no sale tal cual de la función: se deriva de
 * `estado` y `accesoHasta` con `accesoEfectivo` (lib/suscripcion/acceso.ts) en
 * el momento de resolver. Va acá y no calculado en cada guarda porque las
 * guardas tienen que mirar ESTO y no `estado`: un local suspendido por falta
 * de pago sigue con `estado = ACTIVO`, y una guarda que mire `estado` lo deja
 * pasar sin que nada lo marque.
 */
export type TenantResuelto = {
  id: string
  nombre: string
  estado: 'TRIAL' | 'ACTIVO' | 'SUSPENDIDO'
  accesoHasta: Date | null
  planId: string | null
  acceso: Acceso
}

/**
 * La única consulta de la aplicación que corre deliberadamente FUERA de la
 * frontera de tenant.
 *
 * Va por `pool` y no por `prismaParaTenant()` porque no puede ir por ahí: ese
 * helper exige un tenantId, que es justo lo que esto está buscando. La
 * seguridad no la da el GUC acá, la da el ancho de la función — devuelve un
 * tenant por subdominio exacto y no permite enumerar.
 *
 * `resolver_tenant_acceso` y no `resolver_tenant`: la vieja no devuelve
 * `acceso_hasta`, y no se la cambia porque cambiar su RETURNS TABLE exige DROP
 * + CREATE mientras la imagen anterior la sigue llamando (expand/contract). La
 * vieja la sigue usando el healthcheck hasta que se la dropee.
 */
export async function resolverTenant(subdominio: string): Promise<TenantResuelto | null> {
  const { rows } = await pool.query(
    'SELECT id, nombre, estado, acceso_hasta, plan_id FROM resolver_tenant_acceso($1)',
    [subdominio],
  )
  const fila = rows[0]
  if (!fila) return null
  // pg devuelve timestamptz como Date; el `new Date` es para no depender de
  // que nadie le cambie el parser de tipos al pool.
  const accesoHasta: Date | null = fila.acceso_hasta === null ? null : new Date(fila.acceso_hasta)
  return {
    id: fila.id,
    nombre: fila.nombre,
    estado: fila.estado,
    accesoHasta,
    planId: fila.plan_id,
    acceso: accesoEfectivo({ estado: fila.estado, accesoHasta }, new Date()),
  }
}
