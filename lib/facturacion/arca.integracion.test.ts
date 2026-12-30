import { describe, it, expect } from 'vitest'

/**
 * El único test que habla con ARCA de verdad (homologación), y por eso está
 * APAGADO por defecto: homologación se cae seguido, y un test del gate que
 * dependa de ella trabaría deploys por algo que no es un bug nuestro.
 *
 * Se corre a mano, con las credenciales de `.env.dev` del workspace principal:
 *
 *   ARCA_INTEGRACION=1 node --env-file=/root/arandano/.env.dev \
 *     node_modules/.bin/vitest run lib/facturacion/arca.integracion.test.ts
 *
 * Sólo LEE: `ultimoAutorizado` no reserva número ni emite. Necesita
 * `DATABASE_URL` apuntando a una base que ya tenga `arca_store` (ahí guarda el
 * ticket de acceso). La de `.env.dev` dice `@postgres:5432`, el nombre del
 * contenedor, que desde el host no resuelve —el síntoma es "WSAA session store
 * get failed", no un error de ARCA—: desde afuera se pasa con el puerto que el
 * stack dev publica en Tailscale, `@100.64.81.63:5433`, y como `--env-file` no
 * pisa lo que ya está en el entorno, alcanza con ponerla adelante:
 *
 *   DATABASE_URL=<la de .env.dev con @100.64.81.63:5433> ARCA_INTEGRACION=1 …
 *
 * El caso del CUIT representado se enciende con
 * `ARCA_CUIT_REPRESENTADO_DE_PRUEBA`: pasó el 2026-12-14 con el …3001 que el
 * dueño autorizó en WSASS (ver *Lo primero que hay que verificar* del spec).
 */
const encendido = process.env.ARCA_INTEGRACION === '1'

describe.skipIf(!encendido)('ARCA de verdad, en homologación', () => {
  it('contesta por el CUIT propio', async () => {
    expect(process.env.ARCA_ENVIRONMENT).toBe('test')
    const { puertoArca } = await import('./arca')
    const n = await puertoArca()!.ultimoAutorizado({
      cuitRepresentado: process.env.ARCA_TAX_ID!,
      puntoDeVenta: 1,
      tipoDeComprobante: 11,
    })
    // El 2026-11-29 se emitió la Factura C 00001-00000001 de prueba.
    expect(n).toBeGreaterThanOrEqual(1)
  }, 60_000)

  it('un CUIT que no nos delegó nada se lee como NO_AUTORIZADO', async () => {
    const { puertoArca } = await import('./arca')
    // El CUIT de muestra de la documentación de `facturas`.
    await expect(
      puertoArca()!.ultimoAutorizado({
        cuitRepresentado: '20123456786',
        puntoDeVenta: 1,
        tipoDeComprobante: 11,
      }),
    ).rejects.toMatchObject({ falla: 'NO_AUTORIZADO' })
  }, 60_000)

  // Queda pendiente del ensayo de representación con el dueño (Task 0 del
  // plan): con ARCA_CUIT_REPRESENTADO_DE_PRUEBA puesto, ARCA tiene que
  // contestar por un CUIT ajeno que sí autorizó al certificado de prueba.
  it.skipIf(!process.env.ARCA_CUIT_REPRESENTADO_DE_PRUEBA)(
    'contesta por un CUIT representado',
    async () => {
      const { puertoArca } = await import('./arca')
      const n = await puertoArca()!.ultimoAutorizado({
        cuitRepresentado: process.env.ARCA_CUIT_REPRESENTADO_DE_PRUEBA!,
        puntoDeVenta: 1,
        tipoDeComprobante: 11,
      })
      expect(n).toBeGreaterThanOrEqual(0)
    },
    60_000,
  )
})
