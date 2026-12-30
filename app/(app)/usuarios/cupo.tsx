import Link from 'next/link'

/**
 * El cupo de usuarios del plan (funciones por plan, Task 4).
 *
 * Separado de page.tsx para poder rendirlo en un test: la página es un Server
 * Component que no se monta fuera de un request.
 */

/** "4 de 5 usuarios": cuentan los activos, dueño incluido. */
export function textoDelCupo(activos: number, limite: number): string {
  return `${activos} de ${limite} usuarios`
}

/**
 * Lo bloqueado se ve, no se esconde: en el límite (o por encima, si el plan
 * bajó) el dueño se entera acá, antes de llenar el alta y chocar con el
 * error. Con "Disponible en <plan>" sólo si hay un plan que dé más; si no lo
 * hay, mandarlo a /suscripcion sería mandarlo a ningún lado.
 *
 * No dice nada de desactivar a nadie: por encima del límite todos siguen
 * entrando, sólo se frena sumar gente.
 */
export function AvisoDeLimite({
  activos,
  limite,
  planConMas,
}: {
  activos: number
  limite: number
  planConMas: string | null
}) {
  if (activos < limite) return null
  return (
    // Los márgenes repiten el padding del cuerpo de la pantalla (CuerpoUsuarios):
    // el aviso va entre el encabezado y ese cuerpo, alineado con sus cards.
    <div
      role="status"
      // En escritorio, el límite a la izquierda y la salida a la derecha
      // (Juice, 2026-12-14): se lee primero qué pasa y después qué hacer.
      className="mx-[14px] mt-[14px] rounded-xl border bg-warn-soft px-[14px] py-3 text-sm text-foreground lg:mx-6 lg:mt-6 lg:flex lg:items-center lg:justify-between lg:gap-4 lg:px-[18px]"
    >
      <span>{`Tu plan permite ${limite} usuarios.`}</span>
      {planConMas ? (
        <>
          {' '}
          <Link href="/suscripcion" className="font-semibold underline underline-offset-2">
            {`Disponible en ${planConMas}`}
          </Link>
        </>
      ) : null}
    </div>
  )
}
