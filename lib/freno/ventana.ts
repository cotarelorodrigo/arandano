import { getIp } from 'better-auth/api'
import { OPCIONES_BASE } from '@/lib/auth/opciones'

/**
 * El mecanismo de los frenos por IP del ápex: N envíos EXITOSOS por ventana,
 * en memoria del proceso. Extraído de `lib/leads/limite.ts` cuando apareció el
 * segundo usuario (el registro público, `lib/registro/limite.ts`): dos copias
 * del mismo contador son dos lugares donde arreglar el mismo bug. Cada llamada
 * a `crearFreno` es un cubo propio, así que el formulario de la landing y el
 * registro no se gastan el cupo entre sí.
 *
 * Es hermano de `lib/auth/limite-de-intentos.ts` y no el mismo: aquél cuenta
 * logins FALLIDOS por (tenant, IP), porque los empleados de un local salen
 * todos por la misma IP pública y contar los exitosos le pondría techo a un
 * cambio de turno. Acá no hay tenant —el ápex no es de nadie— y se cuentan los
 * envíos EXITOSOS, que es lo que un bot repite.
 *
 * **En memoria del proceso.** Se resetea en cada deploy y NO sirve si algún día
 * hay dos instancias de la aplicación — que es exactamente el escenario que
 * CLAUDE.md tiene anotado como "sumar Redis es una decisión consciente, no un
 * default". Queda escrito para que ese día esto aparezca como deuda conocida y
 * no como misterio.
 */

/** Cuando el request no trae IP confiable, todos comparten bucket: el modo de
 *  falla es un formulario más restrictivo, nunca uno más abierto. */
const SIN_IP = 'sin-ip'

/** Mismo recurso que el limitador del login: las entradas vencen solas, pero
 *  una rotación de IPs deja una por IP hasta que venza. Podar cuando el Map se
 *  pasa de acá lo acota sin recorrerlo en cada envío. */
export const TOPE_ANTES_DE_PODAR = 5_000

/**
 * La IP del request, con el `getIp` de Better Auth —el mismo que usa el
 * limitador del login—, para no inventar una segunda lectura de
 * `X-Forwarded-For` (cadenas de proxies, IPv6, direcciones mapeadas) al lado
 * de la que ya existe.
 *
 * Ese `getIp` sólo resuelve un `X-Forwarded-For` de UN hop, así que esto se
 * apoya en que Caddy escriba el header entero en vez de appendearle a lo que
 * mandó el cliente: con el par en un rango de Cloudflare, la IP del visitante
 * que trae `CF-Connecting-IP`; con cualquier otro par, la IP del par. Sin lo
 * primero, todos los que entran por el mismo borde de Cloudflare compartirían
 * cupo. `test/caddyfile.test.ts` mide las dos ramas contra el `Caddyfile` real
 * y fija la condición de la que dependen —que no se declare `trusted_proxies`—,
 * con el detalle completo.
 */
export function claveDeIp(cabeceras: Headers): string {
  return getIp(cabeceras, OPCIONES_BASE) ?? SIN_IP
}

export type Freno = {
  bloqueado(clave: string, ahora?: number): boolean
  /**
   * Toma el cupo. Se llama ANTES de la operación, no después: entre el chequeo
   * y el alta hay un `await`, y Node cambia de tarea ahí, así que una ráfaga
   * paralela desde la misma IP lee todo el contador en cero y entra entera.
   * Medido en la landing: con el registro al final, veinte envíos simultáneos
   * guardaban veinte.
   *
   * Es la misma forma del contador de SKU (el comentario de
   * `Tenant.proximoSkuArticulo` en prisma/schema.prisma): reservar primero y
   * arreglar después es lo único que hace que dos caminos concurrentes no lean
   * el mismo número.
   */
  registrar(clave: string, ahora?: number): void
  /**
   * Devuelve el cupo que `registrar` tomó, cuando la operación que venía
   * después no llegó a existir. Sin esto, reservar antes cambiaría en silencio
   * qué mide el freno: pasaría a contar INTENTOS, y una caída de Postgres le
   * gastaría el cupo a una persona que no consiguió mandar nada. El cupo igual
   * estuvo tomado mientras duraba la operación, que es lo que cierra la ráfaga.
   */
  revertir(clave: string, ahora?: number): void
  /** Cuántas IPs tiene en memoria. Existe para que el test de la poda pueda
   *  mirarla; no decide nada. */
  tamanio(): number
}

export function crearFreno(opciones: { maximo: number; ventanaMs: number }): Freno {
  const { maximo, ventanaMs } = opciones
  const ventanas = new Map<string, { envios: number; venceEn: number }>()

  function podar(ahora: number): void {
    for (const [clave, ventana] of ventanas) {
      if (ventana.venceEn <= ahora) ventanas.delete(clave)
    }
  }

  return {
    bloqueado(clave, ahora = Date.now()) {
      const ventana = ventanas.get(clave)
      if (!ventana) return false
      if (ventana.venceEn <= ahora) {
        ventanas.delete(clave)
        return false
      }
      return ventana.envios >= maximo
    },

    registrar(clave, ahora = Date.now()) {
      if (ventanas.size > TOPE_ANTES_DE_PODAR) podar(ahora)
      const ventana = ventanas.get(clave)
      if (!ventana || ventana.venceEn <= ahora) {
        ventanas.set(clave, { envios: 1, venceEn: ahora + ventanaMs })
        return
      }
      ventana.envios += 1
    },

    revertir(clave, ahora = Date.now()) {
      const ventana = ventanas.get(clave)
      // Si venció mientras tanto, ya no hay nada que devolver: la ventana nueva
      // arranca en cero sola.
      if (!ventana || ventana.venceEn <= ahora) return
      if (ventana.envios > 0) ventana.envios -= 1
    },

    tamanio() {
      return ventanas.size
    },
  }
}
