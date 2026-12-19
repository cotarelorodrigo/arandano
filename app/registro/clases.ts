import s from './registro.module.css'

/**
 * Las clases de /registro por su nombre original de Juice ('auth-card',
 * 'pill pill-coral'), traducidas a las del CSS Module. Mismo mecanismo que
 * app/sitio/clases.ts y por el mismo motivo: el marcado se puede leer al lado
 * de docs/diseno/registro/registro.html y cotejar clase por clase. Que cada
 * nombre exista de verdad en registro.module.css lo verifica
 * `pantalla.test.tsx` leyendo el archivo (bajo vitest el módulo es un proxy
 * que contesta cualquier nombre).
 */
export function c(nombres: string): string {
  return nombres
    .split(/\s+/)
    .filter(Boolean)
    .map((nombre) => s[nombre] ?? nombre)
    .join(' ')
}
