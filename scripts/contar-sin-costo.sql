-- Cuántos productos van a quedar sin poder venderse cuando salga el bloqueo
-- por falta de costo, contados por local.
--
-- LO CORRE EL DUEÑO, A MANO, CONTRA PRODUCCIÓN, ANTES DEL SEGUNDO DEPLOY (el que
-- lleva el código del bloqueo). No lo corre un agente ni el deploy. Con ese
-- número se decide si se avisa a cada local o si se cargan costos antes de
-- deployar: sin feature flags, el bloqueo llega a todos los locales a la vez.
--
-- Es un SELECT y nada más: no escribe, no crea tablas temporales, no cambia
-- ningún parámetro de la sesión. No hace falta pasarle ninguna variable.
--
-- Cómo correrla (en el servidor, con el .env de producción, como en
-- docs/runbook-backups.md):
--
--   set -a; . /srv/arandano/prod/.env; set +a
--   docker exec -i arandano-prod-postgres-1 \
--     psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" < scripts/contar-sin-costo.sql
--
-- Tiene que correr con el rol dueño de las tablas (el POSTGRES_USER de arriba),
-- que ve todos los locales: con el rol de la app, RLS filtra por tenant y la
-- consulta devolvería cero filas sin avisar.
--
-- Qué devuelve: una fila por local que tenga al menos un producto sin costo.
-- Un local que no aparece no tiene nada que perder.
--   subdominio : el local.
--   sin_costo  : productos activos sin ningún movimiento con costo cargado.
--   con_stock  : cuántos de esos tienen stock > 0, o sea los que el mostrador
--                de hoy sigue vendiendo y mañana no.
--
-- "Sin costo" es la misma definición del código (lib/inventario/ultimo-costo.ts):
-- un PRODUCTO sin ningún movimiento con costo_unitario no nulo, sea cual sea su
-- motivo y su moneda. Un costo 0 cuenta como cargado. Los servicios y los
-- artículos dados de baja no cuentan: no se venden de todos modos.

SELECT
  t.subdominio,
  count(*)                                  AS sin_costo,
  count(*) FILTER (WHERE a.stock > 0)       AS con_stock
FROM articulos a
JOIN tenants t ON t.id = a.tenant_id
WHERE a.tipo = 'PRODUCTO'
  AND a.desactivado_en IS NULL
  AND NOT EXISTS (
    SELECT 1
      FROM movimientos_stock m
     WHERE m.articulo_id = a.id
       AND m.tenant_id = a.tenant_id
       AND m.costo_unitario IS NOT NULL
  )
GROUP BY t.subdominio
ORDER BY sin_costo DESC, t.subdominio;
