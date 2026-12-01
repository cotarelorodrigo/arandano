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
// Sólo lee.
import { Client } from 'pg'
import { mostrarCuit } from '@/lib/facturacion/cuit'
import { formatearFecha } from '@/lib/formato/mostrar'

/** El nombre del local lo escribe el dueño: sin caracteres de control, para
 *  que no pueda reescribir lo que muestra la terminal (mismo cuidado que
 *  scripts/leads.mts). */
function sinControles(v: string): string {
  return v.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '')
}

async function listar(): Promise<void> {
  const url = process.env.MIGRATE_DATABASE_URL
  if (!url) {
    throw new Error(
      'MIGRATE_DATABASE_URL no está definida: las delegaciones se leen como arandano_owner, ' +
        'porque cruzan todos los locales y el rol de la aplicación sólo ve de a uno.',
    )
  }

  const cliente = new Client({ connectionString: url })
  await cliente.connect()
  try {
    // La más vieja primero: es la que más lleva esperando.
    const { rows } = await cliente.query(
      `SELECT t.subdominio, t.nombre, c.cuit, c.delegacion_avisada_en
         FROM configuraciones_fiscales c
         JOIN tenants t ON t.id = c.tenant_id
        WHERE c.estado = 'SIN_VERIFICAR' AND c.delegacion_avisada_en IS NOT NULL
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
        'Después el local toca "Verificar" en /facturacion.',
    )
  } finally {
    await cliente.end()
  }
}

listar().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
