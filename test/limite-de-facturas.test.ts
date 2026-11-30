import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import path from 'node:path'

/**
 * `facturas` es la librería que habla con ARCA, y está antes de la 1.0: su API
 * cambia entre versiones menores. Dos reglas la mantienen reemplazable
 * (docs/superpowers/specs/2026-11-29-facturacion-arca-design.md, decisión 12):
 *
 *  1. **Un solo archivo la importa**: `lib/facturacion/arca.ts`. El resto de la
 *     app habla con el puerto propio (`lib/facturacion/puerto.ts`). Si un
 *     segundo archivo la importa, cambiar de librería deja de ser tocar un
 *     archivo — que es exactamente lo que CLAUDE.md pide poder hacer.
 *  2. **La versión va exacta**, sin `^`: un `npm install` que suba de 0.28 a
 *     0.29 puede renombrar un método (ya pasó: `--tax-id` → `--cuit`), y eso en
 *     este módulo es un comprobante fiscal mal emitido, no un test rojo.
 */
const RAIZ = process.cwd()
const UNICO_IMPORTADOR = 'lib/facturacion/arca.ts'
const CARPETAS = ['app', 'lib', 'components', 'scripts', 'modules', 'hooks']
const IMPORTA_FACTURAS =
  /from\s+['"]facturas(\/[^'"]*)?['"]|import\(\s*['"]facturas(\/[^'"]*)?['"]\s*\)|require\(\s*['"]facturas(\/[^'"]*)?['"]\s*\)/

function archivos(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name.startsWith('.')) return []
    const ruta = path.join(dir, e.name)
    if (e.isDirectory()) return archivos(ruta)
    return /\.(ts|tsx|mts|mjs|js)$/.test(e.name) ? [ruta] : []
  })
}

describe('el límite de `facturas`', () => {
  it('sólo lib/facturacion/arca.ts importa la librería', () => {
    const importadores = CARPETAS.flatMap((c) => archivos(path.join(RAIZ, c)))
      .filter((f) => IMPORTA_FACTURAS.test(readFileSync(f, 'utf8')))
      .map((f) => path.relative(RAIZ, f))
      .filter((f) => f !== UNICO_IMPORTADOR)
    expect(importadores).toEqual([])
  })

  it('la versión está fijada exacta en package.json', () => {
    const pkg = JSON.parse(readFileSync(path.join(RAIZ, 'package.json'), 'utf8'))
    expect(pkg.dependencies.facturas).toBe('0.28.0')
  })
})
