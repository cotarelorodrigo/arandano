import { pool } from '@/lib/db'
import { configuracionMercadoPago } from '@/lib/suscripcion/configuracion'
import { funcionesDelLocal } from '@/lib/planes/funciones'
import type { HealthCheck } from './types'

const postgresCheck: HealthCheck = {
  name: 'postgres',
  timeoutMs: 2000,
  run: async () => {
    // `SELECT 1` prueba que HAY una base del otro lado, no CUÁL. Una app de
    // producción con DATABASE_URL apuntando por error al Postgres de dev
    // responde que sí, y el healthcheck la declara sana — justo el escenario
    // que este endpoint existe para atrapar, porque sin feature flags el
    // rollback automático se dispara con lo que este reporte diga.
    //
    // El nombre esperado sale del entorno (ARANDANO_DB_ESPERADA, que cada compose
    // fija junto al stack) y NO se deriva de DATABASE_URL: derivarlo de la
    // misma variable que puede estar mal no comprueba nada, siempre coincide
    // consigo misma.
    const esperada = process.env.ARANDANO_DB_ESPERADA
    if (!esperada) {
      throw new Error(
        'ARANDANO_DB_ESPERADA no está definida: el healthcheck no puede confirmar ' +
          'contra qué base está hablando, así que tampoco puede afirmar que ' +
          'esté sana. Definirla en el compose del stack.',
      )
    }

    const res = await pool.query('SELECT current_database() AS db')
    const db = res.rows[0]?.db
    if (db !== esperada) {
      throw new Error(
        `conectado a la base "${db}" pero este stack espera "${esperada}": ` +
          'DATABASE_URL apunta al Postgres equivocado',
      )
    }
    return `db=${db}`
  },
}

/**
 * Con qué rol está hablando la app.
 *
 * El check de arriba comprueba contra QUÉ BASE; éste, con QUÉ ROL. Un
 * DATABASE_URL apuntando al superusuario deja las policies de RLS
 * completamente inertes —Postgres las ignora para superusuarios y para el
 * dueño de la tabla— y no hay ningún síntoma: las queries siguen andando, sólo
 * que devuelven los datos de todos los tenants. Es exactamente la clase de
 * fallo que no se nota hasta que un cliente ve los datos de otro.
 */
const rolCheck: HealthCheck = {
  name: 'rol',
  timeoutMs: 2000,
  run: async () => {
    const res = await pool.query(`
      SELECT r.rolname                AS rol,
             r.rolsuper               AS super,
             r.rolbypassrls           AS bypassrls,
             EXISTS (
               SELECT 1 FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relowner = r.oid
             )                        AS es_dueno
        FROM pg_roles r
       WHERE r.rolname = current_user
    `)

    const fila = res.rows[0]
    if (!fila) throw new Error('no se pudo determinar el rol de conexión')

    if (fila.super) {
      throw new Error(
        `la app está conectada como "${fila.rol}", que es SUPERUSUARIO: ` +
          'Postgres ignora las policies de RLS para ese rol, así que el ' +
          'aislamiento entre tenants no está aplicando',
      )
    }
    if (fila.bypassrls) {
      throw new Error(
        `el rol "${fila.rol}" tiene BYPASSRLS: las policies no se le aplican`,
      )
    }
    if (fila.es_dueno) {
      throw new Error(
        `el rol "${fila.rol}" es DUEÑO de tablas de public: el dueño está exento ` +
          'de sus propias policies salvo con FORCE ROW LEVEL SECURITY. La app ' +
          'tiene que conectarse con arandano_app, no con arandano_owner',
      )
    }

    return `rol=${fila.rol}`
  },
}

/**
 * Un uuid que no puede ser de ningún tenant: los ids reales son v7
 * (`@default(uuid(7))`) o v4 (`gen_random_uuid()` del alta), y ninguno de los
 * dos genera este patrón de ceros.
 */
const TENANT_INEXISTENTE = '00000000-0000-4000-8000-000000000000'

/**
 * Que el aislamiento entre tenants esté APLICANDO, no sólo que una query
 * filtrada devuelva algo.
 *
 * La versión literal del bloqueante — "una query real filtrada por tenant que
 * devuelva datos" — no alcanza: una query filtrada devuelve datos igual con RLS
 * apagado, así que un check que sólo mire eso pasa exactamente en el estado que
 * existe para detectar. Por eso hay dos mitades, y la que importa es la
 * negativa: con un tenant_id inventado no se puede ver ni una fila.
 *
 * Atrapa un BYPASSRLS otorgado por error, una policy caída en una migración, y
 * la aplicación conectada con un rol exento.
 */
const tenantCheck: HealthCheck = {
  name: 'tenant',
  timeoutMs: 3000,
  run: async () => {
    const subdominio = process.env.TENANT_CANARIO_SUBDOMINIO
    if (!subdominio) {
      throw new Error(
        'TENANT_CANARIO_SUBDOMINIO no está definida: el healthcheck no tiene a qué ' +
          'tenant apuntar, así que no puede comprobar que el aislamiento aplique. ' +
          'Definirla en el compose del stack.',
      )
    }

    // Por la misma puerta que usa la aplicación, así el check también la ejercita.
    const { rows } = await pool.query('SELECT id FROM resolver_tenant($1)', [subdominio])
    const tenantId = rows[0]?.id
    if (!tenantId) {
      throw new Error(
        `el tenant canario "${subdominio}" no existe en esta base: crearlo con ` +
          '`npm run tenant:crear` antes de deployar este código',
      )
    }

    // Una conexión dedicada y no pool.query(): set_config(..., true) es local a
    // la transacción, y dos pool.query() pueden caer en clientes distintos.
    const cliente = await pool.connect()
    try {
      try {
        await cliente.query('BEGIN')

        await cliente.query(`SELECT set_config('arandano.tenant_id', $1, true)`, [tenantId])
        const propio = await cliente.query('SELECT count(*)::int AS n FROM tenants')

        // El segundo set_config pisa al primero dentro de la misma transacción.
        await cliente.query(`SELECT set_config('arandano.tenant_id', $1, true)`, [TENANT_INEXISTENTE])
        const ajeno = await cliente.query('SELECT count(*)::int AS n FROM tenants')

        await cliente.query('ROLLBACK')

        if (propio.rows[0].n !== 1) {
          throw new Error(
            `con el tenant_id del canario "${subdominio}" la base devolvió ` +
              `${propio.rows[0].n} filas de tenants y tendría que devolver 1`,
          )
        }
        if (ajeno.rows[0].n !== 0) {
          throw new Error(
            `con un tenant_id inventado la base devolvió ${ajeno.rows[0].n} filas de ` +
              'tenants: RLS no está filtrando y el aislamiento entre tenants no aplica',
          )
        }
      } catch (err) {
        // Cualquier error entre el BEGIN y el ROLLBACK de arriba (la tabla
        // ausente en una ventana de expand/contract, un rol sin SELECT, un
        // statement_timeout, un deadlock) deja al cliente en 25P02 ("current
        // transaction is aborted"). pg-pool NO hace rollback al liberar: sin
        // pasarle el error, `_queryable` sigue en true y el cliente vuelve al
        // pool de idle todavía adentro de la transacción rota. La PRÓXIMA
        // consulta de cualquiera que lo tome —incluida la corrida siguiente de
        // este mismo check, cuyo propio BEGIN fallaría igual y volvería a
        // liberar sin ROLLBACK— hereda el mismo estado. Con `max: 5` y un
        // endpoint que sondean el gate y el uptime check externo, cinco
        // sondeos envenenan el pool entero: la app queda caída para todos los
        // tenants por un healthcheck que rompió lo que monitorea.
        await cliente.query('ROLLBACK').catch(() => {})
        throw err
      }
    } finally {
      cliente.release()
    }

    return `canario=${subdominio}`
  },
}

/**
 * Que ningún local que paga esté sin forma de pagar.
 *
 * Sin credenciales de Mercado Pago el cobro falla cerrado: /suscripcion dice
 * que no está disponible y no se puede suscribir nadie. Eso es inocuo mientras
 * todos los locales sean exentos —como queda prod tras la migración—, así que
 * el deploy de este ciclo no queda atado a tener la cuenta productiva lista
 * (spec 2026-12-02, "Integración"). Pero un local con `acceso_hasta` corre
 * hacia la suspensión sin poder evitarlo, y eso sí amerita el rollback.
 *
 * Con credenciales no se pregunta nada a la base: el caso que importa ya está
 * cubierto, y es un ida y vuelta menos en cada sondeo.
 *
 * `hay_locales_con_cobro()` y no un SELECT sobre `tenants`: la app, sin GUC,
 * no ve ninguna fila (RLS), y la función devuelve un booleano y nada más.
 */
const cobroCheck: HealthCheck = {
  name: 'cobro',
  timeoutMs: 2000,
  run: async () => {
    if (configuracionMercadoPago() !== null) return 'mercadopago=configurado'

    const { rows } = await pool.query('SELECT hay_locales_con_cobro() AS hay')
    const hay = rows[0]?.hay
    // Falla cerrado ante una respuesta que no sea un booleano: un `undefined`
    // leído como "no hay" dejaría pasar justo el caso que este check atrapa.
    if (typeof hay !== 'boolean') {
      throw new Error(`hay_locales_con_cobro() devolvió ${JSON.stringify(hay)} y no un booleano`)
    }
    if (hay) {
      throw new Error(
        'hay locales que pagan y Mercado Pago no está configurado: cargar MP_ACCESS_TOKEN y MP_WEBHOOK_SECRET',
      )
    }
    return 'mercadopago=sin configurar, ningún local paga'
  },
}

/**
 * Que la consulta de funciones por plan ande para un local que NO es exento.
 *
 * El canario de stage y de prod es exento, y para un exento
 * `funcionesDelLocal` vuelve sin consultar nada: sin este check, el gate
 * entero pasaba sin ejercitar nunca el camino que usan los locales que pagan.
 * Un GRANT faltante sobre `funciones`/`funciones_de_plan`, una policy rota o
 * una carga inicial que no corrió dejarían a todo local en trial o con plan
 * sin ventas (falla cerrado) con el deploy en verde.
 *
 * Por eso se le pregunta por el canario como si estuviera en trial
 * (`accesoHasta` en el futuro, sin plan), que resuelve a PROFESIONAL. Corre
 * con el rol de la app y por `prismaParaTenant`, igual que una página: RLS
 * incluido. No toca la fila del canario — el trial es sólo el argumento.
 *
 * Lo que exige es estructural, no comercial: `ventas_stock_caja` prendido (es
 * de la base de todo plan) y un límite de usuarios que exista — un número
 * mayor que 0 o ilimitado. Un 0 es lo que da la falla cerrada cuando la fila
 * no se ve. El número exacto NO se fija acá: el dueño lo cambia con
 * `planes:funcion` sin deploy, y un check atado al 15 se pondría rojo con
 * eso — el uptime check alertaría y el próximo deploy haría rollback por un
 * cambio comercial legítimo.
 */
const planesCheck: HealthCheck = {
  name: 'planes',
  timeoutMs: 3000,
  run: async () => {
    const subdominio = process.env.TENANT_CANARIO_SUBDOMINIO
    if (!subdominio) {
      throw new Error(
        'TENANT_CANARIO_SUBDOMINIO no está definida: el healthcheck no tiene con qué ' +
          'local probar las funciones por plan. Definirla en el compose del stack.',
      )
    }
    const { rows } = await pool.query('SELECT id FROM resolver_tenant($1)', [subdominio])
    const id = rows[0]?.id
    if (!id) {
      throw new Error(`el tenant canario "${subdominio}" no existe en esta base`)
    }

    const ahora = new Date()
    const manana = new Date(ahora.getTime() + 24 * 60 * 60 * 1000)
    const funciones = await funcionesDelLocal({ id, accesoHasta: manana, planId: null }, ahora)

    if (funciones.tiene('ventas_stock_caja') !== true) {
      throw new Error(
        'un local en trial resuelve sin ventas_stock_caja: la consulta de funciones ' +
          'por plan no ve el catálogo (GRANT, policy o carga inicial) y todo local ' +
          'que no sea exento quedaría sin vender',
      )
    }
    const usuarios = funciones.limite('usuarios')
    if (usuarios !== null && !(typeof usuarios === 'number' && usuarios > 0)) {
      throw new Error(
        `un local en trial resuelve ${usuarios} usuarios: la consulta no ve el límite ` +
          'de PROFESIONAL (GRANT, policy o carga inicial) y nadie podría dar de alta un usuario',
      )
    }
    return `trial=ventas_stock_caja,usuarios=${usuarios === null ? 'ilimitado' : usuarios}`
  },
}

/**
 * La lista de checks del healthcheck.
 *
 * Sólo entra acá lo que puede FALLAR. El SHA y el uptime del proceso son
 * contexto, no señal: se reportan aparte, en `info` (ver `info.ts`).
 *
 * PENDIENTE — ver CLAUDE.md: falta el check de pg-boss, que espera a que
 * pg-boss se configure.
 */
export const checks: HealthCheck[] = [postgresCheck, rolCheck, tenantCheck, cobroCheck, planesCheck]
