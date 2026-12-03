import { authParaTenant } from '@/lib/auth/para-tenant'
import { prismaParaTenant } from '@/lib/tenant/prisma'
import { enTransaccionDeTenant, type ClienteTx } from '@/lib/tenant/transaccion'
import { ErrorDeUsuario } from './errores'

type RolUsuario = 'DUENO' | 'EMPLEADO'

export type EntradaCrearEmpleado = {
  tenantId: string
  origen: string
  nombre: string
  email: string
  clave: string
  rol: RolUsuario
  /** `funcionesDelRequest(...).limite('usuarios')`: null es ilimitado. Lo
   *  pasa quien llama, y no se lee acá, para que este módulo no dependa de
   *  cómo se resuelve el plan y los tests puedan fijarlo sin armar uno. */
  limiteDeUsuarios: number | null
}

function errorDeLimite(limite: number): ErrorDeUsuario {
  return new ErrorDeUsuario('LIMITE_DEL_PLAN', `Tu plan permite ${limite} usuarios. Para sumar más, cambiá de plan.`)
}

/**
 * Cuántos usuarios activos tiene el local (dueño incluido; los desactivados
 * no), con la fila del tenant bloqueada hasta que termine `tx`.
 *
 * El lock es lo que hace valer el límite con dos altas a la vez: sin él, bajo
 * READ COMMITTED las dos cuentan 4 de 5, las dos pasan y el local queda en 6.
 * Con él, la segunda espera a que la primera comitee y cuenta sobre lo ya
 * escrito. Se bloquea la fila del TENANT y no las de `users`: lo que se
 * cuida es un conjunto (los activos), y bloquear las filas que existen no
 * frena a una fila que todavía no existe.
 *
 * `FOR NO KEY UPDATE` y no `FOR UPDATE`: serializa igual entre dos guardas
 * (las dos piden el mismo modo, que choca consigo mismo), pero no choca con
 * el `FOR KEY SHARE` que toma cada INSERT con FK a `tenants`. Con
 * `FOR UPDATE`, mientras dure esta transacción quedaría en espera cualquier
 * alta de cualquier tabla del local —una venta, un movimiento de stock, el
 * signUpEmail de la otra alta—, y nada de eso tiene que ver con el límite.
 *
 * Que la fila vuelva se chequea: si la policy de `tenants` la escondiera (sin
 * GUC, o con la de otro local), el SELECT no bloquearía nada y el conteo
 * saldría 0 — la guarda pasaría de largo sin avisar.
 */
async function activosConElLocalBloqueado(tx: ClienteTx, tenantId: string): Promise<number> {
  const filas = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE
  `
  if (filas.length !== 1) throw new Error(`no se pudo bloquear el tenant ${tenantId} para contar sus usuarios`)
  return tx.user.count({ where: { desactivadoEn: null } })
}

/**
 * Tira `CLAVE_CORTA`/`CLAVE_LARGA` si `clave` no entra en `config`.
 *
 * Antes esta validación vivía en una constante local (`CLAVE_MINIMA = 8`) que
 * coincidía con `OPCIONES_BASE.emailAndPassword.minPasswordLength` sólo por
 * casualidad — dos números en dos archivos que nada obligaba a mantener
 * iguales. Leer `ctx.password.config` en vez de reinventar el número es lo
 * mismo que ya hace `scripts/definir-clave.mts` para el mismo problema: una
 * sola fuente de verdad, la misma que usa Better Auth para validar `signUp`.
 *
 * Importa más en `resetearClave` que acá: `ctx.password.hash` no valida nada
 * por su cuenta, así que esta llamada es la ÚNICA defensa de ese camino. Si
 * `minPasswordLength` subiera en `OPCIONES_BASE`, una constante local propia
 * se habría quedado atrás en silencio — sin test ni error de tipos que lo
 * delate — y los reseteos seguirían aceptando la clave vieja. Acá se aplica
 * en las dos funciones para que no queden dos caminos con criterios
 * distintos.
 */
function validarLargoDeClave(clave: string, config: { minPasswordLength: number; maxPasswordLength: number }): void {
  if (clave.length < config.minPasswordLength) {
    throw new ErrorDeUsuario(
      'CLAVE_CORTA',
      `la contraseña necesita al menos ${config.minPasswordLength} caracteres`,
    )
  }
  if (clave.length > config.maxPasswordLength) {
    throw new ErrorDeUsuario(
      'CLAVE_LARGA',
      `la contraseña no puede superar los ${config.maxPasswordLength} caracteres`,
    )
  }
}

/**
 * Alta de una persona con su credencial.
 *
 * Pasa por signUpEmail y no por un insert propio porque el hash tiene que
 * salir de Better Auth: es la única forma de que el algoritmo viva en un solo
 * lugar. Ese alta ya NO emite sesión — `emailAndPassword.autoSignIn: false` en
 * OPCIONES_BASE, donde está explicado el porqué largo: con el default, la
 * cookie del empleado nuevo terminaba escrita en la respuesta del DUEÑO.
 *
 * El `rol` se escribe DESPUÉS y no en el alta: está declarado con `input:false`
 * justamente para que no se pueda mandar desde afuera.
 *
 * No corre dentro de `enTransaccionDeTenant`: el paso de en medio
 * (`signUpEmail`) hace su propia escritura vía Better Auth, sobre una
 * conexión que este código no controla, así que no hay una única transacción
 * posible que lo cubra entero. Como la Task 10 shippeó un `<select>` que
 * ofrece **Dueño**, ese hueco dejó de ser teórico: un fallo entre el alta y el
 * `update` dejaría un EMPLEADO donde se pidió un DUENO, y el llamador vería
 * una excepción que sugiere que no se creó nada. La salida, mientras no haya
 * una transacción que abarque las dos escrituras, es compensar — ver el catch
 * de más abajo: si el rol no se puede escribir, la fila recién creada se
 * borra, y entonces la excepción que llega arriba dice la verdad.
 */
export async function crearEmpleado(entrada: EntradaCrearEmpleado): Promise<{ id: string }> {
  const auth = authParaTenant(entrada.tenantId, entrada.origen)
  const ctx = await auth.$context

  validarLargoDeClave(entrada.clave, ctx.password.config)

  const db = prismaParaTenant(entrada.tenantId)

  // Minúsculas SIEMPRE, y no por prolijidad: Better Auth busca por
  // `email.toLowerCase()`, y la columna es un String común con comparación
  // sensible a mayúsculas. Una fila guardada como `Juan@X.com` no la encuentra
  // nunca ni el login ni `usuario:clave`. Es el bug que la Task 6 encontró en
  // el alta de tenants; acá sería el mismo, con empleados.
  const email = entrada.email.trim().toLowerCase()

  // Primera pasada del límite, sin lock: el caso común (el local ya está en
  // el límite y el dueño prueba igual) se frena acá, antes de crear nada. La
  // que vale ante una carrera es la de más abajo, con el tenant bloqueado.
  if (entrada.limiteDeUsuarios !== null) {
    const activos = await db.user.count({ where: { desactivadoEn: null } })
    if (activos >= entrada.limiteDeUsuarios) throw errorDeLimite(entrada.limiteDeUsuarios)
  }

  // El @@unique([tenantId, email]) es la defensa real; esto sólo traduce a algo
  // legible en vez de dejar salir el error crudo. Queda una ventana entre este
  // chequeo y el signUpEmail de abajo — una carrera la puede saltear — y por
  // eso el catch de abajo también sabe reconocer el mismo duplicado.
  const yaEsta = await db.user.findFirst({ where: { email } })
  if (yaEsta) {
    throw new ErrorDeUsuario('MAIL_REPETIDO', `ya hay alguien con el mail ${email} en este local`)
  }

  // Sin try/catch alrededor: con `autoSignIn: false`, un mail duplicado ya no
  // sale por una excepción con código propio (era
  // USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL, que se traducía acá). Cualquier
  // excepción que tire este alta es "otra cosa" —Postgres caído, una policy de
  // RLS que rechaza, una validación de la librería— y sube tal cual: traducir
  // todo a MAIL_REPETIDO le mostraría al dueño "ya hay alguien con ese mail"
  // ante cualquier falla, probaría con otra dirección y chocaría con el mismo
  // veredicto falso.
  const alta = await auth.api.signUpEmail({
    body: { email, password: entrada.clave, name: entrada.nombre },
  })

  // El duplicado ahora se reconoce por acá. Con `autoSignIn: false`, un alta
  // sobre un mail que ya existe NO falla: devuelve un usuario SINTÉTICO —id
  // inventado por la librería, sin fila en ninguna tabla— para no delatar por
  // el tiempo de respuesta que la dirección ya estaba registrada
  // (sign-up.mjs, `shouldReturnGenericDuplicateResponse`). Medido contra la
  // versión instalada, ver el reporte de la review final.
  //
  // La señal es comparar el id devuelto contra la fila que hay de verdad, y no
  // la FORMA del id sintético (que hoy ni siquiera es un uuid, pero eso es un
  // detalle de qué generador usa la librería) ni el resultado de escribir
  // sobre él (un update con un id que no es uuid ni llega a "cero filas": lo
  // rechaza el driver). Este camino sólo se alcanza por la carrera contra el
  // chequeo de más arriba, así que es raro; el precio es un SELECT en el alta.
  const creado = await db.user.findFirst({ where: { email } })
  if (!creado || creado.id !== alta.user.id) {
    throw new ErrorDeUsuario('MAIL_REPETIDO', `ya hay alguien con el mail ${email} en este local`)
  }

  // El límite de verdad. El alta no puede ir en la misma transacción que el
  // conteo (signUpEmail escribe por su cuenta, ver el JSDoc), así que se
  // confirma después: con el tenant bloqueado se cuenta a todos los activos
  // —esta alta incluida, y la de cualquier otra que haya escrito ya— y si se
  // pasa, la propia se borra ahí mismo, en la misma transacción. Ante dos
  // altas con 4 de 5, la primera en tomar el lock ve 6 si la otra ya
  // insertó (y se retira) o 5 si no (y queda); la segunda cuenta sobre lo que
  // la primera dejó. En todo orden queda exactamente una.
  //
  // El borrado va ADENTRO del lock y no en el catch de compensación de más
  // abajo: borrar después de soltar el lock dejaría a la otra alta contando
  // una fila que está por irse, y se rechazarían las dos.
  //
  // El rol se escribe en la misma transacción: si eso falla, se revierte
  // todo y la compensación borra la fila igual que antes.
  const limite = entrada.limiteDeUsuarios
  // El límite que se pasó, o null si entró: así el throw de abajo no necesita
  // un cast para saber que `limite` no era null.
  let excedido: number | null
  try {
    excedido = await enTransaccionDeTenant(entrada.tenantId, async (tx) => {
      if (limite !== null && (await activosConElLocalBloqueado(tx, entrada.tenantId)) > limite) {
        await tx.user.delete({ where: { id: creado.id } })
        return limite
      }
      await tx.user.update({ where: { id: creado.id }, data: { rol: entrada.rol } })
      return null
    })
  } catch (e) {
    // Compensación, no prolijidad: la fila ya existe con el rol por default
    // (EMPLEADO), y si acá se pedía DUENO, dejarla sería peor que no haberla
    // creado — el llamador recibe una excepción que dice "no se creó nada" y
    // en la lista aparecería alguien que nadie pidió, con el rol equivocado.
    // Borrarla es seguro: recién nace, no puede tener ventas ni movimientos
    // que la referencien, y su fila de `accounts` se va con ella por el
    // onDelete: Cascade del schema. Si el borrado también falla, sube el error
    // original —que es el que describe qué pasó— y no el de la compensación.
    await db.user.delete({ where: { id: creado.id } }).catch(() => {})
    throw e
  }
  if (excedido !== null) throw errorDeLimite(excedido)

  return { id: creado.id }
}

export async function resetearClave(entrada: {
  tenantId: string
  origen: string
  usuarioId: string
  clave: string
}): Promise<void> {
  const auth = authParaTenant(entrada.tenantId, entrada.origen)
  const ctx = await auth.$context

  validarLargoDeClave(entrada.clave, ctx.password.config)

  const db = prismaParaTenant(entrada.tenantId)
  const usuario = await db.user.findUnique({ where: { id: entrada.usuarioId } })
  if (!usuario) throw new ErrorDeUsuario('NO_EXISTE', 'ese usuario no existe en este local')

  // `auth.api.setUserPassword` (lo que proponía originalmente este paso) NO
  // existe sin el plugin de admin, que este ciclo no instala — ver
  // scripts/definir-clave.mts, que resolvió este mismo problema. Se reusa acá
  // el mismo camino: `ctx.password.hash` (el único lugar que produce hashes) y
  // `ctx.internalAdapter`, el mismo objeto con el que el propio endpoint
  // /reset-password de Better Auth resuelve "la cuenta puede o no tener ya
  // fila en accounts" — actualiza si existe, crea si no.
  const hash = await ctx.password.hash(entrada.clave)

  const cuentas = await ctx.internalAdapter.findAccounts(entrada.usuarioId)
  const yaTieneCredencial = cuentas.some((cuenta) => cuenta.providerId === 'credential')
  if (yaTieneCredencial) {
    // updatePassword hace un UPDATE: sobre una fila que no existe no haría
    // nada, y la clave quedaría "reseteada" en apariencia pero sin efecto. Por
    // eso el create de abajo es la otra rama y no un upsert genérico.
    await ctx.internalAdapter.updatePassword(entrada.usuarioId, hash)
  } else {
    // Caso de un usuario que nunca tuvo credencial propia (p. ej. el dueño
    // dado de alta por crear-tenant.mts con SQL pelado, antes de correr
    // `usuario:clave` por primera vez).
    await ctx.internalAdapter.createAccount({
      userId: entrada.usuarioId,
      providerId: 'credential',
      accountId: entrada.usuarioId,
      password: hash,
    })
  }

  // Sin esto, resetearle la clave a alguien que se fue no lo saca de ningún lado.
  await db.session.deleteMany({ where: { userId: entrada.usuarioId } })
}

export async function desactivar(entrada: { tenantId: string; usuarioId: string }): Promise<void> {
  // Todo en UNA transacción: el chequeo del último dueño, la escritura de
  // `desactivadoEn` y el borrado de sesiones. Sin esto hay dos problemas
  // distintos, uno de concurrencia y uno que no depende de ella — ver los
  // comentarios de abajo en cada punto exacto donde se producían.
  await enTransaccionDeTenant(entrada.tenantId, async (tx) => {
    const usuario = await tx.user.findUnique({ where: { id: entrada.usuarioId } })
    if (!usuario) throw new ErrorDeUsuario('NO_EXISTE', 'ese usuario no existe en este local')

    if (usuario.rol === 'DUENO') {
      // Bajo READ COMMITTED (el nivel por defecto, que enTransaccionDeTenant no
      // cambia), un simple `count()` no alcanza: dos desactivaciones
      // simultáneas de dos dueños DISTINTOS leerían el mismo snapshot —2
      // activos—, las dos pasarían el `<= 1` y el local quedaría sin ninguno,
      // porque cada una actualiza una fila distinta y no hay conflicto de
      // escritura que las frene. Hace falta un lock sobre el conjunto
      // candidato: el FOR UPDATE de abajo bloquea TODAS las filas de dueños
      // activos (no sólo "los otros"), así que la segunda transacción espera a
      // que la primera termine y vuelve a leer sobre el estado ya escrito.
      //
      // Bloquear el conjunto COMPLETO —y no sólo los otros, excluyendo acá con
      // el filter de abajo en vez de en el WHERE— es lo que evita el
      // deadlock: si cada transacción excluyera su propio `usuarioId` del
      // `FOR UPDATE`, una desactivación simultánea de A y otra de B tomarían
      // el lock de la fila DEL OTRO primero (A bloquea B, B bloquea A), y
      // cuando cada una llegara al `update` de más abajo pediría el lock de
      // SU PROPIA fila —que la otra ya tiene tomado— cerrando el ciclo: un
      // deadlock (40P01) que sale como error crudo de Prisma. `ORDER BY id`
      // hace que las dos transacciones pidan los locks en el MISMO orden,
      // así que una espera a la otra en vez de cruzarse. Es el mismo recurso
      // que usa `anularVenta` (lib/ventas/anular.ts) ordenando por
      // `articuloId` antes de tomar sus locks — un orden total sirve si es el
      // MISMO en todo el motor.
      const duenosActivos = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM users
         WHERE rol = 'DUENO' AND desactivado_en IS NULL
         ORDER BY id
           FOR UPDATE
      `
      // Contra `usuario.id` —lo que devolvió el findUnique de arriba, ya
      // canonicalizado por Postgres al castear el literal— y NO contra
      // `entrada.usuarioId`: Postgres compara `uuid` normalizando mayúsculas,
      // JS no. Si `desactivar` recibiera un id en mayúsculas (la próxima
      // task arma la pantalla y ese id sale de un formulario, no de
      // Postgres), comparar contra el crudo dejaría a `otrosActivos`
      // conteniéndose a sí mismo —la fila SÍ está en minúsculas en
      // `duenosActivos`— y la guarda pasaría de largo, desactivando al
      // último dueño activo: el estado exacto que esta función existe para
      // impedir.
      const otrosActivos = duenosActivos.filter((d) => d.id !== usuario.id)
      if (otrosActivos.length === 0) {
        throw new ErrorDeUsuario(
          'ULTIMO_DUENO',
          'es el último dueño activo: dejar el local sin dueño sólo se arregla con un comando en el servidor',
        )
      }
    }

    await tx.user.update({ where: { id: entrada.usuarioId }, data: { desactivadoEn: new Date() } })

    // En la MISMA transacción que el update de arriba: si quedaran en pasos
    // separados y el borrado de sesiones fallara después de escribir
    // `desactivadoEn`, alguien quedaría desactivado con sesiones vivas. No es
    // un problema de concurrencia — es la mitad de este hallazgo que un blip
    // cualquiera (una conexión que se cae a mitad de camino) alcanza para
    // producir.
    await tx.session.deleteMany({ where: { userId: entrada.usuarioId } })
  })
}

/**
 * Volver a habilitar a alguien suma un activo igual que un alta, así que
 * choca con el mismo límite y con el mismo lock (ver
 * `activosConElLocalBloqueado`). Acá sí entra todo en una transacción: no hay
 * escritura de Better Auth en el medio.
 */
export async function reactivar(entrada: {
  tenantId: string
  usuarioId: string
  limiteDeUsuarios: number | null
}): Promise<void> {
  const limite = entrada.limiteDeUsuarios
  await enTransaccionDeTenant(entrada.tenantId, async (tx) => {
    const activos = limite === null ? null : await activosConElLocalBloqueado(tx, entrada.tenantId)

    const usuario = await tx.user.findUnique({ where: { id: entrada.usuarioId } })
    if (!usuario) throw new ErrorDeUsuario('NO_EXISTE', 'ese usuario no existe en este local')
    // Ya activo: no suma a nadie, así que no hay límite que lo frene.
    if (usuario.desactivadoEn === null) return

    if (limite !== null && activos !== null && activos >= limite) throw errorDeLimite(limite)

    await tx.user.update({ where: { id: entrada.usuarioId }, data: { desactivadoEn: null } })
  })
}
