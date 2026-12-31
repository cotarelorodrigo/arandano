-- ARCA pasa a estar incluida desde el plan Negocio (ARA-4, decisión del dueño
-- del 2026-12-30). Los precios no cambian.
--
-- Va por migración y no con `npm run planes:funcion -- NEGOCIO arca si` para
-- que viaje con el deploy que cambia la página: así dev, stage, los tests y
-- producción quedan iguales sin un paso a mano que alguien se pueda olvidar.
--
-- Una fila NUEVA, no un UPDATE de la carga inicial: `funciones_de_plan` es
-- historial, y lo que Negocio dio hasta hoy tiene que seguir leyéndose. Dar
-- algo rige ya, sin los 30 días de aviso (eso es para los recortes). Alcanza
-- en el momento a los locales que ya están en Negocio: el plan se resuelve en
-- cada request, no se copia al local. Las excepciones por local no se tocan y
-- le siguen ganando al plan.
--
-- El WHERE la vuelve inofensiva si alguien ya lo prendió con el comando: mira
-- la fila que rige ahora, con el mismo orden que lib/planes/funciones.ts, y
-- sólo inserta si no es un sí.
INSERT INTO "funciones_de_plan" ("id", "plan_id", "funcion", "valor", "anunciado_en", "vigente_desde", "carga_inicial")
SELECT gen_random_uuid(), p."id", 'arca', 1, now(), now(), false
  FROM "planes_comerciales" p
 WHERE p."clave" = 'NEGOCIO'
   AND coalesce((SELECT f."valor"
                   FROM "funciones_de_plan" f
                  WHERE f."plan_id" = p."id" AND f."funcion" = 'arca' AND f."vigente_desde" <= now()
                  ORDER BY f."vigente_desde" DESC, f."anunciado_en" DESC, f."id" DESC
                  LIMIT 1), 0) <> 1;
