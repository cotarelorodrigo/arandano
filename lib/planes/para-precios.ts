import { prisma } from '@/lib/db'
import type { ClavePlan } from '@/generated/prisma/enums'
import { esProxima, type LineaDePlan } from './proximamente'

/**
 * Lo que la página de precios lista bajo cada plan, leído del catálogo
 * (`funciones` + `funciones_de_plan`) y no escrito a mano: la tarjeta y lo que
 * el servidor hace cumplir salen de la misma fila, así que no pueden decir
 * cosas distintas (spec 2026-12-03-funciones-por-plan, decisión 8).
 *
 * LA ESCALERA ES ACUMULATIVA. Cada plan lista, en este orden:
 *   1. sus cantidades ("5 usuarios");
 *   2. "Todo lo del <plan anterior>", desde el segundo plan activo por `orden`,
 *      siempre que tenga todos los interruptores que el anterior tiene;
 *   3. los interruptores que el plan anterior no tenía (o todos los suyos, si
 *      el 2 no se cumple: la escalera se cortó y no se puede apoyar en ella).
 * Cada grupo va por `funciones.orden`. Repetir en un plan lo que el de abajo ya
 * da es el lugar donde las listas se desincronizan al mover algo de escalón.
 *
 * LO QUE TODAVÍA NO SE PUEDE USAR (`./proximamente`) va marcado y se lista en
 * CADA plan que lo tiene, aunque el anterior también lo tenga: escondido adentro
 * de "Todo lo del Negocio", Profesional lo daría por disponible.
 *
 * Una cantidad en 0 no se lista ("0 usuarios" no le dice nada a nadie), y un
 * interruptor en 0 tampoco: lo que no se da no se anuncia.
 *
 * ILIMITADO (valor NULL): el rótulo de una cantidad es una plantilla con `{n}`
 * ("{n} usuarios"). Sin número queda "<rótulo sin {n}> ilimitados", con la
 * primera letra en mayúscula: "Usuarios ilimitados". El plural masculino sale
 * bien con las cantidades que hay hoy; una cantidad con rótulo femenino pide
 * revisar esta frase.
 *
 * VIGENTE = `vigente_desde <= ahora`, la de `vigente_desde` más reciente. Un
 * recorte anunciado para dentro de 30 días no toca la página hasta su fecha.
 *
 * Las tablas son globales (sin RLS), así que van por el cliente base, como
 * `preciosDePlanes`.
 */

type Valores = Map<string, number | null>

function rotuloDeCantidad(rotulo: string, valor: number | null): string {
  if (valor !== null) return rotulo.replace('{n}', String(valor))
  const sinNumero = rotulo.replace('{n}', '').trim()
  return `${sinNumero.charAt(0).toUpperCase()}${sinNumero.slice(1)} ilimitados`
}

export async function incluyeDePlanes(ahora: Date): Promise<Partial<Record<ClavePlan, LineaDePlan[]>>> {
  const [planes, funciones, filas] = await Promise.all([
    prisma.planComercial.findMany({
      where: { activo: true },
      orderBy: { orden: 'asc' },
      select: { id: true, clave: true, nombre: true },
    }),
    prisma.funcion.findMany({ orderBy: { orden: 'asc' } }),
    prisma.funcionDePlan.findMany({
      where: { vigenteDesde: { lte: ahora } },
      orderBy: [{ vigenteDesde: 'desc' }, { anunciadoEn: 'desc' }, { id: 'desc' }],
      select: { planId: true, funcion: true, valor: true },
    }),
  ])

  // La primera fila de cada (plan, función) es la vigente, por el orden de arriba.
  const vigentes = new Map<string, Valores>()
  for (const fila of filas) {
    const delPlan = vigentes.get(fila.planId) ?? new Map()
    if (!delPlan.has(fila.funcion)) delPlan.set(fila.funcion, fila.valor)
    vigentes.set(fila.planId, delPlan)
  }

  const resultado: Partial<Record<ClavePlan, LineaDePlan[]>> = {}
  let anterior: { nombre: string; valores: Valores } | null = null
  for (const plan of planes) {
    const valores = vigentes.get(plan.id) ?? new Map()
    const lineas: LineaDePlan[] = []
    const disponible = (texto: string) => lineas.push({ texto, proximamente: false })
    for (const f of funciones) {
      if (f.tipo !== 'CANTIDAD' || !valores.has(f.clave)) continue
      const valor = valores.get(f.clave) ?? null
      if (valor !== 0) disponible(rotuloDeCantidad(f.rotulo, valor))
    }
    // "Todo lo del <anterior>" sólo si es verdad: que este plan tenga prendido
    // cada interruptor que el anterior tiene. Si no (un recorte que dejó a
    // Profesional sin algo que Negocio da), la línea mentiría, así que se
    // listan todos los interruptores propios, sin apoyarse en el anterior.
    const prendidos = (v: Valores) =>
      funciones.filter((f) => f.tipo === 'INTERRUPTOR' && v.get(f.clave) === 1).map((f) => f.clave)
    const acumula = anterior !== null && prendidos(anterior.valores).every((clave) => valores.get(clave) === 1)
    if (anterior && acumula) disponible(`Todo lo del ${anterior.nombre}`)
    for (const f of funciones) {
      if (f.tipo !== 'INTERRUPTOR' || valores.get(f.clave) !== 1) continue
      const proximamente = esProxima(f.clave)
      if (!proximamente && acumula && anterior?.valores.get(f.clave) === 1) continue
      lineas.push({ texto: f.rotulo, proximamente })
    }
    resultado[plan.clave] = lineas
    anterior = { nombre: plan.nombre, valores }
  }
  return resultado
}
