import { LARGO_MAXIMO_SUBDOMINIO } from '@/lib/tenant/subdominio'

/**
 * La dirección que el formulario de registro propone a partir del nombre del
 * negocio. Es una SUGERENCIA editable, no una validación: puede salir vacía,
 * corta o reservada (un negocio llamado "WWW"), y lo que decide si sirve es
 * `validarSubdominio` sobre lo que la persona termine mandando.
 *
 * Los espacios se BORRAN, no se vuelven guiones: el spec lo muestra así
 * ("Celulares Flor" → `celularesflor`), y es como ya se llaman los locales que
 * existen. Los guiones que la persona escribió se respetan, colapsados y
 * recortados de las puntas, porque un subdominio no puede empezar ni terminar
 * con guión.
 */
export function sugerirSubdominio(nombre: string): string {
  const base = nombre
    .normalize('NFD')
    // Las marcas combinantes que deja NFD: "á" → "a" + U+0301, "ñ" → "n" + U+0303.
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
  // El recorte va ANTES del último saneo de puntas: cortar en 63 puede dejar
  // un guión al final que antes estaba en el medio.
  return base.replace(/^-+|-+$/g, '').slice(0, LARGO_MAXIMO_SUBDOMINIO).replace(/^-+|-+$/g, '')
}
