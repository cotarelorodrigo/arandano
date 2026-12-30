'use client'

import { useEffect } from 'react'
import './globals.css'
import { reportarError } from '@/lib/observabilidad/navegador'

/*
 * Lo que se ve cuando una pantalla explota y nada la atajó. Sin este archivo
 * sale la de Next, en inglés, y el error queda en la consola de un mostrador.
 *
 * Es el ÚNICO boundary de error a propósito: uno dentro de app/(app)/ taparía
 * el marcador con el que el gate detecta pantallas rotas
 * (test/boundaries-app.test.ts).
 *
 * Reemplaza al layout raíz entero, por eso lleva <html> y <body> propios. No
 * nombra la causa ni el local: acá no se sabe ninguna de las dos.
 */
export default function ErrorGlobal({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => reportarError(error), [error])

  return (
    <html lang="es">
      <body>
        <title>Algo salió mal — Arándano</title>
        <main
          className="flex min-h-svh flex-col items-center justify-center px-6 py-16 text-center"
          data-testid="pagina-error"
        >
          <p className="text-xs tracking-[0.06em] text-muted-foreground uppercase">Arándano</p>
          <h1 className="mt-4 text-3xl font-semibold tracking-tight lg:text-4xl">Algo salió mal.</h1>
          <p className="mt-4 max-w-md text-muted-foreground">
            No pudimos mostrar esta pantalla. Si estabas guardando algo, fijate si quedó antes de volver a
            cargarlo.
          </p>
          {/* Recargar y no `reset()`: si el error es de un chunk viejo después
              de un deploy, reintentar el render vuelve a fallar igual. */}
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-8 rounded-lg text-primary underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            Volver a cargar
          </button>
        </main>
      </body>
    </html>
  )
}
