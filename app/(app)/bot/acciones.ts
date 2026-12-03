'use server'

import { revalidatePath } from 'next/cache'
import { notFound } from 'next/navigation'
import { exigirDuenio } from '@/lib/auth/sesion'
import { exigirPermiso } from '@/lib/permisos/guarda'
import { botHabilitadoEn } from '@/lib/bot/habilitado'
import { funcionesDelRequest } from '@/lib/planes/del-request'
import type { Sesion } from '@/lib/auth/sesion'
import { ErrorDeBot } from '@/lib/bot/errores'
import { ErrorDeKapso } from '@/lib/bot/kapso'
import {
  agregarNumeroDePrueba,
  cambiarModo,
  confirmarNumero,
  desconectar,
  generarEnlace,
  guardarInformacion,
  quitarNumeroDePrueba,
} from '@/lib/bot/administrar'

/**
 * Las acciones de `/bot`.
 *
 * **Cada una vuelve a exigir lo suyo.** Que la pantalla no se muestre no es una
 * defensa: una server action es un endpoint y se invoca sin pasar por la
 * pantalla. Y el reparto no es uniforme, a propósito — conectar y desconectar
 * son `exigirDuenio()` porque mueven la identidad de WhatsApp del local y una
 * relación con un tercero; prender, apagar y editar lo que el bot responde son
 * `exigirPermiso('BOT')` porque operan el negocio. Es la misma regla que separó
 * `PLANES_PAGO` de `ARTICULOS_EDITAR`: se delega lo que opera el negocio, no lo
 * que reparte poder.
 */

export type EstadoBot = {
  error: string | null
  aviso: string | null
  /** El enlace de onboarding, cuando la acción lo acaba de generar. */
  enlace: string | null
}

/**
 * Estas acciones reciben ARGUMENTOS TIPADOS y no `(estado, FormData)`.
 *
 * La firma de dos parámetros que usan /formas-de-pago y /usuarios existe para
 * `useActionState`, que la exige. Acá ninguna acción se dispara desde un
 * `<form action={...}>` —son todas botones y un switch, con `useTransition`—,
 * así que esa firma no compraría nada y obligaría a empaquetar un booleano en
 * un FormData para volver a leerlo como texto del otro lado.
 */

/**
 * Sólo los errores corregibles se muestran; el resto se relanza para que llegue
 * al log. Un `ErrorDeKapso` es corregible en el sentido que importa: el dueño
 * puede reintentar, y su mensaje ya viene redactado en castellano.
 */
function traducir(e: unknown): EstadoBot {
  if (e instanceof ErrorDeBot || e instanceof ErrorDeKapso) {
    return { error: e.message, aviso: null, enlace: null }
  }
  throw e
}

/**
 * El gate del rollout, en TODAS las acciones y no sólo en la pantalla.
 *
 * `BOT_HABILITADO_EN` decide en qué locales existe el bot mientras se prueba en
 * producción con uno solo (ver `lib/bot/habilitado.ts`). Esconder la pantalla no
 * alcanza, por lo mismo que dice el docblock de arriba: una server action es un
 * endpoint y se invoca sin pasar por ella.
 *
 * Va DESPUÉS del guard de sesión y no antes: el subdominio sale de la sesión ya
 * resuelta, y quien no está autenticado tiene que rebotar por eso primero.
 *
 * `notFound()` cae en el `catch`, pero `traducir` relanza todo lo que no sea un
 * error de negocio, así que llega igual — no queda disfrazado de cartel.
 */
function exigirBotHabilitado(subdominio: string): void {
  if (!botHabilitadoEn(subdominio)) notFound()
}

/**
 * El bot en el plan del local (funciones por plan, Task 5), en toda acción que
 * cambia lo que el bot hace o a quién le contesta. Sin `bot`, la pantalla ya
 * no ofrece esos controles, pero una action es un endpoint.
 *
 * Tira un `ErrorDeBot` para que `traducir` lo devuelva como el cartel de
 * cualquier otro error de la pantalla, con el plan que lo incluye.
 *
 * Va después del gate del rollout: en un local fuera de `BOT_HABILITADO_EN` la
 * pantalla no existe, y un cartel de "disponible en Negocio" anunciaría algo
 * que todavía no se ofrece ahí.
 *
 * `desconectarNumero` y `quitarNumeroDePruebaDelLocal` no lo llaman, a
 * propósito: sacar algo nunca se bloquea (Ruling 10). Un local que bajó de
 * plan tiene que poder soltar su número y vaciar su lista de prueba.
 */
async function exigirBotEnElPlan(sesion: Sesion): Promise<void> {
  const funciones = await funcionesDelRequest(sesion.tenant)
  if (funciones.tiene('bot')) return
  const plan = funciones.disponibleEn('bot')
  throw new ErrorDeBot(
    'FUERA_DEL_PLAN',
    plan
      ? `El bot de WhatsApp está disponible en el plan ${plan}.`
      : 'El bot de WhatsApp no está incluido en tu plan.',
  )
}

export async function generarEnlaceDeConexion(): Promise<EstadoBot> {
  try {
    const sesion = await exigirDuenio()
    exigirBotHabilitado(sesion.subdominio)
    await exigirBotEnElPlan(sesion)
    const url = await generarEnlace({
      tenantId: sesion.tenant.id,
      nombreLocal: sesion.tenant.nombre,
      subdominio: sesion.subdominio,
    })
    revalidatePath('/bot')
    return {
      error: null,
      aviso: 'Abrí el enlace y entrá con la cuenta de Facebook del negocio.',
      enlace: url,
    }
  } catch (e) {
    return traducir(e)
  }
}

export async function confirmarNumeroDelLocal(phoneNumberId: string): Promise<EstadoBot> {
  try {
    const sesion = await exigirDuenio()
    exigirBotHabilitado(sesion.subdominio)
    await exigirBotEnElPlan(sesion)
    await confirmarNumero({
      tenantId: sesion.tenant.id,
      subdominio: sesion.subdominio,
      phoneNumberId,
    })
    revalidatePath('/bot')
    return {
      error: null,
      aviso: 'Número conectado. Prendé el bot cuando quieras que empiece a contestar.',
      enlace: null,
    }
  } catch (e) {
    return traducir(e)
  }
}

export async function desconectarNumero(): Promise<EstadoBot> {
  try {
    const sesion = await exigirDuenio()
    exigirBotHabilitado(sesion.subdominio)
    await desconectar(sesion.tenant.id)
    revalidatePath('/bot')
    return { error: null, aviso: 'El número quedó desconectado.', enlace: null }
  } catch (e) {
    return traducir(e)
  }
}

export async function guardarInformacionDelLocal(entrada: {
  aQueSeDedica: string
  instrucciones: string
}): Promise<EstadoBot> {
  try {
    const sesion = await exigirPermiso('BOT')
    exigirBotHabilitado(sesion.subdominio)
    await exigirBotEnElPlan(sesion)
    await guardarInformacion(sesion.tenant.id, entrada)
    revalidatePath('/bot')
    return { error: null, aviso: 'Guardado.', enlace: null }
  } catch (e) {
    return traducir(e)
  }
}

const AVISO_DEL_MODO: Record<string, string> = {
  APAGADO: 'El bot dejó de contestar.',
  PRUEBA: 'El bot contesta sólo a los números de prueba.',
  TODOS: 'El bot les contesta a todos.',
}

/**
 * A quién le contesta el bot. El modo llega como string y lo valida
 * `cambiarModo`: una server action recibe lo que el navegador mande.
 *
 * La confirmación en dos toques para pasar a Todos vive en la pantalla y no
 * acá: es una defensa contra el toque de más, no una autorización, y quien
 * tiene `BOT` puede pasar a Todos llamando a la acción directo igual que
 * tocando dos veces.
 */
export async function cambiarModoDelBot(modo: string): Promise<EstadoBot> {
  try {
    const sesion = await exigirPermiso('BOT')
    exigirBotHabilitado(sesion.subdominio)
    // Apagar es sacar, y sacar nunca se bloquea (Rulings 10 y 16): un local que
    // bajó de plan con el bot contestando tiene que poder pararlo. Prenderlo,
    // en prueba o para todos, sí exige el plan.
    if (modo !== 'APAGADO') await exigirBotEnElPlan(sesion)
    await cambiarModo(sesion.tenant.id, modo)
    revalidatePath('/bot')
    return { error: null, aviso: AVISO_DEL_MODO[modo] ?? null, enlace: null }
  } catch (e) {
    return traducir(e)
  }
}

/** Con `BOT`, igual que cambiar el modo: elegir a quién le contesta el bot en
 *  prueba es la misma palanca. */
export async function agregarNumeroDePruebaDelLocal(texto: string): Promise<EstadoBot> {
  try {
    const sesion = await exigirPermiso('BOT')
    exigirBotHabilitado(sesion.subdominio)
    await exigirBotEnElPlan(sesion)
    await agregarNumeroDePrueba(sesion.tenant.id, texto)
    revalidatePath('/bot')
    return { error: null, aviso: 'Número de prueba agregado.', enlace: null }
  } catch (e) {
    return traducir(e)
  }
}

export async function quitarNumeroDePruebaDelLocal(id: string): Promise<EstadoBot> {
  try {
    const sesion = await exigirPermiso('BOT')
    exigirBotHabilitado(sesion.subdominio)
    await quitarNumeroDePrueba(sesion.tenant.id, id)
    revalidatePath('/bot')
    return { error: null, aviso: 'Número de prueba quitado.', enlace: null }
  } catch (e) {
    return traducir(e)
  }
}
