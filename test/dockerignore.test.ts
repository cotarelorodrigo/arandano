import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Lo que `.dockerignore` deja afuera del contexto del build.
 *
 * El 2026-12-19 un deploy llenó el disco del VPS (75 GB, al 100 %) en el
 * `COPY . .`: el contexto incluía `.claude/worktrees/`, 3,1 GB de worktrees de
 * desarrollo con node_modules reales. Con el disco lleno, el Postgres de
 * producción no puede escribir.
 */
const reglas = readFileSync(join(process.cwd(), '.dockerignore'), 'utf8')
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l !== '' && !l.startsWith('#'))

describe('.dockerignore', () => {
  it('deja afuera los worktrees de desarrollo', () => {
    expect(reglas).toContain('.claude')
  })

  it('sigue dejando afuera lo que no puede viajar en la imagen', () => {
    for (const regla of ['node_modules', '.git', '.env', '.env.*']) expect(reglas).toContain(regla)
  })
})
