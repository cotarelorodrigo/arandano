/**
 * `next/font/local` bajo vitest.
 *
 * La función de verdad no existe en runtime: el compilador de Next reemplaza
 * cada llamada en el build, y bajo vitest no hay quien lo haga — la
 * importación explota con "default is not a function". Cualquier test que
 * renderice algo que cargue una fuente (la landing, vía app/sitio/fuente.ts)
 * caía por eso, así que el reemplazo va una sola vez en vitest.config.ts y no
 * como un vi.mock en cada archivo que lo importa.
 *
 * Devuelve la forma que devuelve Next. `variable` sale del nombre de la
 * variable CSS que se le pide ("--font-dm-sans" → "fuente-dm-sans"), para que
 * un test pueda afirmar que la clase llegó a donde tenía que llegar.
 */
export default function localFont(opciones: { variable?: string }) {
  const nombre = (opciones.variable ?? '--font-local').replace(/^--font-/, '')
  return { className: `fuente-${nombre}-clase`, variable: `fuente-${nombre}`, style: { fontFamily: nombre } }
}
