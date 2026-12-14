import s from './landing.module.css'

/**
 * Las clases de la landing por su nombre original de Juice ('hero-title',
 * 'pill pill-coral'), traducidas a las del CSS Module.
 *
 * Existe para que el marcado se pueda leer al lado de la página de Juice y
 * comparar clase por clase: con `s['hero-title']` repetido doscientas veces,
 * ese cotejo era imposible. Que cada nombre exista de verdad en
 * landing.module.css lo verifica `landing.test.tsx` leyendo el archivo — bajo
 * vitest el módulo es un proxy que contesta cualquier nombre, así que un
 * chequeo acá adentro no vería nada.
 */
export function c(nombres: string): string {
  return nombres
    .split(/\s+/)
    .filter(Boolean)
    .map((nombre) => s[nombre] ?? nombre)
    .join(' ')
}
