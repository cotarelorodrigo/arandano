import { notFound } from 'next/navigation'
import { Encabezado } from '@/components/shell/encabezado'
import { exigirPermiso } from '@/lib/permisos/guarda'
import { botHabilitadoEn } from '@/lib/bot/habilitado'
import {
  botDelLocal,
  numerosDePruebaDelLocal,
  numerosDisponibles,
} from '@/lib/bot/administrar'
import { kapsoConfigurado } from '@/lib/bot/kapso'
import { modeloConfigurado } from '@/lib/bot/agente'
import { respuestasDelMes, sinRespuestaEnPruebaDelMes } from '@/lib/bot/limites'
import { subtituloDelModo } from '@/lib/bot/modo'
import { formatearFechaCorta } from '@/lib/formato/mostrar'
import { funcionesDelRequest } from '@/lib/planes/del-request'
import { BotonDeConexion, CuerpoBot, type NumeroOfrecido, type VistaDelBot } from './formularios'
import { log } from '@/lib/observabilidad/log'

export const dynamic = 'force-dynamic'

export default async function PantallaDelBot() {
  // La pantalla exige el permiso además de cada action: sin esto, un empleado
  // sin BOT vería la información del local y el consumo aunque no pudiera
  // tocar nada. Un DUENO lo tiene sin necesitar fila en usuario_permisos.
  const sesion = await exigirPermiso('BOT')

  // El gate del rollout, y no una segunda capa de permisos: `BOT_HABILITADO_EN`
  // decide en qué LOCALES existe el bot todavía, mientras se prueba en
  // producción con uno solo. Ocultar la pestaña no alcanza — un DUENO tiene el
  // permiso BOT sin fila en `usuario_permisos`, así que tipear /bot lo dejaría
  // entrar igual. Ver lib/bot/habilitado.ts, que también explica por qué la
  // ausencia de la variable habilita a todos.
  //
  // notFound() y no forbidden(): para ese local esta pantalla no existe. Un 403
  // anunciaría que hay algo a lo que vale la pena volver.
  if (!botHabilitadoEn(sesion.subdominio)) notFound()

  const esDuenio = sesion.usuario.rol === 'DUENO'

  // El bot en el plan del local (funciones por plan, Task 5), DESPUÉS del
  // gate del rollout: donde el bot todavía no existe, la pantalla tampoco, y
  // un "disponible en Negocio" anunciaría algo que ahí no se ofrece. Sin el
  // bot en el plan la pantalla abre igual —lo bloqueado se ve—: el bloqueo
  // arriba, lo hecho a la vista, y lo que cambia al bot apagado. Memoizada
  // por request: el layout ya pagó la consulta.
  const funciones = await funcionesDelRequest(sesion.tenant)
  const enElPlan = funciones.tiene('bot')

  const bot = await botDelLocal(sesion.tenant.id)
  const conectado = bot.phoneNumberId !== null

  /**
   * Los números que Kapso reporta, y la razón por la que esta pantalla llama a
   * un tercero al renderizar.
   *
   * Es lo que resuelve el caso de la pestaña cerrada a mitad del onboarding: el
   * dueño vuelve cuando quiera y el número lo está esperando. Y es lo que
   * permite que el redirect de Kapso NO escriba nada — sus query params son
   * texto del navegador, y un `phone_number_id` falseado conectaría el número
   * de otro comercio.
   *
   * Sólo mientras falta conectar, y envuelto para que una caída de Kapso no
   * deje la pantalla en blanco: `scripts/smoke.sh` barre esta ruta contra
   * `arandano-stage`, que no tiene credenciales, y si acá se tira una excepción
   * TODO deploy hace rollback.
   */
  let numeros: NumeroOfrecido[] = []
  // Sin el bot en el plan tampoco: no se ofrece confirmar ninguno, así que
  // preguntarle a Kapso sería una llamada de red para nada.
  if (!conectado && bot.kapsoCustomerId && enElPlan) {
    try {
      numeros = (await numerosDisponibles(sesion.tenant.id)).map((n) => ({
        phoneNumberId: n.phoneNumberId,
        numeroVisible: n.numeroVisible,
      }))
    } catch (e) {
      log.error('[bot] no se pudieron leer los números del local', { tenant_id: sesion.tenant.id }, e)
    }
  }

  // Sólo con número conectado: sin número no hay modo que elegir, y la card de
  // números de prueba no se dibuja.
  const numerosDePrueba = conectado
    ? (await numerosDePruebaDelLocal(sesion.tenant.id)).map((n) => ({
        id: n.id,
        digitos: n.digitos,
        ultimoMensajeEn: n.ultimoMensajeEn ? formatearFechaCorta(n.ultimoMensajeEn) : null,
      }))
    : []

  const vista: VistaDelBot = {
    conectado,
    numeroVisible: bot.numeroVisible,
    // Formateado en el servidor: un Date cruza al cliente, pero el formato con
    // huso de Buenos Aires vive de este lado en todo el resto del producto.
    conectadoEn: bot.conectadoEn ? formatearFechaCorta(bot.conectadoEn) : null,
    modo: bot.modo,
    numerosDePrueba,
    aQueSeDedica: bot.aQueSeDedica,
    instrucciones: bot.instrucciones,
    respuestasDelMes: conectado ? await respuestasDelMes(sesion.tenant.id) : 0,
    // Sólo en prueba: es el dato con el que el dueño decide pasar a Todos, y
    // fuera de ese modo sería una consulta por mensaje de pantalla que no se
    // muestra.
    sinRespuestaEnPrueba:
      conectado && bot.modo === 'PRUEBA' ? await sinRespuestaEnPruebaDelMes(sesion.tenant.id) : 0,
    topeMensual: bot.topeMensual,
    esDuenio,
    kapsoListo: kapsoConfigurado(),
    modeloListo: modeloConfigurado(),
    numeros,
    enElPlan,
    planConBot: enElPlan ? null : funciones.disponibleEn('bot'),
  }

  // Conectar es empezar algo, y sin el bot en el plan no se empieza: el
  // disparador no se dibuja (la acción rechaza igual).
  const ofrecerConexion = !conectado && enElPlan

  return (
    <>
      <Encabezado
        titulo="Bot de WhatsApp"
        // Sin el bot en el plan no contesta, diga lo que diga el modo
        // guardado: el webhook corta antes del modelo. "Contestando" sería
        // mentir.
        subtitulo={
          conectado
            ? `${bot.numeroVisible ?? 'Conectado'} · ${
                enElPlan ? subtituloDelModo(bot.modo) : 'No incluido en tu plan'
              }`
            : 'Sin conectar'
        }
        // Un elemento y no una función: pasarle una función como prop a un
        // Client Component es lo que Next rechaza en runtime con el build en
        // verde. Las dos copias llevan la MISMA guarda —`esDuenio` y
        // `kapsoListo`—, que es lo que verifica
        // test/permisos-en-las-dos-copias.test.ts.
        acciones={
          ofrecerConexion ? (
            <BotonDeConexion esDuenio={esDuenio} kapsoListo={vista.kapsoListo} />
          ) : undefined
        }
        controlMovil={
          ofrecerConexion ? (
            <BotonDeConexion esDuenio={esDuenio} kapsoListo={vista.kapsoListo} movil />
          ) : undefined
        }
      />
      <CuerpoBot vista={vista} />
    </>
  )
}
