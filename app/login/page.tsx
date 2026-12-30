import type { Metadata } from 'next'
import { notFound, forbidden, redirect } from 'next/navigation'
import { tenantDelRequest } from '@/lib/tenant/desde-request'
import { sesionActual } from '@/lib/auth/sesion'
import { destinoConSiguiente, siguienteSeguro } from '@/lib/auth/destino'
import { funcionesDelRequest } from '@/lib/planes/del-request'
import { piezasDeOrigen } from '@/lib/auth/origen'
import { Seguimiento } from '@/components/observabilidad/seguimiento'
import { FormularioLogin } from './formulario'
import { Personaje } from '@/components/marca/personaje'
import estilos from './persiana.module.css'

export const dynamic = 'force-dynamic'

// El login no cuelga de (app), así que no hereda su noindex: lleva el propio.
export const metadata: Metadata = { robots: { index: false, follow: false } }

export default async function Login({
  searchParams,
}: {
  searchParams?: Promise<{ email?: string | string[]; siguiente?: string | string[] }>
} = {}) {
  // `email` y `siguiente` los trae el link del mail de confirmación del
  // registro público. Un parámetro repetido llega como array: se ignora.
  const params = (await searchParams) ?? {}
  const emailInicial = typeof params.email === 'string' ? params.email : ''
  const siguiente = siguienteSeguro(params.siguiente)

  const resolucion = await tenantDelRequest()

  // No hay login en el ápex: entrar es siempre entrar a un local.
  if (resolucion.tipo !== 'tenant') notFound()
  // Sólo la suspensión MANUAL cierra el login. Un local suspendido por falta de
  // pago deja entrar: el dueño tiene que poder llegar a /suscripcion, y el
  // corte por rol lo hace exigirSesion en el destino.
  if (resolucion.tenant.acceso === 'suspendido') forbidden()

  // Ya logueado, esta pantalla no tiene sentido. Directo al destino del ROL
  // (destinoAlEntrar, lib/auth/destino.ts) y no a /: / redirige al mismo
  // destino, así que pasar por ahí sería un salto de más. Es el TERCER lugar
  // que redirige al entrar —junto a / y al final del server action de
  // login—, y usa la misma función que los otros dos por el mismo motivo que
  // ellos: un literal acá adentro es la clase de defecto que el docblock de
  // destinoAlEntrar explica.
  const sesion = await sesionActual()
  if (sesion) {
    const funciones = await funcionesDelRequest(resolucion.tenant)
    redirect(destinoConSiguiente(sesion.usuario.rol, funciones.tiene('reportes'), siguiente))
  }

  // Sólo el dominio base: el pie (design/arandano.pen, nodo `y8KkFc`) muestra
  // "flor.arandano.app", sin protocolo ni puerto — es una etiqueta para leer,
  // no un link. piezasDeOrigen() y no DOMINIO_BASE crudo: es la misma fuente
  // que arma el baseURL de Better Auth, y ya vive detrás de la lista blanca de
  // protocolo que ese archivo explica.
  const { dominioBase } = await piezasDeOrigen()
  const dominio = `${resolucion.subdominio}.${dominioBase}`

  return (
    <main className="flex min-h-full flex-col lg:flex-row">
      {/* El paño. La jerarquía es la decisión: el nombre del local grande y
          "Arándano" chico arriba. Quien entra acá labura en su negocio, no en
          nuestra plataforma — el cartel es del local y la marca firma abajo.
          Tres bloques con justify-content: space-between (ver persiana.module.css):
          Marca arriba, el nombre del local + su bajada en el medio, el pie
          abajo.

          Task 11 del ciclo móvil (design/arandano.pen, frame `Móvil / Login`,
          `Kp4Eg`): en el teléfono el paño se acuesta — franja de 300px de
          alto arriba de todo (`h-[300px]`, `gap-4`, padding [26,22]) — y en
          escritorio vuelve a ser la columna de siempre (`lg:h-auto`, sin gap
          propio porque space-between ya reparte el espacio con sólo 2 hijos
          visibles, `lg:p-12`). El PIE (la URL del tenant) NO viaja acá abajo
          en el teléfono: el nodo `eY0BS` lo muda al fondo del formulario, así
          que se oculta en esta mitad (`hidden lg:flex`) y reaparece dentro de
          `FormularioLogin`, con otro color (ver el comentario de ahí) — nunca
          desaparece sin más. */}
      <section
        className={`${estilos.pano} relative flex h-[300px] flex-col gap-4 overflow-hidden p-[26px_22px] lg:h-auto lg:gap-0 lg:p-12`}
      >
        <div className={estilos.persiana} aria-hidden="true" />

        <div className="flex items-center gap-[9px]">
          <Personaje variante="oscuro" className={estilos.logo} />
          <p className={estilos.arandano}>Arándano</p>
        </div>

        <div className="flex max-w-[560px] flex-col gap-2 lg:gap-[14px]">
          {/* El testid lo consume scripts/smoke.sh (caso_tenant_resuelve) para
              verificar que el subdominio resolvió al tenant correcto. Dos cosas
              no se pueden tocar sin mover ese caso en el mismo commit: el
              atributo tiene que ser el ÚLTIMO antes de los hijos —el grep busca
              `data-testid="tenant-nombre">` pegado al nombre— y el nombre tiene
              que ser texto directo, sin un <span> en el medio. */}
          <h1 className={estilos.nombre} data-testid="tenant-nombre">
            {resolucion.tenant.nombre}
          </h1>
          <p className={estilos.bajada}>
            Ventas, stock, caja y servicio técnico del local. Entrá con tu usuario para empezar el
            día.
          </p>
        </div>

        <div className={`${estilos.pie} hidden flex-col gap-1 lg:flex`}>
          <p className={estilos.pieUrl}>{dominio}</p>
          <p className={estilos.pieNota}>Cada local entra por su propia dirección.</p>
        </div>
      </section>

      {/* Debajo del paño en el teléfono, centrado en escritorio. En el
          teléfono este envoltorio ya no centra: `FormularioLogin` pasa a
          `flex-1` para ocupar todo el alto que queda y poder empujar su
          propio pie (ver más abajo) hasta el fondo. En escritorio, el
          centrado es lo que le da al formulario el mismo eje vertical que el
          cartel. */}
      <div className="flex flex-1 px-[22px] py-6 lg:items-center lg:justify-center lg:p-12">
        <FormularioLogin dominio={dominio} emailInicial={emailInicial} siguiente={siguiente} />
      </div>
      <Seguimiento contexto={{ tenant_id: resolucion.tenant.id }} />
    </main>
  )
}
