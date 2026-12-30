import { defineConfig, configDefaults } from 'vitest/config'
import path from 'node:path'

export default defineConfig({
  test: {
    environment: 'node',
    // Todo el repo, no sólo lib/. `npm test` es la primera etapa del gate de
    // deploy, y un glob acotado a un directorio no hace fallar los tests de
    // afuera: los vuelve INVISIBLES, que es peor. Con modules/<nombre>/ como
    // lugar donde va a vivir el código de cada módulo (ver CLAUDE.md), un
    // include atado a lib/ dejaría fuera del gate a todos los módulos futuros
    // sin decir una palabra. vitest ya excluye node_modules por defecto.
    include: ['**/*.test.{ts,tsx}'],
    // ...pero los worktrees SÍ se excluyen, y no es una excepción al párrafo de
    // arriba: no son código del repo, son otra copia del mismo repo. El ciclo de
    // una feature abre un worktree (ver CLAUDE.md) y queda bajo .claude/, o sea
    // adentro del árbol. Sin esto, `npm test` levanta las dos copias dentro de la
    // MISMA corrida, o sea contra la misma base efímera, y la segunda choca contra
    // los fixtures de la primera: "duplicate key value violates unique constraint
    // tenants_subdominio_key". (Dos corridas separadas no se pisan: cada una tiene
    // su contenedor, ver test/postgres-efimero.ts.) Como `npm test` es la
    // primera etapa del gate de deploy, eso haría fallar un deploy por tener una
    // feature en curso al lado — con un error que no habla de nada de eso.
    exclude: [...configDefaults.exclude, '**/.claude/**'],
    globalSetup: ['./test/global-setup.ts'],
    // Todos los archivos de test comparten UNA sola base efímera. En paralelo
    // se pisarían los datos entre sí, y peor: los tests de roles cambian
    // atributos del rol que otros archivos están usando en ese momento. El
    // costo es tiempo de pared; la alternativa es intermitencia, que en el gate
    // de deploy se lee como "los tests son flaky" y termina en que se ignoran.
    fileParallelism: false,
    // Levantar el contenedor y esperar al servidor definitivo se lleva la mayor
    // parte de este presupuesto.
    hookTimeout: 120_000,
    testTimeout: 30_000,
    // Better Auth exige un secreto para firmar. En los tests no protege nada
    // real, pero sin él la construcción de la instancia falla.
    env: { BETTER_AUTH_SECRET: 'secreto-solo-para-tests-sin-valor-real' },
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, '.'),
      // Ver test/stubs/next-font-local.ts: la función sólo existe en el build.
      'next/font/local': path.resolve(import.meta.dirname, 'test/stubs/next-font-local.ts'),
    },
  },
})
