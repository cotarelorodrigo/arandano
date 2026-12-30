import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { destinoAlEntrar, destinoConSiguiente, siguienteSeguro } from './destino'

describe('cada rol abre donde trabaja', () => {
  it('el dueño abre en el tablero', () => {
    expect(destinoAlEntrar('DUENO', true)).toBe('/dashboard')
  })

  it('el empleado abre en el mostrador', () => {
    expect(destinoAlEntrar('EMPLEADO', true)).toBe('/vender')
    expect(destinoAlEntrar('EMPLEADO', false)).toBe('/vender')
  })

  // Sin `reportes` el tablero es una pantalla con candado: el bloqueo se ve
  // (decisión 4 del spec de funciones por plan) pero no es donde se abre.
  it('el dueño sin reportes en su plan abre en el mostrador', () => {
    expect(destinoAlEntrar('DUENO', false)).toBe('/vender')
  })
})

/**
 * Los TRES lugares que redirigen al entrar, atados a `destinoAlEntrar` en vez
 * de a un literal cada uno — mismo modo de falla que
 * `test/permisos-en-las-dos-copias.test.ts` (el merge del ciclo móvil dejó una
 * de las dos copias de "Anular orden" atada al permiso viejo con el gate en
 * verde), y misma forma de cubrirlo: contar en las DOS direcciones. Con la
 * función, los tres archivos la importan; sin ella, ninguno lleva un
 * `redirect(` a un path literal suelto. Un `not.toContain` solo no
 * alcanzaría: pasaría igual si alguno de los tres quedó bien y los otros no.
 *
 * Dos capas de fuga que este archivo tiene su propia historia con:
 *
 * 1. Un literal repetido, pero con OTRAS comillas o entre variables
 *    (`redirect("/vender")`, un template literal, o `const d = '/vender';
 *    redirect(d)`) — un `toContain` de un string con comillas simples fijas no
 *    detecta ninguno de los tres. Por eso el chequeo de abajo es una regex
 *    contra `redirect(` seguido de CUALQUIER apertura de string.
 * 2. `destinoAlEntrar('DUENO')` a mano en un call site — importa la función,
 *    no contiene ningún `redirect('/…')` literal, y sin embargo manda a todos
 *    al tablero, dueños y empleados por igual. El primer round de esta task
 *    verificaba que la función se usara, pero no qué se le pasaba: este
 *    archivo llegó a existir con exactamente ese agujero. Por eso el segundo
 *    caso de abajo exige que el argumento venga de `.rol` (una sesión de
 *    verdad) y no sea un string entre comillas.
 */
describe('el destino se deriva en UNA función, no en literales repetidos', () => {
  const HOME = readFileSync('app/page.tsx', 'utf8')
  const LOGIN_ACCION = readFileSync('app/login/acciones.ts', 'utf8')
  const LOGIN_PAGINA = readFileSync('app/login/page.tsx', 'utf8')

  const FUENTES = {
    'app/page.tsx': HOME,
    'app/login/acciones.ts': LOGIN_ACCION,
    'app/login/page.tsx': LOGIN_PAGINA,
  } as const

  // Los dos archivos de login llaman a `destinoConSiguiente`, que delega en
  // `destinoAlEntrar` y suma el `siguiente` del registro; el `/` sigue con la
  // función base. Mismo contrato en los tres: la regla vive en destino.ts.
  const LLAMADA = /destino(?:AlEntrar|ConSiguiente)\(([^)]*)\)/g
  const IMPORTA = /import \{[^}]*\bdestino(?:AlEntrar|ConSiguiente)\b[^}]*\} from '@\/lib\/auth\/destino'/

  it('los tres archivos importan la función de destino (destinoAlEntrar o destinoConSiguiente)', () => {
    for (const [nombre, fuente] of Object.entries(FUENTES)) {
      expect(fuente, nombre).toMatch(IMPORTA)
    }
  })

  // Todo `redirect(` de los tres archivos envuelve una función de destino:
  // `redirect(siguiente)` pasaría los otros chequeos y sería un open redirect.
  it('todo redirect( envuelve destinoAlEntrar( o destinoConSiguiente(', () => {
    for (const [nombre, fuente] of Object.entries(FUENTES)) {
      const redirects = [...fuente.matchAll(/\bredirect\(\s*([^)\s]*)/g)].filter(
        (m) => {
          // Fuera los comentarios y el import: sólo cuentan las llamadas.
          const linea = fuente.slice(fuente.lastIndexOf('\n', m.index) + 1, m.index)
          return !/^\s*(\/\/|\*|\/\*)/.test(linea) && !linea.includes('import')
        },
      )
      expect(redirects.length, `${nombre}: sin redirect(`).toBeGreaterThan(0)
      for (const r of redirects) {
        expect(r[1], `${nombre}: redirect( sin función de destino`).toMatch(
          /^destino(AlEntrar|ConSiguiente)\(/,
        )
      }
    }
  })

  // Contra CUALQUIER path literal, no sólo /vender y /dashboard: no basta con
  // buscar comillas simples fijas — "redirect(\"/vender\")" o un template
  // literal dan el mismo bug con otro carácter de apertura, y una regex atada
  // a los dos destinos de HOY no vería un tercer destino que se agregue
  // mañana como literal en vez de a través de destinoAlEntrar.
  it('ninguno de los tres contiene un redirect a un path literal', () => {
    for (const [nombre, fuente] of Object.entries(FUENTES)) {
      expect(fuente, nombre).not.toMatch(/redirect\(\s*['"`]\//)
    }
  })

  // El caso que el `not.toContain` de arriba no puede ver:
  // `redirect(destinoAlEntrar('DUENO'))` importa la función y no contiene
  // ningún `redirect('/…')` suelto, pero manda a TODOS al mismo destino
  // igual. El argumento de destinoAlEntrar tiene que venir de `.rol` (una
  // sesión real) y no de un string entre comillas.
  it('destinoAlEntrar recibe un rol de sesión, nunca un string entre comillas', () => {
    for (const [nombre, fuente] of Object.entries(FUENTES)) {
      // matchAll y no match: un archivo puede llamar a destinoAlEntrar más de
      // una vez (import más una llamada, o dos llamadas reales), y `.match`
      // sin la bandera global sólo mira la PRIMERA — una segunda llamada con
      // un rol cableado a mano pasaría en verde sin que nada la viera.
      const llamadas = [...fuente.matchAll(LLAMADA)]
      expect(llamadas.length, `${nombre}: no se encontró ninguna llamada a destinoAlEntrar`).toBeGreaterThan(0)

      for (const llamada of llamadas) {
        const argumento = llamada[1]
        expect(argumento, `${nombre}: el argumento no puede ser un string literal`).not.toMatch(
          /^\s*['"`]/,
        )
        expect(argumento, `${nombre}: el argumento tiene que leer .rol de una sesión`).toContain(
          '.rol',
        )
      }
    }
  })

  // El segundo argumento es lo que el plan del local dice de `reportes`, no
  // un `true` cableado: con un literal, un dueño de Básico volvería a abrir
  // en un tablero con candado desde ese lugar y no desde los otros dos.
  it("los tres le pasan tiene('reportes') del local, no un booleano literal", () => {
    for (const [nombre, fuente] of Object.entries(FUENTES)) {
      expect(fuente, nombre).toMatch(
        /destino(?:AlEntrar|ConSiguiente)\(\s*[^,)]*\.rol[^,]*,\s*\w+\.tiene\('reportes'\)/,
      )
    }
  })
})

const UUID = '3f2b8c1e-9a4d-4e6b-8c7a-1d2e3f4a5b6c'

describe('siguienteSeguro: sólo los dos valores del registro', () => {
  it('acepta /suscripcion y /suscripcion?plan=<uuid>', () => {
    expect(siguienteSeguro('/suscripcion')).toBe('/suscripcion')
    expect(siguienteSeguro(`/suscripcion?plan=${UUID}`)).toBe(`/suscripcion?plan=${UUID}`)
  })

  it.each([
    '//evil.com',
    '/\\evil.com',
    'https://evil.com',
    'https://evil.com/suscripcion',
    '/suscripcion/../x',
    '/suscripcion/',
    '/suscripcion?plan=',
    '/suscripcion?plan=abc',
    `/suscripcion?plan=${UUID}&x=1`,
    `/suscripcion?plan=${UUID}#frag`,
    `/suscripcion?plan=${UUID}/../x`,
    `//suscripcion?plan=${UUID}`,
    `/suscripcion?plan=${UUID}\n`,
    '/SUSCRIPCION',
    `/suscripcion?PLAN=${UUID}`,
    '/dashboard',
    '',
  ])('ignora %j', (valor) => {
    expect(siguienteSeguro(valor)).toBeNull()
  })

  it('ignora lo que no es un string', () => {
    expect(siguienteSeguro(null)).toBeNull()
    expect(siguienteSeguro(undefined)).toBeNull()
    expect(siguienteSeguro(['/suscripcion'])).toBeNull()
  })
})

describe('destinoConSiguiente', () => {
  it('el dueño va a donde pidió el link, aunque su plan no tenga reportes', () => {
    expect(destinoConSiguiente('DUENO', true, '/suscripcion')).toBe('/suscripcion')
    expect(destinoConSiguiente('DUENO', false, `/suscripcion?plan=${UUID}`)).toBe(`/suscripcion?plan=${UUID}`)
  })

  it('un empleado ignora siguiente: /suscripcion es del dueño', () => {
    expect(destinoConSiguiente('EMPLEADO', true, '/suscripcion')).toBe('/vender')
  })

  it('un siguiente inválido cae al destino de siempre', () => {
    expect(destinoConSiguiente('DUENO', true, '//evil.com')).toBe('/dashboard')
    expect(destinoConSiguiente('DUENO', false, null)).toBe('/vender')
  })
})
