-- Los datos fiscales de cada local y el store de la librería `facturas`.
-- Todo aditivo: dos enums y dos tablas nuevas, ninguna columna tocada.
-- docs/superpowers/specs/2026-11-29-facturacion-arca-design.md, decisiones 5 y 13.

-- CreateEnum
CREATE TYPE "condicion_fiscal" AS ENUM ('MONOTRIBUTO', 'RESPONSABLE_INSCRIPTO', 'EXENTO', 'NO_ALCANZADO');

-- CreateEnum
CREATE TYPE "estado_fiscal" AS ENUM ('SIN_VERIFICAR', 'VERIFICADA');

-- CreateTable
CREATE TABLE "configuraciones_fiscales" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "cuit" TEXT NOT NULL,
    "condicion" "condicion_fiscal" NOT NULL,
    "punto_de_venta" INTEGER NOT NULL,
    "alicuota_por_defecto" DECIMAL(4,2),
    "estado" "estado_fiscal" NOT NULL DEFAULT 'SIN_VERIFICAR',
    "delegacion_avisada_en" TIMESTAMPTZ(3),
    "verificada_en" TIMESTAMPTZ(3),
    "ultimo_error" TEXT,
    "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "configuraciones_fiscales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "arca_store" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "arca_store_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "configuraciones_fiscales_tenant_id_key" ON "configuraciones_fiscales"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "configuraciones_fiscales_cuit_key" ON "configuraciones_fiscales"("cuit");

-- AddForeignKey
ALTER TABLE "configuraciones_fiscales" ADD CONSTRAINT "configuraciones_fiscales_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Lo que Prisma no sabe escribir, a mano.

-- La aplicación ya valida las tres cosas (lib/facturacion/configuracion.ts);
-- estos CHECK son la segunda capa, para una fila que entre por otro lado. De un
-- CUIT o un punto de venta mal guardados salen comprobantes fiscales mal
-- emitidos, y eso no se arregla con un UPDATE.
ALTER TABLE "configuraciones_fiscales" ADD CONSTRAINT "configuraciones_fiscales_cuit_check"
  CHECK ("cuit" ~ '^[0-9]{11}$');
ALTER TABLE "configuraciones_fiscales" ADD CONSTRAINT "configuraciones_fiscales_punto_de_venta_check"
  CHECK ("punto_de_venta" BETWEEN 1 AND 99999);
-- Las alícuotas de IVA que ARCA acepta. NULL para quien no discrimina IVA.
ALTER TABLE "configuraciones_fiscales" ADD CONSTRAINT "configuraciones_fiscales_alicuota_check"
  CHECK ("alicuota_por_defecto" IS NULL OR "alicuota_por_defecto" IN (0, 2.5, 5, 10.5, 21, 27));

-- RLS: la misma policy que toda tabla con tenant_id (test/rls-cobertura.test.ts).
ALTER TABLE "configuraciones_fiscales" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_aislamiento" ON "configuraciones_fiscales" FOR ALL
  USING      ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid);

-- `arca_store` NO lleva RLS ni tenant_id, y NO se le revoca nada al rol de la
-- app: es el store de `facturas`, que necesita INSERT, UPDATE y DELETE sobre
-- sus propias filas (ver el comentario del modelo en schema.prisma). Queda en
-- la lista blanca de test/rls-cobertura.test.ts con su razón.
