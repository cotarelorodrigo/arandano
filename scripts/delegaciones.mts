// Los locales que ya delegaron la facturación en ARCA y esperan la parte de
// Arándano. Uso: `npm run delegaciones`.
//
// Por qué existe: la delegación tiene dos mitades (spec
// docs/superpowers/specs/2026-11-29-facturacion-arca-design.md, decisión 5). El
// local delega el servicio al CUIT de Arándano, y después ARÁNDANO tiene que
// aceptar esa designación y autorizar su computador fiscal, con su propia clave
// fiscal. Hasta que eso pasa el local no puede facturar, y ARCA no avisa: la
// única señal es el "Ya delegué" que el dueño toca en /facturacion. Esta lista
// es esa señal, junta.
//
// Lee como `arandano_owner` (MIGRATE_DATABASE_URL), igual que `npm run leads`:
// cruza todos los tenants, y el rol de la aplicación sólo ve de a uno por RLS.
// Sin argumentos sólo lee; con `--aceptar <subdominio> <cuit>` escribe la
// confirmación de Arándano (ver `aceptar`).
import { Client } from 'pg'
import { mostrarCuit, normalizarCuit } from '@/lib/facturacion/cuit'
import { formatearFecha } from '@/lib/formato/mostrar'

/** El nombre del local lo escribe el dueño: sin caracteres de control, para
 *  que no pueda reescribir lo que muestra la terminal (mismo cuidado que
 *  scripts/leads.mts). */
function sinControles(v: string): string {
  return v.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '')
}

function urlOwner(): string {
  const url = process.env.MIGRATE_DATABASE_URL
  if (!url) {
    throw new Error(
      'MIGRATE_DATABASE_URL no está definida: las delegaciones se leen como arandano_owner, ' +
        'porque cruzan todos los locales y el rol de la aplicación sólo ve de a uno.',
    )
  }
  return url
}

/**
 * La confirmación de Arándano: "ese CUIT es de ese local". Con un solo
 * certificado ARCA contesta por cualquier CUIT que delegue, así que la
 * verificación sola no prueba de quién es. El CUIT se pide además del
 * subdominio para que una confirmación a ciegas (el subdominio equivocado) no
 * pase: tiene que coincidir con lo que el local cargó. Un CUIT que no es el
 * cargado no toca nada.
 */
async function aceptar(subdominio: string, cuitTexto: string): Promise<void> {
  const cuit = normalizarCuit(cuitTexto)
  const cliente = new Client({ connectionString: urlOwner() })
  await cliente.connect()
  try {
    const { rowCount } = await cliente.query(
      `UPDATE configuraciones_fiscales c
          SET delegacion_aceptada_en = now()
         FROM tenants t
        WHERE t.id = c.tenant_id AND t.subdominio = $1 AND c.cuit = $2`,
      [subdominio, cuit],
    )
    if (rowCount === 0) {
      console.error('Ese local no tiene cargado ese CUIT.')
      process.exit(1)
    }
    console.log(`Confirmado: ${sinControles(subdominio)} · ${mostrarCuit(cuit)}. Ahora el local toca "Verificar".`)
  } finally {
    await cliente.end()
  }
}

async function listar(): Promise<void> {
  const cliente = new Client({ connectionString: urlOwner() })
  await cliente.connect()
  try {
    // La más vieja primero: es la que más lleva esperando.
    const { rows } = await cliente.query(
      `SELECT t.subdominio, t.nombre, c.cuit, c.delegacion_avisada_en
         FROM configuraciones_fiscales c
         JOIN tenants t ON t.id = c.tenant_id
        WHERE c.delegacion_aceptada_en IS NULL AND c.delegacion_avisada_en IS NOT NULL
        ORDER BY c.delegacion_avisada_en ASC`,
    )

    if (rows.length === 0) {
      console.log('Ningún local espera la delegación.')
    } else {
      for (const r of rows) {
        console.log(
          [
            formatearFecha(new Date(r.delegacion_avisada_en)),
            sinControles(r.subdominio),
            sinControles(r.nombre),
            mostrarCuit(r.cuit),
          ].join('  '),
        )
      }
      console.log(`\n${rows.length} local(es) esperando.`)
    }

    console.log(
      '\nLa parte de Arándano, por cada uno, con clave fiscal: Administrador de Relaciones → ' +
        'aceptar la designación → autorizar el computador fiscal para Facturación Electrónica. ' +
        'Después: npm run delegaciones -- --aceptar <subdominio> <cuit>, y el local toca "Verificar".',
    )
  } finally {
    await cliente.end()
  }
}

const args = process.argv.slice(2)
const tarea =
  args[0] === '--aceptar'
    ? args.length === 3
      ? aceptar(args[1], args[2])
      : Promise.reject(new Error('Uso: npm run delegaciones -- --aceptar <subdominio> <cuit>'))
    : listar()

tarea.catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
