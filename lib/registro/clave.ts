import { betterAuth } from 'better-auth'
import { OPCIONES_BASE } from '@/lib/auth/opciones'

/**
 * El hasher de claves de Better Auth, para un negocio que todavía no existe.
 *
 * La regla del ciclo (y de `scripts/definir-clave.mts`) es que el hash lo
 * produce Better Auth con `ctx.password.hash` y nunca código nuestro, para que
 * el algoritmo quede decidido en un solo lugar. Pero `authParaTenant` necesita
 * un tenant, y acá no hay ninguno: el negocio nace recién al confirmar.
 *
 * Por eso una instancia propia, armada SÓLO con `emailAndPassword` de
 * `OPCIONES_BASE`: `ctx.password` (hash, verify y los largos mínimo y máximo)
 * sale entero de esa sección (better-auth, context/create-context.mjs), así que
 * es el mismo hasher que el de cada local — si algún día se configura otro, se
 * configura en OPCIONES_BASE y llega a los dos. El test de lib/registro/ lo
 * ata: la clave hasheada acá entra por `signInEmail` del local recién creado.
 *
 * Sin `database` (Better Auth cae a un adapter en memoria que esta instancia
 * nunca usa: no se llama a ningún endpoint) y sin el resto de OPCIONES_BASE a
 * propósito: el `generateId: false` de ahí, con el adapter en memoria, hace
 * que Better Auth loguee un error de configuración al construirla. El
 * `baseURL` está para que no avise que falta; no se usa para nada.
 */
function construir() {
  return betterAuth({
    emailAndPassword: OPCIONES_BASE.emailAndPassword,
    secret: process.env.BETTER_AUTH_SECRET,
    baseURL: 'http://registro.invalid',
  })
}

let instancia: ReturnType<typeof construir> | null = null

async function contexto() {
  instancia ??= construir()
  return instancia.$context
}

/** Los largos que Better Auth hace cumplir, para validar antes de hashear. */
export async function largosDeClave(): Promise<{ minimo: number; maximo: number }> {
  const { minPasswordLength, maxPasswordLength } = (await contexto()).password.config
  return { minimo: minPasswordLength, maximo: maxPasswordLength }
}

/**
 * `ctx.password.hash` no valida el largo —lo hacen los endpoints antes de
 * llamarlo—, así que quien llama valida con `largosDeClave()` primero (como
 * definir-clave.mts).
 */
export async function hashearClave(clave: string): Promise<string> {
  return (await contexto()).password.hash(clave)
}
