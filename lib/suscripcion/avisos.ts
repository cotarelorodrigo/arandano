import type { RolUsuario } from '@/lib/auth/sesion'
import type { TenantResuelto } from '@/lib/tenant/resolver'
import { finDeGracia, graciaSilenciosa } from './acceso'
import type { PrecioPlan } from './precios'

/**
 * Los avisos de cobro que la app dibuja arriba de cada pantalla (spec
 * 2026-12-02-suscripcion-mercado-pago, *Subir un precio* y decisión 11).
 *
 * Sin copy acá: sólo QUÉ avisar y con qué datos. El texto, que cambia según el
 * rol, es de `components/suscripcion/aviso-de-cobro.tsx`.
 *
 * - **gracia**: dueño y empleado, pasados los `DIAS_DE_GRACIA_SILENCIOSA`
 *   de un local que paga (Ruling 12; un trial vencido, desde el primer día). El empleado no puede pagar, pero es quien
 *   está en el mostrador el día que el local se suspende: tiene que saberlo
 *   antes para avisarle al dueño.
 * - **suba**: sólo el dueño, y sólo la de SU plan. Un local exento no paga, así
 *   que no hay suba que anunciarle.
 * - **recorte**: sólo el dueño: lo que el plan va a dejar de incluir o va a
 *   limitar más (con los 30 días de aviso de la decisión de funciones por plan).
 * - **trial**: sólo el dueño. Llamada propia del plan (Task 8): el spec no lo
 *   pide, pero sin él un dueño en trial no tiene cómo enterarse de que existe
 *   `/suscripcion` antes de que le venza.
 */
export type Aviso =
  | { tipo: 'trial'; hasta: Date }
  /** `trialVencido`: el local nunca pagó, se le terminó la prueba. El dueño
   *  ve otro copy ("Tu prueba terminó…"): no hubo ningún pago que no entrara. */
  | { tipo: 'gracia'; suspendeEl: Date; trialVencido: boolean }
  | { tipo: 'suba'; plan: string; monto: number; desde: Date }
  /** Un recorte programado del plan del local (funciones por plan, Task 6).
   *  `rotulo` es el de la función: `{n} usuarios` para una cantidad, el
   *  nombre a secas para un interruptor. */
  | { tipo: 'recorte'; rotulo: string; valor: number | null; desde: Date }

export function avisosDeCobro(e: {
  rol: RolUsuario
  tenant: TenantResuelto
  precios: PrecioPlan[]
  /** `FuncionesDelLocal.recortes`: ya viene sin lo que una excepción del
   *  local tapa y vacío para un exento, así que acá se pasa tal cual. */
  recortes: { rotulo: string; valor: number | null; desde: Date }[]
  ahora: Date
}): Aviso[] {
  const { rol, tenant } = e
  // Exento: no paga, no hay nada que avisar.
  if (tenant.accesoHasta === null) return []

  const avisos: Aviso[] = []
  // `acceso` ya viene calculado (accesoEfectivo) y es lo que decide si la app
  // deja entrar: el aviso de gracia sale de ahí para no contradecirlo.
  // Los primeros días de gracia de un local que paga son, casi siempre, el
  // webhook del cobro que todavía no llegó (Ruling 12): ahí no se avisa nada.
  if (tenant.acceso === 'gracia' && !graciaSilenciosa(tenant, e.ahora)) {
    avisos.push({
      tipo: 'gracia',
      suspendeEl: finDeGracia(tenant.accesoHasta),
      trialVencido: tenant.estado === 'TRIAL',
    })
  }
  if (rol !== 'DUENO') return avisos

  // Un trial vencido ya está en gracia: "te quedan 0 días" no diría nada.
  if (tenant.estado === 'TRIAL' && e.ahora < tenant.accesoHasta) {
    avisos.push({ tipo: 'trial', hasta: tenant.accesoHasta })
  }
  const suPlan = e.precios.find((p) => p.planId === tenant.planId)
  if (suPlan?.proximo) {
    avisos.push({ tipo: 'suba', plan: suPlan.nombre, monto: suPlan.proximo.monto, desde: suPlan.proximo.desde })
  }
  // Un recorte a ilimitado (null) no recorta nada: es una suba, no se avisa.
  for (const r of e.recortes) {
    if (r.valor === null) continue
    avisos.push({ tipo: 'recorte', rotulo: r.rotulo, valor: r.valor, desde: r.desde })
  }
  return avisos
}

const MS_POR_DIA = 24 * 60 * 60 * 1000

/** Días de prueba que le quedan, redondeando para arriba: 3 h son "1 día". */
export function diasRestantes(hasta: Date, ahora: Date): number {
  return Math.max(1, Math.ceil((hasta.getTime() - ahora.getTime()) / MS_POR_DIA))
}
