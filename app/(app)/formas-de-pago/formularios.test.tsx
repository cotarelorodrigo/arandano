import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  CamposDePlan, CuerpoFormasDePago, TablaDePlanes, TarjetasDePlanes, SinPlanes, type FilaDePlan,
} from './formularios'
import { MEDIOS } from '@/lib/ventas/medios'

const PLAN: FilaDePlan = {
  id: '00000000-0000-4000-8000-000000000001',
  nombre: 'Crédito 3 cuotas',
  rotuloMedio: 'Crédito',
  cuotas: 3,
  porcentaje: '40',
  porcentajeMostrado: '+40%',
  orden: 3,
  ejemplo: '$ 14.000,00',
  desactivado: false,
}

/**
 * Los campos se prueban SUELTOS y no adentro del diálogo, con el mismo motivo
 * que `FilasDePermisos` en `/usuarios`: `DialogContent` (Radix) sólo se monta
 * cuando el diálogo está abierto, así que renderizar el diálogo cerrado nunca
 * vería estos campos y el test daría un falso negativo en vez de un bug real.
 */
describe('CamposDePlan', () => {
  it('el alta pide nombre, medio, cuotas y recargo', () => {
    const html = renderToStaticMarkup(<CamposDePlan pendiente={false} />)
    for (const campo of ['nombre', 'medio', 'cuotas', 'porcentaje']) {
      expect(html, `falta el campo ${campo}`).toContain(`name="${campo}"`)
    }
  })

  // El orden sale de las cuotas en el alta: un campo más para confirmar ese
  // default sería una pregunta sin respuesta interesante.
  it('el alta no pide el orden', () => {
    const html = renderToStaticMarkup(<CamposDePlan pendiente={false} />)
    expect(html).not.toContain('name="orden"')
  })

  /**
   * Los ítems del `Select` no salen en el HTML estático: Radix los monta en un
   * DocumentFragment aparte mientras el desplegable está cerrado, así que el
   * render no los ve. Lo que sí se puede fijar —y es lo que importa— es que la
   * lista salga de `lib/ventas/medios.ts` y no de cuatro `<SelectItem>`
   * escritos a mano, que es lo que se desincronizaría del enum del schema.
   */
  it('los medios que ofrece salen del catálogo, no de una lista a mano', () => {
    const fuente = readFileSync('app/(app)/formas-de-pago/formularios.tsx', 'utf8')
    expect(fuente).toContain('MEDIOS.map')
    expect(fuente).toContain('ROTULO_MEDIO[m]')
    for (const m of MEDIOS) {
      expect(fuente, `${m} escrito a mano en el JSX`).not.toContain(`value="${m}"`)
    }
  })

  /**
   * El medio NO se edita: cambiarlo dejaría las ventas viejas apuntando a un
   * plan que ya no describe cómo se cobraron. La pantalla lo muestra y explica
   * cuál es la salida, en vez de ofrecer un control que el servidor ignora.
   */
  it('la edición muestra el medio pero no lo deja cambiar', () => {
    const html = renderToStaticMarkup(<CamposDePlan plan={PLAN} pendiente={false} />)
    expect(html).toContain('Crédito')
    expect(html).not.toContain('name="medio"')
    expect(html).toContain('dale de baja')
  })

  it('la edición sí deja tocar el orden, y llega el id del plan', () => {
    const html = renderToStaticMarkup(<CamposDePlan plan={PLAN} pendiente={false} />)
    expect(html).toContain('name="orden"')
    expect(html).toContain(`value="${PLAN.id}"`)
  })

  /**
   * El campo se rellena con el porcentaje CRUDO y no con el formateado: un
   * `+40 %` no vuelve a parsear, así que guardar sin tocar nada rompería.
   */
  it('la edición rellena el recargo con el número tal como está guardado', () => {
    const html = renderToStaticMarkup(<CamposDePlan plan={PLAN} pendiente={false} />)
    expect(html).toContain('value="40"')
    expect(html).not.toContain('value="+40%"')
  })

  // El signo es la mitad del sentido del campo, y no se deduce de un rótulo
  // que dice "Cuánto recarga".
  it('dice que un número negativo es un descuento', () => {
    const html = renderToStaticMarkup(<CamposDePlan pendiente={false} />)
    expect(html).toContain('descuento')
  })

  it('con la acción en curso, los campos quedan deshabilitados', () => {
    const html = renderToStaticMarkup(<CamposDePlan pendiente={true} />)
    expect(html).toContain('disabled')
  })
})

describe('TablaDePlanes', () => {
  const render = (planes: FilaDePlan[]) =>
    renderToStaticMarkup(<TablaDePlanes planes={planes} ejemploBase="$ 10.000,00" />)

  it('muestra el porcentaje ya formateado y el ejemplo derivado', () => {
    const html = render([PLAN])
    expect(html).toContain('+40%')
    expect(html).toContain('14.000')
  })

  // Un plan dado de baja sigue en la tabla —hay que poder reactivarlo— pero
  // tiene que decir que hoy no se ofrece: si no, se lee como uno activo más.
  it('un plan dado de baja lo dice, y ofrece reactivarlo en vez de editarlo', () => {
    const html = render([{ ...PLAN, desactivado: true }])
    expect(html).toContain('Dado de baja')
    expect(html).toContain('Reactivar')
    expect(html).not.toContain('>Baja<')
  })

  it('un plan activo ofrece editarlo y darlo de baja', () => {
    const html = render([PLAN])
    expect(html).toContain('Editar')
    expect(html).toContain('Baja')
    expect(html).not.toContain('Reactivar')
  })

  // El encabezado de la columna nombra el artículo de referencia: sin eso, la
  // columna muestra un precio y no dice de qué.
  it('el encabezado del ejemplo nombra el artículo de referencia', () => {
    expect(render([PLAN])).toContain('$ 10.000,00')
  })
})

/**
 * Los planes en el teléfono, como los dibuja `Móvil / Formas de pago`
 * (`NL4Vo`): una tarjeta apilada por plan —nombre, medio y cuotas, la línea de
 * ejemplo debajo, y a la derecha el recargo con "Editar · Baja"— en vez de la
 * tabla de escritorio scrolleando de costado (entrada 22 de
 * docs/correcciones-pendientes-del-pen.md).
 */
describe('TarjetasDePlanes', () => {
  const render = (planes: FilaDePlan[]) =>
    renderToStaticMarkup(<TarjetasDePlanes planes={planes} ejemploBase="$ 10.000,00" />)

  it('cada plan dice su nombre, su medio con las cuotas y su recargo', () => {
    const html = render([PLAN])
    expect(html).toContain('Crédito 3 cuotas')
    expect(html).toContain('Crédito · 3 cuotas')
    expect(html).toContain('+40%')
  })

  it('un plan de una sola cuota dice "1 pago", no "1 cuotas"', () => {
    const html = render([{ ...PLAN, nombre: 'Efectivo', rotuloMedio: 'Efectivo', cuotas: 1 }])
    expect(html).toContain('Efectivo · 1 pago')
    expect(html).not.toContain('1 cuota')
  })

  // En el teléfono no hay columna del ejemplo: el precio derivado va debajo
  // de cada plan, con el artículo de referencia al lado para que se lea solo.
  it('el ejemplo va debajo de cada plan, desde el artículo de referencia', () => {
    expect(render([PLAN])).toContain('$ 10.000,00 → $ 14.000,00')
  })

  it('un plan activo ofrece editarlo y darlo de baja', () => {
    const html = render([PLAN])
    expect(html).toContain('Editar')
    expect(html).toContain('>Baja<')
    expect(html).not.toContain('Reactivar')
  })

  it('un plan dado de baja lo dice en su línea y ofrece reactivarlo', () => {
    const html = render([{ ...PLAN, desactivado: true }])
    expect(html).toContain('Crédito · 3 cuotas · dado de baja')
    expect(html).toContain('Reactivar')
    expect(html).not.toContain('>Baja<')
  })

  it('una tarjeta por plan, con separador entre ellas y no después de la última', () => {
    const html = render([PLAN, { ...PLAN, id: '00000000-0000-4000-8000-000000000002' }])
    expect(html.match(/<li[\s>]/g)).toHaveLength(2)
    expect(html).toMatch(/<li class="[^"]*\bborder-b\b[^"]*\blast:border-b-0\b/)
  })
})

describe('CuerpoFormasDePago', () => {
  const html = renderToStaticMarkup(<CuerpoFormasDePago planes={[PLAN]} ejemploBase="$ 10.000,00" />)

  // La tabla sigue siendo la de escritorio; en el teléfono no se monta a la
  // vista, así que ya no hay nada que scrollee de costado.
  it('la tabla queda para escritorio y las tarjetas para el teléfono', () => {
    expect(html).toMatch(/<div class="hidden lg:block"><div[^>]*><table/)
    expect(html).toMatch(/<ul class="[^"]*\blg:hidden\b/)
  })

  // "La columna de la derecha" no existe en el teléfono: la ayuda dice dónde
  // está el ejemplo en cada ancho, como lo escriben `LBShr` y `TXduc`.
  it('la ayuda del ejemplo nombra dónde está en cada ancho', () => {
    expect(html).toContain('Bajo cada plan está lo que sale un artículo de $ 10.000,00 con ese plan.')
    expect(html).toContain('La columna de la derecha muestra qué sale un artículo de $ 10.000,00 con cada plan.')
  })
})

describe('SinPlanes', () => {
  // Un local que nunca cargue un plan es un caso válido y completo, no un
  // estado a medio configurar: el vacío tiene que explicar qué está pasando.
  it('explica que sin planes todo se cobra a precio de lista', () => {
    const html = renderToStaticMarkup(<SinPlanes />)
    expect(html).toContain('precio de lista')
  })
})

/**
 * Las tres reglas de los toasts que este repo ya pagó dos veces (ABM de
 * categorías y diálogo de permisos), sobre el fuente: son de RUNTIME y ningún
 * render estático las ve. Lo que se mide es lo que hizo desaparecer los avisos
 * la primera vez.
 */
describe('los avisos por toast', () => {
  const CRUDO = readFileSync('app/(app)/formas-de-pago/formularios.tsx', 'utf8')
  // Sin comentarios: los JSDoc de este archivo NOMBRAN a `useEffect` y al
  // `<Toaster>` para explicar por qué no están, así que un `not.toContain`
  // sobre el fuente crudo fallaría por la explicación en vez de por el código.
  const FUENTE = CRUDO.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

  // Un efecto está atado al ciclo de vida del componente, y las filas se
  // desmontan con cada revalidatePath: el aviso moría antes de poder leerse.
  it('no se lanzan desde un useEffect', () => {
    expect(FUENTE).not.toContain('useEffect')
    expect(FUENTE).not.toContain('useActionState')
  })

  // Un error es accionable —dice qué corregir antes de reintentar— y uno que
  // se va solo a los cuatro segundos se lleva justamente la instrucción.
  it('los errores no se auto-descartan y los avisos de éxito sí', () => {
    expect(CRUDO).toContain('toast.error(resultado.error, { id: clave, duration: Infinity })')
    expect(CRUDO).toContain('toast.success(resultado.aviso, { id: clave })')
  })

  // Sin clave estable, sonner apila una copia por cada vez que se toca el
  // mismo control.
  it('cada toast lleva clave estable por acción y por plan', () => {
    expect(CRUDO).toContain('`plan-${plan.id}-${sufijo}`')
    expect(CRUDO).toContain('`plan-${plan.id}-edicion`')
  })

  // Que el Toaster viva sólo en el root layout no se comprueba acá: lo cubre
  // test/toaster.test.ts para TODO app/, que es el alcance correcto — un
  // segundo caso local sería una copia que se desincroniza.
})

/**
 * El agujero que este bloque existe para no repetir (Important 1 de la review
 * de esta task): las actions de esta pantalla **rechazan** todo lo que no sea
 * corregible —`forbidden()` incluido, alcanzable si un dueño le revoca
 * `PLANES_PAGO` a alguien que tiene el diálogo abierto—, y la primera versión
 * apagaba la bandera de "en curso" con un `setPendiente(false)` escrito a mano
 * DESPUÉS del `await`. Un rechazo se saltea esa línea: el diálogo quedaba con
 * todos los campos deshabilitados y el botón clavado en "Guardando…" para
 * siempre, sin un solo toast, porque `avisar` tampoco llegaba a correr.
 *
 * **Se mide sobre el FUENTE y no renderizando**, y hace falta decir por qué: la
 * garantía la da React —limpia la bandera de `useTransition` cuando la
 * transición termina, se haya resuelto o rechazado— y este harness no tiene
 * jsdom, así que no hay forma de disparar un submit y observar el estado
 * después. Lo que sí se puede fijar, y es exactamente lo que estaba roto, es
 * que la bandera NO vuelva a manejarse a mano: cualquier reintroducción del
 * patrón viejo —un `useState` para el pendiente, un `setPendiente(false)`
 * salteable, un `void` que descarta el rechazo— pone esto en rojo. Es el mismo
 * mecanismo con el que este repo fija el contrato de los archivos 'use server'
 * y el del Toaster: reglas de runtime que ningún render estático ve.
 */
describe('una acción rechazada no puede dejar la pantalla trabada', () => {
  const FUENTE = readFileSync('app/(app)/formas-de-pago/formularios.tsx', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')

  // Dos: el diálogo y las acciones de fila. Contado y no `toContain`, para que
  // uno de los dos que vuelva al patrón viejo no pase en verde gracias al otro.
  it('la bandera de "en curso" sale de useTransition, no de un useState propio', () => {
    expect(FUENTE.split('useTransition()').length - 1).toBe(2)
  })

  it('ningún pendiente se apaga a mano después de un await', () => {
    expect(FUENTE).not.toMatch(/setPendiente|setEnCurso/)
  })

  // `void accion(...)` descarta el rechazo en el acto: no llega ni al error
  // boundary ni al log. Adentro de `empezar()` React se hace cargo.
  it('ninguna acción se dispara con `void`, que tira el rechazo a la basura', () => {
    expect(FUENTE).not.toMatch(/\bvoid\s/)
  })

  // Las llamadas a una action tienen que estar TODAS adentro de la transición:
  // una que quedara afuera volvería a tener el agujero sin que los casos de
  // arriba lo noten.
  it('las llamadas a una action viven adentro de empezar()', () => {
    expect(FUENTE.split('empezar(async () => {').length - 1).toBe(2)
  })
})

// La composición de Juice (2026-12-14, `gen_uW6GRT8D061r45-1zu4qUMOg`): lo que
// se tomó, sobre los tokens.
describe('/formas-de-pago: la composición de Juice', () => {
  const cuerpo = renderToStaticMarkup(<CuerpoFormasDePago planes={[PLAN]} ejemploBase="$ 10.000,00" />)

  it('"Cómo se usa esto" lleva el mismo encabezado que "Los planes del local", en los dos anchos', () => {
    const titulos = cuerpo.match(/<h2 class="[^"]*tituloDeCard[^"]*">[^<]*<\/h2>/g)
    expect(titulos).toEqual([
      expect.stringContaining('Los planes del local'),
      expect.stringContaining('Cómo se usa esto'),
    ])
    // Ya no hay una segunda copia del título sólo para escritorio.
    expect(cuerpo.match(/Cómo se usa esto/g)).toHaveLength(1)
  })

  it('en escritorio cada ayuda va en su paño tenue; en el teléfono no', () => {
    expect(cuerpo.match(/class="flex gap-\[9px\] lg:rounded-lg lg:bg-muted[^"]*"/g)).toHaveLength(3)
  })

  it('las filas de la tabla tienen más aire (sólo se monta en escritorio)', () => {
    const tabla = renderToStaticMarkup(<TablaDePlanes planes={[PLAN]} ejemploBase="$ 10.000,00" />)
    expect(tabla.match(/<td[^>]*py-\[14px\]/g)).toHaveLength(6)
    // Las tarjetas del teléfono no cambian.
    const tarjetas = renderToStaticMarkup(<TarjetasDePlanes planes={[PLAN]} ejemploBase="$ 10.000,00" />)
    expect(tarjetas).toContain('py-[11px]')
  })

  it('el recargo no es una pastilla de color: un descuento no es un estado "ok"', () => {
    const tabla = renderToStaticMarkup(
      <TablaDePlanes planes={[PLAN, { ...PLAN, id: 'x', porcentaje: '-10', porcentajeMostrado: '-10%' }]} ejemploBase="$ 10.000,00" />,
    )
    expect(tabla).not.toContain('bg-ok-soft')
    expect(tabla).not.toContain('bg-accent')
    // Y "Baja" no va en rojo: es lógica y se deshace con "Reactivar".
    expect(tabla).not.toContain('destructive')
  })

  it('el vacío lleva el ícono en un cuadro de acento y el título con el rol de card', () => {
    const html = renderToStaticMarkup(<SinPlanes />)
    expect(html).toMatch(/class="[^"]*bg-accent[^"]*text-primary[^"]*"/)
    expect(html).toMatch(/<p class="[^"]*tituloDeCard[^"]*">Todavía no hay planes<\/p>/)
  })
})
