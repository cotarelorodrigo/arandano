/**
 * Las alícuotas de IVA que ARCA acepta.
 *
 * **Este archivo no importa nada**: lo lee el formulario de `/facturacion`, que
 * es `'use client'`, y no puede arrastrar `pg` al bundle del navegador
 * (test/limite-cliente-servidor.test.ts).
 *
 * La misma lista está en el CHECK de la migración
 * `20261201120000_configuracion_fiscal`: si cambia una, cambia la otra.
 */
export const ALICUOTAS = ['0', '2.5', '5', '10.5', '21', '27'] as const

/**
 * El texto que tipea una persona ('10,5', '21 ') como una de `ALICUOTAS`, o
 * `null` si ARCA no la tiene. Devuelve `null` y no tira: cada llamador tiene su
 * propio mensaje (la configuración del local no es el artículo), y este archivo
 * no importa nada.
 */
export function alicuotaDeTexto(texto: string | undefined): string | null {
  const limpio = (texto ?? '').trim().replace(',', '.')
  return (ALICUOTAS as readonly string[]).includes(limpio) ? limpio : null
}

/** La que trae puesta un responsable inscripto al configurar: es la general. */
export const ALICUOTA_GENERAL = '21'
