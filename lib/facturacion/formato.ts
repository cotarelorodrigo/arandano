/**
 * Cómo se le muestra un comprobante fiscal al que está en el mostrador.
 *
 * **Este archivo no importa nada**: lo usan componentes `'use client'`
 * (`test/limite-cliente-servidor.test.ts`), y arrastrar Prisma o `pg` al bundle
 * del navegador por un texto sería el error. `comprobantes.ts` arma el
 * `ResumenComprobante` del lado del servidor; acá sólo se lo lee.
 *
 * Los textos no usan jerga fiscal que el cajero no use: "Factura C
 * 00001-00000012", no "CbteTipo 11".
 */

export type ResumenComprobante = {
  id: string
  estado: 'PENDIENTE' | 'AUTORIZADO' | 'RECHAZADO' | 'INDETERMINADO' | 'EN_CONFLICTO' | 'CERRADO_SIN_EMITIR'
  clase: 'A' | 'B' | 'C'
  puntoDeVenta: number
  numero: number | null
  cae: string | null
  /** YYYY-MM-DD */
  caeVencimiento: string | null
  qrUrl: string | null
  detalleError: string | null
  /**
   * Con `INDETERMINADO` porque otra operación ocupa la secuencia del punto de
   * venta: el id de ESA factura (la clave de idempotencia es el id de la fila,
   * decisión 9), para llevar a reintentarla primero. `null` en todo otro caso.
   */
  bloqueadoPor: string | null
}

/** `(1, 12)` → `'00001-00000012'`: el número como figura impreso en la factura. */
export function numeroFiscal(puntoDeVenta: number, numero: number): string {
  return `${String(puntoDeVenta).padStart(5, '0')}-${String(numero).padStart(8, '0')}`
}

/** Un detalle se compone dentro de otra oración: si ya trae su punto final
 *  (los de `FALTA_IDENTIFICAR` son oraciones enteras) se lo saca, para que no
 *  quede "DNI o CUIT.. Corregí". */
function sinPuntoFinal(texto: string): string {
  return texto.replace(/\.+\s*$/, '')
}

/** `2026-12-24` → `24/12/2026`. */
function fechaDeAca(iso: string): string {
  const [a, m, d] = iso.split('-')
  return `${d}/${m}/${a}`
}

export function textoDelComprobante(c: ResumenComprobante): string {
  switch (c.estado) {
    case 'AUTORIZADO': {
      // El CHECK `comprobantes_fiscales_autorizado_completo` garantiza los
      // tres; los `??` sólo tranquilizan al compilador.
      const partes = [`Factura ${c.clase} ${numeroFiscal(c.puntoDeVenta, c.numero ?? 0)}`]
      if (c.cae) partes.push(`CAE ${c.cae.slice(0, 4)}…`)
      if (c.caeVencimiento) partes.push(`vence ${fechaDeAca(c.caeVencimiento)}`)
      return partes.join(' · ')
    }
    case 'PENDIENTE':
      // El detalle es "ARCA no respondió" o, si el local revocó la delegación,
      // qué revisar. Recién creada todavía no tiene: se está emitiendo, y si
      // alguien la ve así es porque la respuesta no llegó.
      return `Factura pendiente: ${sinPuntoFinal(c.detalleError ?? 'ARCA no respondió')}. Reintentala.`
    case 'INDETERMINADO': {
      const base = 'No sabemos si ARCA la emitió. Reintentá: primero se consulta, nunca se emite dos veces.'
      return c.detalleError ? `${base} ${sinPuntoFinal(c.detalleError)}.` : base
    }
    case 'RECHAZADO':
      return `ARCA la rechazó: ${sinPuntoFinal(c.detalleError ?? 'sin motivo')}. Corregí el dato y volvé a facturar.`
    case 'EN_CONFLICTO':
      return 'Otro comprobante ocupa ese número en ARCA. Avisanos para revisarlo.'
    case 'CERRADO_SIN_EMITIR':
      // Dos caminos llegan acá (`comprobantes.ts`): la fecha de la entrada
      // salió de la ventana de ARCA, o la secuencia del punto de venta siguió
      // de largo con otra clave (SUPERADO). En los dos esta factura no se
      // emitió y su clave ya no puede escribir; el texto sirve para ambos.
      return 'Esta factura no se emitió en ARCA y ya no se puede completar. Volvé a facturar.'
  }
}

/** Lo que quedó abierto se reintenta con la MISMA clave: nunca emite dos veces. */
export function sePuedeReintentar(c: ResumenComprobante): boolean {
  return c.estado === 'PENDIENTE' || c.estado === 'INDETERMINADO'
}

/**
 * Facturar de nuevo crea otro comprobante, con otra clave. Sólo cuando ARCA no
 * tiene ninguno de esta venta: nunca se facturó, lo rechazó, o confirmó que no
 * lo emitió. `EN_CONFLICTO` no: no se sabe qué hay en ARCA.
 */
export function sePuedeVolverAFacturar(c: ResumenComprobante | null): boolean {
  return c === null || c.estado === 'RECHAZADO' || c.estado === 'CERRADO_SIN_EMITIR'
}
