import { createHash, randomBytes } from 'node:crypto'

/**
 * El token del link de confirmación. 32 bytes de `randomBytes` en base64url
 * (va en una URL sin escapar nada). La base guarda sólo su sha256 en hex: el
 * token en claro existe en el link del mail y en ningún lado NUESTRO — ni en la
 * base, ni en un log propio, ni en la respuesta del formulario. Sí queda en
 * los terceros que arman y mandan ese mail: los datos del workflow en los logs
 * de Knock y el cuerpo del mail en los de Resend. Lo acota que venza a las 24
 * horas, que sirva una sola vez, y que reenviar lo rote.
 *
 * sha256 pelado y no un hash lento: el token tiene 256 bits de azar, así que
 * no hay diccionario contra el que probar; un hash lento protege secretos que
 * eligen personas, como la clave.
 */
export function generarToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url')
  return { token, tokenHash: hashDelToken(token) }
}

export function hashDelToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}
