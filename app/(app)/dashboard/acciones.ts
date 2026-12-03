'use server'

import { exigirDuenio } from '@/lib/auth/sesion'
import { funcionesDelRequest } from '@/lib/planes/del-request'
import { prismaParaTenant } from '@/lib/tenant/prisma'
import { hoyEnArgentina } from '@/lib/formato/fechas'
import { rangoValido, periodoDeRango, filtroDe } from '@/lib/dashboard/rango'
import { filaCsv } from '@/lib/formato/csv'
import { ENCABEZADO_CSV, filaDeVenta } from './csv'

/**
 * Las ventas del período elegido, como CSV — en memoria, sin librería, sin
 * endpoint nuevo y sin streaming (misma decisión ya tomada para
 * `exportarHistorialCsv` en `app/(app)/inventario/acciones.ts`): arma el
 * string entero acá y lo devuelve; `BotonDeExportar` (`./exportar.tsx`) lo
 * convierte en una descarga del lado del cliente con un `Blob` — un server
 * action no puede fijar `Content-Disposition`.
 *
 * **La única acción de esta pantalla, sola en este archivo — como en toda
 * pantalla del repo.** `ENCABEZADO_CSV`/`filaDeVenta` (`./csv.ts`) y
 * `filaCsv` (`@/lib/formato/csv`) son PUROS y viven afuera a propósito: no
 * porque no pudieran estar acá, sino porque este archivo necesita
 * `'use server'` de MÓDULO —no de función— para que
 * `test/limite-cliente-servidor.test.ts` lo trate como frontera. Ese test
 * sólo deja de seguir los imports de un archivo cuando su PRIMERA línea es
 * `'use server'`; con el directive a nivel de función (la primera versión de
 * este ciclo) el test cruzaba de largo hasta encontrar
 * `import { prismaParaTenant } from '@/lib/tenant/prisma'`, uno de los tres
 * módulos "sensibles" que un Client Component no puede alcanzar —
 * `exportar.tsx` es justo eso—. Con el directive de módulo acá, ESTE archivo
 * es la frontera, y por eso puede importar `prismaParaTenant` sin que ese
 * test lo vea: importa código que declara `'use server'` sí mismo, y ahí el
 * test se frena.
 *
 * **`exigirDuenio()` adentro, y no `exigirSesion()`**: una action es un
 * endpoint y se invoca sin pasar por la pantalla, así que necesita su propio
 * guard — y desde que `/dashboard` es sólo del dueño (2026-09-03), dejarlo en
 * `exigirSesion()` habría sido la puerta de atrás del cambio entero: un
 * empleado que no puede ABRIR el tablero se llevaría igual, en un CSV, las
 * ventas del período que el tablero resume.
 *
 * **Y no un permiso delegable**: no hay ninguno que otorgar, porque el tablero
 * no se reparte. Ver el comentario de la pestaña en `components/navegacion.tsx`
 * para el porqué; ésta es la tercera de sus tres puertas.
 *
 * `rango` es `string`, no `Rango`: cruza el límite de un server action como
 * dato serializable, y `rangoValido()` (mismo helper que usa `page.tsx`) hace
 * que un valor tipeado a mano —o una pestaña vieja con un `rango` que dejó de
 * existir— caiga al default en vez de explotar.
 *
 * **Sin techo de filas**, mismo motivo que ya dejaron escrito
 * `pagos.groupBy` y `ventasDelPeriodo` en `app/(app)/ventas/page.tsx`: el
 * sentido de exportar es llevarse TODO el período, no el recorte que entra
 * cómodo en una pantalla.
 *
 * **Y ese "sin techo" tiene un costo real, documentado y no forzado en
 * código** (review final de rama): `?rango=esteanio` en un local con mucho
 * movimiento son decenas de miles de ventas, cada una con sus pagos,
 * materializadas ENTERAS en memoria antes de convertirse en el string final
 * — adentro del mismo contenedor de 3200 MiB que sirve a todos los tenants
 * de producción (ver CLAUDE.md, "Convivencia sobre 2 vCPU"). Deliberadamente
 * SIN un cap silencioso: un CSV recortado sin decirlo miente sobre el
 * período que dice exportar, y eso es peor que uno lento o que uno que falla
 * a tiempo con un error visible. El disparador para ponerle un techo de
 * verdad (paginado, streaming a un archivo, o un job de background que arme
 * el CSV aparte) es que esto empiece a doler en la práctica —un timeout de
 * request, un local grande que tarda en serio, o un OOM real—, no un número
 * elegido de antemano sin ese dato. Hasta entonces, el límite es este
 * párrafo: escrito y conocido, no impuesto.
 */
export async function exportarVentas(rango: string): Promise<string> {
  const sesion = await exigirDuenio()
  // El CSV es parte de los reportes (funciones por plan, Task 5): sin ellos en
  // el plan la pantalla ya no dibuja el botón, pero esta acción es un endpoint.
  // Tira y no devuelve un string vacío: un CSV vacío diría "no hubo ventas",
  // que es mentira. `BotonDeExportar` ya muestra su cartel de error.
  if (!(await funcionesDelRequest(sesion.tenant)).tiene('reportes')) {
    throw new Error('Los reportes no están incluidos en tu plan.')
  }
  const periodo = periodoDeRango(rangoValido(rango), hoyEnArgentina())
  const prisma = prismaParaTenant(sesion.tenant.id)

  const ventas = await prisma.venta.findMany({
    where: filtroDe(periodo),
    orderBy: { numero: 'desc' },
    select: {
      numero: true, creadoEn: true, total: true, totalUsd: true, recargo: true, anuladaEn: true,
      cliente: { select: { nombre: true } },
      // orderBy explícito, mismo motivo que ya documenta `page.tsx` de
      // /ventas: sin esto Postgres no promete ningún orden para "Medios".
      pagos: { select: { medio: true, moneda: true, monto: true }, orderBy: { creadoEn: 'asc' } },
    },
  })

  const filas = ventas.map(filaDeVenta)
  return [ENCABEZADO_CSV, ...filas].map(filaCsv).join('\r\n')
}
