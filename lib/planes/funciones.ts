import type { TenantResuelto } from '@/lib/tenant/resolver'
import { prismaParaTenant } from '@/lib/tenant/prisma'

/**
 * Qué funciones tiene un local: la consulta única que miran las guardas del
 * servidor (usuarios, bot, ARCA, reportes) y las pantallas que muestran lo
 * bloqueado. docs/superpowers/specs/2026-12-03-funciones-por-plan-design.md,
 * decisión 3.
 *
 * Las claves están escritas acá además de en la tabla `funciones` porque el
 * código las nombra (`tiene('arca')`) y el compilador tiene que poder
 * rechazar una mal escrita. Que las dos listas coincidan lo asegura el test de
 * paridad de `funciones.test.ts`: una función nueva sin migración, o al revés,
 * falla en CI y no en la cara de un cliente.
 */
export const INTERRUPTORES = ['ventas_stock_caja', 'catalogo_publico', 'bot', 'reportes', 'arca'] as const
export const CANTIDADES = ['usuarios'] as const
export type Interruptor = (typeof INTERRUPTORES)[number]
export type Cantidad = (typeof CANTIDADES)[number]

export type FuncionesDelLocal = {
  /** Nombre del plan; 'Prueba' sin plan elegido, 'Exento' si no paga. Para la analítica. */
  plan: string
  tiene(f: Interruptor): boolean
  limite(f: Cantidad): number | null // null = ilimitado
  disponibleEn(f: Interruptor): string | null // nombre del plan activo más barato que la tiene
  planConMasDe(f: Cantidad, actual: number): string | null // el más barato con un límite mayor a `actual`
  recortes: { funcion: Interruptor | Cantidad; rotulo: string; valor: number | null; desde: Date }[]
}

const CLAVES = new Set<string>([...INTERRUPTORES, ...CANTIDADES])

/**
 * El orden de resolución, sin base: exento → todo; excepción → gana; plan →
 * su valor; nada → falla cerrado.
 *
 * Falla cerrado es la regla que más importa acá: si falta la fila de una
 * función, un interruptor da "no" y una cantidad da 0. Un `undefined` leído
 * como "sí" prendería ARCA o el bot a un local que no lo paga, y nadie se
 * enteraría hasta la primera factura. Por lo mismo un interruptor es "sí"
 * sólo con un 1 explícito, nunca por ser distinto de 0.
 *
 * Una excepción a NULL es "ilimitado", no "sin excepción": por eso se mira con
 * `has` y no con `??`.
 */
export function resolver(entrada: {
  exento: boolean
  valoresDelPlan: Map<string, number | null>
  excepciones: Map<string, number | null>
}): Pick<FuncionesDelLocal, 'tiene' | 'limite'> {
  const { exento, valoresDelPlan, excepciones } = entrada
  const valor = (f: string): number | null | undefined => {
    if (excepciones.has(f)) return excepciones.get(f)
    if (valoresDelPlan.has(f)) return valoresDelPlan.get(f)
    return undefined
  }
  return {
    tiene: (f) => exento || valor(f) === 1,
    limite: (f) => {
      if (exento) return null
      const v = valor(f)
      return v === undefined ? 0 : v
    },
  }
}

/** El exento no consulta nada: es MundoPCell, Waffles Pro o el canario de
 *  stage, y no tiene por qué pagar una query por request para saber que
 *  tiene todo. Congelado, con su lista de recortes: es UN objeto compartido
 *  por todos los requests de todos los exentos, y un llamador que lo tocara
 *  se lo cambiaría a todos. */
const TODO: FuncionesDelLocal = Object.freeze({
  plan: 'Exento',
  ...resolver({ exento: true, valoresDelPlan: new Map(), excepciones: new Map() }),
  disponibleEn: () => null,
  planConMasDe: () => null,
  recortes: Object.freeze([]) as unknown as FuncionesDelLocal['recortes'],
})

type ValorDePlan = { nombre: string; orden: number; valor: number | null }

/**
 * El "Disponible en <plan>" de una cantidad: el plan activo más barato cuyo
 * límite pasa de `actual`. Estrictamente mayor, porque mandar a alguien con 5
 * a un plan que también da 5 es mandarlo a pagar más por lo mismo. NULL es
 * ilimitado, así que siempre tiene más. Recibe el mapa ya ordenado del más
 * barato al más caro, el mismo que usa `disponibleEn`.
 */
export function armarPlanConMasDe(
  porPlanActivo: Map<string, ValorDePlan[]>,
): FuncionesDelLocal['planConMasDe'] {
  return (f, actual) =>
    porPlanActivo.get(f)?.find((p) => p.valor === null || p.valor > actual)?.nombre ?? null
}

/** Misma comparación que `valor_de_funcion_recorta` en la migración: NULL es
 *  ilimitado, el mayor de todos; para un interruptor, 1 → 0 es recorte. */
function recorta(anterior: number | null, nuevo: number | null): boolean {
  if (nuevo === null) return false
  if (anterior === null) return true
  return nuevo < anterior
}

type Fila = { id: string; valor: number | null; anunciadoEn: Date; vigenteDesde: Date }

/** La fila que rige: la de `vigente_desde` más reciente hasta `ahora`; a
 *  igual fecha la anunciada después, y el id para que el empate no dependa
 *  del orden de lectura. */
function laVigente(filas: Fila[], ahora: Date): Fila | undefined {
  let vigente: Fila | undefined
  for (const f of filas) {
    if (f.vigenteDesde > ahora) continue
    if (
      !vigente ||
      f.vigenteDesde > vigente.vigenteDesde ||
      (f.vigenteDesde.getTime() === vigente.vigenteDesde.getTime() &&
        (f.anunciadoEn > vigente.anunciadoEn ||
          (f.anunciadoEn.getTime() === vigente.anunciadoEn.getTime() && f.id > vigente.id)))
    ) {
      vigente = f
    }
  }
  return vigente
}

export async function funcionesDelLocal(
  tenant: Pick<TenantResuelto, 'id' | 'accesoHasta' | 'planId'>,
  ahora: Date,
): Promise<FuncionesDelLocal> {
  // Exento manda sobre todo, incluso sobre un plan_id cargado.
  if (tenant.accesoHasta === null) return TODO

  // Una sola consulta: el catálogo con las filas de TODOS los planes activos
  // (para `disponibleEn`) más el del local aunque se haya dejado de ofrecer
  // (su plan se conserva), y las excepciones vivas. Las excepciones las
  // acota a este local la policy de RLS, con la GUC que fija
  // prismaParaTenant en la misma transacción. Trae también el historial de
  // cada plan, no sólo lo vigente: Prisma no sabe pedir "la más reciente por
  // función" y son unas pocas filas por plan (una por cambio). Elegir la
  // vigente en memoria evita un segundo viaje.
  const planDelLocal = tenant.planId ? { id: tenant.planId } : { clave: 'PROFESIONAL' as const }
  const catalogo = await prismaParaTenant(tenant.id).funcion.findMany({
    select: {
      clave: true,
      rotulo: true,
      orden: true,
      valoresDePlan: {
        where: { plan: { OR: [{ activo: true }, planDelLocal] } },
        select: {
          id: true,
          valor: true,
          anunciadoEn: true,
          vigenteDesde: true,
          plan: { select: { id: true, clave: true, nombre: true, orden: true, activo: true } },
        },
      },
      excepciones: { where: { quitadaEn: null }, select: { valor: true } },
    },
    orderBy: { orden: 'asc' },
  })

  // Sin plan y no exento: trial, que prueba lo mismo que el plan más completo.
  const esDelLocal = (p: { id: string; clave: string }) =>
    tenant.planId ? p.id === tenant.planId : p.clave === 'PROFESIONAL'

  const valoresDelPlan = new Map<string, number | null>()
  const excepciones = new Map<string, number | null>()
  // Por función, el valor vigente de cada plan activo, del más barato al más caro.
  const porPlanActivo = new Map<string, ValorDePlan[]>()
  const recortes: FuncionesDelLocal['recortes'] = []
  let nombreDelPlan = 'Prueba'

  for (const funcion of catalogo) {
    if (!CLAVES.has(funcion.clave)) continue
    const excepcion = funcion.excepciones[0]
    if (excepcion) excepciones.set(funcion.clave, excepcion.valor)

    const filasPorPlan = new Map<string, { plan: (typeof funcion.valoresDePlan)[number]['plan']; filas: Fila[] }>()
    for (const fila of funcion.valoresDePlan) {
      const grupo = filasPorPlan.get(fila.plan.id) ?? { plan: fila.plan, filas: [] }
      grupo.filas.push(fila)
      filasPorPlan.set(fila.plan.id, grupo)
    }

    const activos: ValorDePlan[] = []
    for (const { plan, filas } of filasPorPlan.values()) {
      const vigente = laVigente(filas, ahora)
      if (plan.activo && vigente) activos.push({ nombre: plan.nombre, orden: plan.orden, valor: vigente.valor })
      if (!esDelLocal(plan)) continue
      if (tenant.planId) nombreDelPlan = plan.nombre
      if (vigente) valoresDelPlan.set(funcion.clave, vigente.valor)

      // Lo que viene y saca algo, para avisarle al dueño. Con una excepción
      // viva el plan no le cambia nada a este local, así que no hay qué
      // avisar. Se compara contra lo vigente hoy (falla cerrado si no hay
      // fila: 0, contra lo que nada recorta).
      if (excepcion) continue
      const hoy = vigente ? vigente.valor : 0
      for (const f of filas) {
        if (f.vigenteDesde > ahora && recorta(hoy, f.valor)) {
          recortes.push({
            funcion: funcion.clave as Interruptor | Cantidad,
            rotulo: funcion.rotulo,
            valor: f.valor,
            desde: f.vigenteDesde,
          })
        }
      }
    }
    activos.sort((a, b) => a.orden - b.orden)
    porPlanActivo.set(funcion.clave, activos)
  }

  // El catálogo vino por orden de función; a igual fecha queda ese orden
  // (sort estable).
  recortes.sort((a, b) => a.desde.getTime() - b.desde.getTime())

  return {
    plan: nombreDelPlan,
    ...resolver({ exento: false, valoresDelPlan, excepciones }),
    disponibleEn: (f) => porPlanActivo.get(f)?.find((p) => p.valor === 1)?.nombre ?? null,
    planConMasDe: armarPlanConMasDe(porPlanActivo),
    recortes,
  }
}
