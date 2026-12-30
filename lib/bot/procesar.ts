import { responder } from '@/lib/bot/agente'
import { historialDe, registrarSaliente } from '@/lib/bot/conversaciones'
import { enviarTexto } from '@/lib/bot/kapso'
import { esCastellano, TRASPASO_POR_IDIOMA } from '@/lib/bot/idioma'
import { NO_PUEDO_RESPONDER, pareceCodigo } from '@/lib/bot/tema'
import { datoInventado, TRASPASO_POR_DATO } from '@/lib/bot/datos'
import { log } from '@/lib/observabilidad/log'

/**
 * El trabajo que corre DESPUÉS del 200 del webhook, con `after()` de Next.
 *
 * Acá adentro sí hay red —dos llamadas: el modelo y Kapso—, y por eso está de
 * este lado: Kapso da diez segundos para contestar el webhook y reintenta a los
 * 10, 40 y 90 segundos si no los recibe. Contestar sincrónicamente le mandaría
 * al cliente la misma respuesta tres veces.
 *
 * EL LÍMITE CONOCIDO, escrito para que nadie lo descubra por las malas: si el
 * proceso muere entre el 200 y el final de esta función —un deploy, un OOM— el
 * mensaje queda guardado (así que el reintento de Kapso lo dedupea) y NUNCA se
 * contesta. Ése es el precio de `after()` en vez de una cola, y es exactamente
 * por lo que pg-boss está en el roadmap. No se mitiga con una columna
 * "pendiente" y un barredor que la recorra: eso ES una cola, mal hecha.
 *
 * Ninguna de las dos llamadas de red pasa por adentro de una transacción — el
 * pool tiene cinco conexiones y `lib/tenant/transaccion.ts` lo dice con todas
 * las letras.
 */
export async function procesarMensaje(entrada: {
  tenantId: string
  nombreLocal: string
  aQueSeDedica: string
  instrucciones: string
  phoneNumberId: string
  conversacionId: string
  waId: string
  texto: string
}): Promise<void> {
  let respuesta = ''
  try {
    const historial = await historialDe(entrada.tenantId, entrada.conversacionId)
    const { texto, articulos, respaldo, sinResolver } = await responder({
      tenantId: entrada.tenantId,
      nombreLocal: entrada.nombreLocal,
      aQueSeDedica: entrada.aQueSeDedica,
      instrucciones: entrada.instrucciones,
      historial,
      mensaje: entrada.texto,
    })
    respuesta = texto

    // El agente no llegó a contestar —agotó los pasos o el tiempo— y `texto`
    // ya es el traspaso. Warn: el cliente recibió algo, pero el bot no
    // resolvió. Si se repite por PASOS, es un modelo que no respeta el tope de
    // búsquedas; por TIEMPO, un proveedor lento aun con el respaldo.
    if (sinResolver) {
      log.warn('[bot] el agente no llegó a resolver: va el traspaso', {
        tenant_id: entrada.tenantId,
        conversacion_id: entrada.conversacionId,
        motivo: sinResolver,
      })
    }
    // El gratuito falló y contestó el pago (`MODELO_DE_RESPALDO`): cuesta
    // plata, así que cada vez queda en el log con el porqué (429 = cupo).
    // Info y no warn: es el respaldo haciendo su trabajo, no una falla.
    if (respaldo) {
      log.info('[bot] contestó el modelo pago: el gratuito falló', {
        tenant_id: entrada.tenantId,
        conversacion_id: entrada.conversacionId,
        status_del_gratuito: respaldo.status,
      })
    }

    if (!respuesta) {
      // El modelo no dijo nada. Callar es mejor que mandar un mensaje vacío.
      log.warn('[bot] el modelo devolvió una respuesta vacía', {
        tenant_id: entrada.tenantId,
        conversacion_id: entrada.conversacionId,
      })
      return
    }

    // Las guardas, en este orden. Tema primero: el código casi siempre trae
    // inglés, y a una pregunta de programación le corresponde la negativa, no
    // un traspaso. Datos antes que idioma: los dos terminan en un traspaso,
    // pero el motivo del log tiene que ser el que más importa. Ninguna manda
    // el texto al log: viaja a un tercero y puede traer lo del cliente.
    const contexto = { tenant_id: entrada.tenantId, conversacion_id: entrada.conversacionId }
    const inventado = datoInventado({
      respuesta,
      articulos,
      instrucciones: entrada.instrucciones,
      dichosAntes: historial.filter((t) => t.rol === 'bot').map((t) => t.texto),
    })
    if (pareceCodigo(respuesta)) {
      log.warn('[bot] respuesta frenada: parece código', contexto)
      respuesta = NO_PUEDO_RESPONDER
    } else if (inventado) {
      log.warn('[bot] respuesta frenada: dato que la herramienta no trajo', { ...contexto, dato: inventado })
      respuesta = TRASPASO_POR_DATO
    } else if (!esCastellano(respuesta)) {
      log.warn('[bot] respuesta frenada: no es castellano', contexto)
      respuesta = TRASPASO_POR_IDIOMA
    }

    const wamid = await enviarTexto({
      phoneNumberId: entrada.phoneNumberId,
      a: entrada.waId,
      texto: respuesta,
    })

    await registrarSaliente(entrada.tenantId, {
      conversacionId: entrada.conversacionId,
      texto: respuesta,
      wamid,
      error: null,
    })
  } catch (e) {
    const detalle = e instanceof Error ? e.message : String(e)
    log.error('[bot] no se pudo responder', { tenant_id: entrada.tenantId, conversacion_id: entrada.conversacionId }, e)
    // Queda asentado el intento, con su error. La fila NO cuenta contra el tope
    // mensual (ver lib/bot/limites.ts): al cliente nunca le llegó nada.
    try {
      await registrarSaliente(entrada.tenantId, {
        conversacionId: entrada.conversacionId,
        texto: respuesta,
        wamid: null,
        error: detalle.slice(0, 500),
      })
    } catch (e2) {
      log.error(
        '[bot] tampoco se pudo asentar el fallo',
        { tenant_id: entrada.tenantId, conversacion_id: entrada.conversacionId },
        e2,
      )
    }
  }
}
