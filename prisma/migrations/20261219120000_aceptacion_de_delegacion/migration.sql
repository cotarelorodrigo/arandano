-- Arándano confirma el CUIT de cada local antes de dejarlo facturar.
-- Aditivo: una columna nullable, sin backfill (en producción no hay filas: la
-- pantalla está apagada; una fila de dev verificada con la regla vieja no
-- factura porque `puedeFacturar` pide VERIFICADA y esta fecha).

-- AlterTable
ALTER TABLE "configuraciones_fiscales" ADD COLUMN "delegacion_aceptada_en" TIMESTAMPTZ(3);

COMMENT ON COLUMN "configuraciones_fiscales"."delegacion_aceptada_en" IS
  'Cuándo Arándano confirmó, a mano (npm run delegaciones -- --aceptar), que ese CUIT es del local. Con un solo certificado y el CUIT personal del dueño como representante, ARCA contesta para cualquier CUIT que delegue: que conteste no prueba que el CUIT sea de quien lo cargó. Cambiar el CUIT la borra.';
