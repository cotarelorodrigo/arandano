import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import path from 'node:path'

/**
 * Sólo `lib/suscripcion/mercadopago.ts` conoce la dirección de la API de
 * Mercado Pago, y no se instala el SDK `mercadopago`: el resto de la app habla
 * con el puerto (`lib/suscripcion/puerto.ts`), y sus tests usan un doble de ESE
 * tipo, así que ningún test del gate toca Mercado Pago. Cambiar de proveedor de
 * cobro es reescribir un archivo.
 */
const RAIZ = process.cwd()
const UNICO = 'lib/suscripcion/mercadopago.ts'
const CARPETAS = ['app', 'lib', 'components', 'scripts', 'modules', 'hooks']

function archivos(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name.startsWith('.')) return []
    const ruta = path.join(dir, e.name)
    if (e.isDirectory()) return archivos(ruta)
    return /\.(ts|tsx|mts|mjs|js|sh)$/.test(e.name) ? [ruta] : []
  })
}

describe('el límite de Mercado Pago', () => {
  it('sólo lib/suscripcion/mercadopago.ts nombra api.mercadopago.com', () => {
    const nombran = CARPETAS.flatMap((c) => archivos(path.join(RAIZ, c)))
      .filter((f) => readFileSync(f, 'utf8').includes('api.mercadopago.com'))
      .map((f) => path.relative(RAIZ, f))
      .filter((f) => f !== UNICO)
    expect(nombran).toEqual([])
  })

  it('el SDK mercadopago no es dependencia', () => {
    const pkg = JSON.parse(readFileSync(path.join(RAIZ, 'package.json'), 'utf8'))
    expect(pkg.dependencies?.mercadopago).toBeUndefined()
    expect(pkg.devDependencies?.mercadopago).toBeUndefined()
  })
})
