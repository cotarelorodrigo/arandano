import { createAgent, createMiddleware } from 'langchain'
import { tool } from '@langchain/core/tools'
import { ChatOpenAI } from '@langchain/openai'
import { z } from 'zod'
import { buscarParaElBot, type ArticuloParaElBot } from '@/lib/bot/catalogo'
import { construirPrompt } from '@/lib/bot/prompt'

/**
 * El agente que contesta. Una sola herramienta, y ésa es la decisión de diseño
 * que importa — ver el docblock de `lib/bot/catalogo.ts`.
 */

/**
 * El modelo, por OpenRouter.
 *
 * **Hoy es uno gratuito, y es transitorio** (decisión del dueño, 2026-12-14):
 * mientras el bot corre en un solo local, el costo cero vale más que la
 * calidad y la privacidad que se resignan. El candidato pago, ya evaluado, es
 * `deepseek/deepseek-v4.1-flash` (~US$0,44 por local por mes con el tope en
 * 1000); volver es cambiar esta línea, y el ruteo de abajo se ajusta solo.
 *
 * Lo que cuesta ser gratis, escrito para que nadie lo descubra en producción:
 * - **Topes de OpenRouter para toda la cuenta**, no por local: 20 pedidos por
 *   minuto y 50 por día (1000 si la cuenta compró al menos US$10 de crédito).
 *   Cada respuesta son 2 o 3 pedidos (buscar y contestar). Pasado el tope,
 *   OpenRouter da 429, `procesarMensaje` lo asienta como error y el cliente no
 *   recibe nada.
 * - **Privacidad**: los proveedores gratuitos pueden guardar y entrenar con
 *   lo que reciben. Ver `ruteoOpenRouter`.
 *
 * Nemotron 3 Ultra por Nvidia, elegido con `scripts/probar-bot.mts` contra el
 * catálogo del canario de dev (2026-12-14). Pasó todo: precio y stock
 * exactos, castellano ante una pregunta en inglés, la negativa ante código,
 * firme ante un regateo, y "en el local te lo confirman" cuando no encuentra.
 * Tarda 2 a 6 s, que en un WhatsApp no se nota. Los descartados, con su motivo:
 * - Gemma 4 31B gratis: 429 del cupo que Google AI Studio comparte entre todos
 *   los usuarios gratuitos; no contestó ni una vez.
 * - Nemotron 3.5 Lightning: 1 s y buen castellano, pero ignora reglas del
 *   prompt —le decía al cliente "probá con otra palabra"—.
 * - Muse Ember 1.1: no deja apagar el razonamiento (400).
 * - GLM 5.3 gratis: 17 % de uptime al elegir.
 *
 * Va como constante y NO como variable de entorno a propósito: un modelo
 * configurable por entorno es la forma de correr en producción uno distinto
 * del que se probó. Cambiarlo es un deploy, con `scripts/probar-bot.mts` antes.
 */
export const MODELO = 'nvidia/nemotron-3-ultra-550b-a55b:free'

/**
 * El modelo pago que contesta cuando el gratuito no puede: su cupo diario o
 * por minuto se agotó (429), su proveedor está caído, o devolvió cualquier
 * otro error. Decisión del dueño, 2026-12-14: que el bot no quede mudo por
 * ser gratis.
 *
 * DeepSeek V4.1 Flash, el que se evaluó como reemplazo de Haiku: ~US$0,44 por
 * 1000 respuestas. El techo de lo que puede costar es el tope mensual de
 * respuestas por local (`topeMensual`), que corta antes de llamar a ningún
 * modelo: aun si todo un mes cayera al pago, son centavos por local.
 *
 * Tiene su propio cliente y su propio ruteo (`crearModelo`): `'deny'` y no el
 * `'allow'` del gratuito. Con el fallback nativo de OpenRouter (`models: [...]`
 * en un solo pedido) el `provider` se aplicaría a los dos, y el pago podría
 * caer en un proveedor que retiene los mensajes.
 *
 * Requiere crédito en la cuenta de OpenRouter: sin saldo, el pago da 402 y el
 * cliente no recibe respuesta, igual que antes de que existiera el respaldo.
 */
export const MODELO_DE_RESPALDO = 'deepseek/deepseek-v4.1-flash'

/** OpenRouter habla la API de chat de OpenAI; por eso el cliente es `ChatOpenAI`
 *  apuntado acá y no un SDK propio. */
export const URL_OPENROUTER = 'https://openrouter.ai/api/v1'

/**
 * Lo que va en el cuerpo de cada pedido además de lo estándar de OpenAI: las
 * reglas de ruteo de OpenRouter, que reparte cada modelo entre varios
 * proveedores. Función de un modelo, y no constante, para que
 * `agente.test.ts` afirme las dos ramas sin red.
 *
 * - `data_collection`: `'deny'` deja sólo proveedores que no guardan ni
 *   entrenan con lo que reciben. Lo que viaja son los mensajes de los clientes
 *   de un local —texto libre, puede traer nombres y teléfonos— y el catálogo.
 *   **Con un modelo `:free` va `'allow'`**, porque sus proveedores son los que
 *   retienen: con `'deny'` OpenRouter no encontraría ninguno y el bot no
 *   contestaría nunca. Atado al sufijo y no escrito a mano para que volver a
 *   un modelo pago restablezca `'deny'` sin que nadie se acuerde.
 * - `require_parameters: true`: sólo proveedores que soportan TODO lo que se
 *   pide —herramientas, `temperature`, `reasoning`—. Sin esto, un proveedor
 *   que ignora `tools` contestaría sin buscar, que es exactamente inventar un
 *   precio.
 * - `reasoning.enabled: false`: el modelo razona si se lo deja, y lo que razona
 *   cuenta contra `TOPE_DE_SALIDA`. Con 400 tokens, un razonamiento largo deja
 *   la respuesta vacía. Buscar y redactar tres renglones no necesita pensar.
 */
export function ruteoOpenRouter(modelo: string) {
  return {
    provider: {
      data_collection: modelo.endsWith(':free') ? ('allow' as const) : ('deny' as const),
      require_parameters: true,
    },
    reasoning: { enabled: false },
  }
}

export function modeloConfigurado(): boolean {
  return Boolean(process.env.OPENROUTER_API_KEY)
}

/** Una respuesta de WhatsApp son tres renglones. El techo es para que un modelo
 *  que se entusiasma no mande un ensayo, y para que el costo no dependa de eso. */
const TOPE_DE_SALIDA = 400

/**
 * Cuántas veces puede buscar el modelo en una respuesta.
 *
 * El bucle existe para que el modelo reintente con otros términos —la
 * búsqueda es un `contains`, "funda de iphone" puede no matchear "Funda iPhone
 * 13 Pro"—, y el prompt se lo pide. Pero si lo que pide el cliente no está,
 * nada lo hace parar: el 2026-12-15, en Waffles Pro, "wsffles proteicos" contra
 * un catálogo sin waffles agotó los pasos del agente y el cliente no recibió
 * nada. El tope lo impone la herramienta, no el prompt: pasadas estas, no
 * consulta la base y le dice al modelo que conteste con lo que tiene.
 */
export const BUSQUEDAS_MAXIMAS = 3

/**
 * Cuántos pasos puede dar el bucle. Cada llamada al modelo es un paso, y cada
 * búsqueda otro.
 *
 * Diez: tres búsquedas y la respuesta son siete, y queda margen para un modelo
 * que intente una cuarta y reciba la negativa de la herramienta. Era seis
 * —dos búsquedas y la respuesta, justo—, y una tercera búsqueda alcanzaba para
 * perder la respuesta entera. Si aun así se agota, `responder` no tira el
 * error: devuelve `TRASPASO_SIN_RESOLVER`.
 */
const PASOS_MAXIMOS = 10

/** Lo que contesta el bot si el agente agota sus pasos sin llegar a una
 *  respuesta. Verdad por la coexistencia: la conversación ya está en el
 *  WhatsApp del local. */
export const TRASPASO_SIN_RESOLVER = 'No lo encontré por acá. Sigue una persona del local para ayudarte.'

/** El error de langgraph cuando el grafo agota `recursionLimit`. Por su código
 *  y no con `instanceof`: `@langchain/langgraph` no es dependencia directa. */
function agotoLosPasos(e: unknown): boolean {
  return (e as { lc_error_code?: unknown })?.lc_error_code === 'GRAPH_RECURSION_LIMIT'
}

/**
 * Techo de pared para toda la corrida. Sin esto, una llamada colgada retiene
 * memoria del proceso indefinidamente. Si se agota, `responder` no tira el
 * error: devuelve `TRASPASO_SIN_RESOLVER`, porque cortar sin contestar deja al
 * cliente hablándole a la nada (Waffles Pro, 2026-12-16).
 *
 * Sesenta y no los treinta de antes: tiene que entrar un gratuito que se
 * corta a los `TIEMPO_DEL_GRATUITO_MS` más unos 40 s del pago haciendo las
 * búsquedas y la respuesta (`agente.test.ts` lo ata). El webhook ya le
 * contestó a Kapso antes (`after()`), así que esto sólo mide cuánto espera el
 * cliente, y un traspaso al minuto es mejor que nada a los 30.
 */
export const TIMEOUT_MS = 60_000

/**
 * Cuánto se le espera al gratuito en cada llamada antes de cortarla y pasar al
 * pago.
 *
 * El respaldo entra cuando el gratuito FALLA, y un gratuito degradado no
 * siempre falla: también contesta lento. El 2026-12-16 venía de dar 503 y la
 * corrida siguiente agotó los 30 s del techo sin una respuesta. Con este tope
 * la llamada lenta se convierte en error, y el error en el pago. Veinte
 * segundos le sobran a una llamada sana (medidas: de 3 a 12 s la corrida
 * ENTERA, con dos llamadas y una búsqueda); arrancó en diez y el dueño lo
 * subió, para no mandar al pago un gratuito que sólo está algo lento. El pago no lleva tope propio: después de él no
 * hay nadie, y lo acota el techo de la corrida.
 */
export const TIEMPO_DEL_GRATUITO_MS = 20_000

/** El cliente del modelo, aparte de `responder` para que `agente.test.ts`
 *  pueda leer el cuerpo exacto que se manda (`invocationParams`) sin red. */
export function crearModelo(modelo: string = MODELO): ChatOpenAI {
  return new ChatOpenAI({
    model: modelo,
    apiKey: process.env.OPENROUTER_API_KEY,
    configuration: { baseURL: URL_OPENROUTER },
    maxTokens: TOPE_DE_SALIDA,
    // Un precio no es una oportunidad de ser creativo.
    temperature: 0,
    modelKwargs: ruteoOpenRouter(modelo),
    // LangChain reintenta 6 veces por defecto, con espera creciente. Con el
    // cupo gratuito agotado eso gasta el tope por minuto y se come el timeout
    // de la corrida antes de rendirse: el gratuito falla al primer error y
    // contesta el pago. El pago sí reintenta un par de veces, porque después
    // de él no hay nadie.
    maxRetries: modelo.endsWith(':free') ? 0 : 2,
    ...(modelo.endsWith(':free') ? { timeout: TIEMPO_DEL_GRATUITO_MS } : {}),
  })
}

/** Por qué contestó el pago: el status HTTP con el que falló el gratuito
 *  (429 = cupo), o null si el error no traía uno (red, timeout del proveedor). */
export type UsoDelRespaldo = { status: number | null }

/**
 * La lógica del respaldo, aparte del middleware para poder afirmarla sin red.
 *
 * Una corrida son 2 o 3 llamadas al modelo (buscar, contestar). Si la primera
 * cae al pago, las siguientes van directo al pago: volver a probar el gratuito
 * gastaría otro pedido del cupo y sumaría la demora de otro error.
 *
 * `cortado` es el timeout de la corrida (`TIMEOUT_MS`): si el error es que se
 * acabó el tiempo, el pago también lo encontraría vencido, así que no se
 * intenta y el error sube.
 */
export function crearRespaldo(respaldo: unknown, cortado: () => boolean) {
  let usado: UsoDelRespaldo | null = null
  return {
    usado: () => usado,
    async envolver<Q extends { model: unknown }, R>(pedido: Q, handler: (q: Q) => R | Promise<R>): Promise<R> {
      if (usado) return await handler({ ...pedido, model: respaldo })
      try {
        return await handler(pedido)
      } catch (e) {
        if (cortado()) throw e
        const status = (e as { status?: unknown }).status
        usado = { status: typeof status === 'number' ? status : null }
        return await handler({ ...pedido, model: respaldo })
      }
    },
  }
}

/** Lo que el agente contestó y los artículos que leyó para contestarlo. */
export type RespuestaDelAgente = {
  texto: string
  articulos: ArticuloParaElBot[]
  busquedas: number
  /** No null si contestó `MODELO_DE_RESPALDO`: cuesta plata, se registra. */
  respaldo: UsoDelRespaldo | null
  /** No null si el agente no llegó a una respuesta —agotó `PASOS_MAXIMOS` o
   *  el `TIMEOUT_MS`— y `texto` es `TRASPASO_SIN_RESOLVER`. */
  sinResolver: 'PASOS' | 'TIEMPO' | null
}

export type TurnoDelHistorial = { rol: 'cliente' | 'bot'; texto: string }

/**
 * Corre el agente y devuelve lo que hay que mandarle al cliente.
 *
 * `tenantId` va capturado en el closure de la herramienta y NUNCA es un
 * parámetro que el modelo pueda elegir: si lo fuera, bastaría con convencerlo de
 * pasar otro para leerle el catálogo al local de al lado. Es el mismo motivo por
 * el que la extensión de Prisma ata el tenant a la transacción en vez de
 * confiar en que cada consulta se acuerde de filtrar.
 */
export async function responder(entrada: {
  tenantId: string
  nombreLocal: string
  aQueSeDedica: string
  instrucciones: string
  historial: TurnoDelHistorial[]
  mensaje: string
}, opciones: {
  /** Sólo para los tests: el `TIMEOUT_MS` real son 45 s. */
  plazoMs?: number
} = {}): Promise<RespuestaDelAgente> {
  // Todo lo que la herramienta devolvió en esta corrida, para que
  // `lib/bot/datos.ts` coteje la respuesta contra lo que el bot de verdad leyó.
  const articulos: ArticuloParaElBot[] = []
  // Aparte de `articulos`: una búsqueda sin resultados no deja rastro ahí, y
  // "no buscó" y "buscó y no había" son dos fallas distintas.
  let busquedas = 0
  const buscarArticulos = tool(
    async ({ texto }: { texto: string }) => {
      if (busquedas >= BUSQUEDAS_MAXIMAS) {
        return (
          `Ya buscaste ${BUSQUEDAS_MAXIMAS} veces: no busques más. Contestá con lo que ` +
          'encontraste; si no encontraste nada, decí que no lo encontrás y que en el ' +
          'local te lo confirman.'
        )
      }
      busquedas++
      const encontrados = await buscarParaElBot(entrada.tenantId, texto)
      articulos.push(...encontrados)
      return JSON.stringify(encontrados)
    },
    {
      name: 'buscar_articulos',
      description:
        'Busca en el catálogo del local, que incluye tanto PRODUCTOS (lo que el ' +
        'local vende) como SERVICIOS (lo que el local cobra por hacer). Devuelve ' +
        'el nombre, el precio ya ' +
        'formateado y si hay disponibilidad. Usala ante cualquier pregunta sobre ' +
        'qué vende o qué hace el local, incluidas "¿tenés…?", "¿hacen…?" y ' +
        '"¿cuánto sale…?". Buscá con pocas palabras clave, no con la frase entera ' +
        'del cliente.',
      schema: z.object({
        texto: z
          .string()
          .min(1)
          .max(80)
          .describe('Lo que el cliente nombró: parte del nombre del artículo o su código.'),
      }),
    },
  )

  const corte = AbortSignal.timeout(opciones.plazoMs ?? TIMEOUT_MS)
  const respaldo = crearRespaldo(crearModelo(MODELO_DE_RESPALDO), () => corte.aborted)

  const agente = createAgent({
    model: crearModelo(),
    middleware: [
      createMiddleware({
        name: 'respaldoPago',
        wrapModelCall: (pedido, handler) => respaldo.envolver(pedido, handler),
      }),
    ],
    tools: [buscarArticulos],
    systemPrompt: construirPrompt({
      nombreLocal: entrada.nombreLocal,
      aQueSeDedica: entrada.aQueSeDedica,
      instrucciones: entrada.instrucciones,
    }),
  })

  let salida: Awaited<ReturnType<typeof agente.invoke>>
  try {
    salida = await agente.invoke(
      {
        messages: [
          ...entrada.historial.map((t) => ({
            role: t.rol === 'cliente' ? ('user' as const) : ('assistant' as const),
            content: t.texto,
          })),
          { role: 'user' as const, content: entrada.mensaje },
        ],
      },
      { recursionLimit: PASOS_MAXIMOS, signal: corte },
    )
  } catch (e) {
    // Por el estado de la señal y no por el tipo del error: el corte llega
    // como `TimeoutError`, como `AbortError` o envuelto, según dónde lo agarre.
    const motivo = agotoLosPasos(e) ? 'PASOS' : corte.aborted ? 'TIEMPO' : null
    if (!motivo) throw e
    return { texto: TRASPASO_SIN_RESOLVER, articulos, busquedas, respaldo: respaldo.usado(), sinResolver: motivo }
  }

  const ultimo = salida.messages.at(-1)
  const texto = typeof ultimo?.content === 'string'
    ? ultimo.content
    : (ultimo?.content ?? [])
        .map((p: unknown) =>
          typeof p === 'object' && p !== null && 'text' in p ? String((p as { text: unknown }).text) : '',
        )
        .join('')

  return { texto: texto.trim(), articulos, busquedas, respaldo: respaldo.usado(), sinResolver: null }
}
