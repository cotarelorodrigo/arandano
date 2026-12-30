import { Encabezado } from '@/components/shell/encabezado'
import { exigirDuenio } from '@/lib/auth/sesion'
import { configuracionFiscal } from '@/lib/facturacion/configuracion'
import { entornoArca } from '@/lib/facturacion/entorno'
import { funcionesDelRequest } from '@/lib/planes/del-request'
import { CuerpoFacturacion } from './cuerpo'

// No se cachea: el estado cambia cuando Arándano acepta la delegación, que no
// pasa por ninguna action de este local.
export const dynamic = 'force-dynamic'

/**
 * Los datos fiscales del local y la delegación en ARCA (spec
 * docs/superpowers/specs/2026-11-29-facturacion-arca-design.md, decisión 5).
 *
 * Sólo el dueño: es una declaración legal, misma regla por la que /usuarios no
 * se delega. La pestaña ya se esconde para el resto, pero la URL se tipea, así
 * que la página lo exige por su cuenta — y cada action, otra vez.
 *
 * Con la facturación apagada (faltan las ARCA_* de Arándano) la página abre
 * igual y lo dice: el barrido de scripts/smoke.sh visita toda pantalla, y un
 * 500 acá sería un deploy que no promueve.
 */
export default async function Facturacion() {
  const sesion = await exigirDuenio()
  const entorno = entornoArca(process.env)
  const configuracion = entorno.habilitada ? await configuracionFiscal(sesion.tenant.id) : null
  // ARCA en el plan del local (funciones por plan, Task 5): sin él, la
  // configuración se ve en sólo lectura con el bloqueo arriba. Memoizada por
  // request, así que el layout ya pagó la consulta (y un exento no la paga).
  const funciones = await funcionesDelRequest(sesion.tenant)

  return (
    <>
      <Encabezado titulo="Facturación" subtitulo="Tus datos fiscales y la delegación en ARCA" />
      <CuerpoFacturacion
        disponible={entorno.habilitada}
        configuracion={configuracion}
        cuitDeArandano={entorno.habilitada ? entorno.cuitDeArandano : null}
        // Por el ambiente de ARCA y no por el stack: lo que cambia el trámite
        // es contra qué ARCA se habla, no en qué máquina corre la app.
        enHomologacion={entorno.habilitada && entorno.ambiente === 'test'}
        arcaEnElPlan={funciones.tiene('arca')}
        planConArca={funciones.disponibleEn('arca')}
      />
    </>
  )
}
