-- Los comprobantes fiscales, la alícuota de IVA por artículo y los datos del
-- receptor en el cliente. Todo aditivo (expand/contract): tres enums, una tabla
-- y cuatro columnas nullable; ninguna columna existente se toca.
-- docs/superpowers/specs/2026-11-29-facturacion-arca-design.md.

-- CreateEnum
CREATE TYPE "tipo_comprobante_fiscal" AS ENUM ('FACTURA', 'NOTA_DE_CREDITO');

-- CreateEnum
CREATE TYPE "estado_comprobante" AS ENUM ('PENDIENTE', 'AUTORIZADO', 'RECHAZADO', 'INDETERMINADO', 'EN_CONFLICTO', 'CERRADO_SIN_EMITIR');

-- CreateEnum
CREATE TYPE "condicion_receptor" AS ENUM ('CONSUMIDOR_FINAL', 'MONOTRIBUTO', 'RESPONSABLE_INSCRIPTO', 'EXENTO', 'NO_ALCANZADO');

-- AlterTable
ALTER TABLE "clientes" ADD COLUMN     "condicion_iva" "condicion_receptor",
ADD COLUMN     "cuit" TEXT,
ADD COLUMN     "dni" TEXT;

-- AlterTable
ALTER TABLE "articulos" ADD COLUMN     "alicuota_iva" DECIMAL(4,2);

-- CreateTable
CREATE TABLE "comprobantes_fiscales" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venta_id" UUID NOT NULL,
    "tipo" "tipo_comprobante_fiscal" NOT NULL,
    "estado" "estado_comprobante" NOT NULL DEFAULT 'PENDIENTE',
    "cuit_emisor" TEXT NOT NULL,
    "punto_de_venta" INTEGER NOT NULL,
    "clase" TEXT NOT NULL,
    "tipo_comprobante" INTEGER NOT NULL,
    "numero" INTEGER,
    "cae" TEXT,
    "cae_vencimiento" DATE,
    "fecha" DATE NOT NULL,
    "importe" DECIMAL(12,2) NOT NULL,
    "receptor_condicion" "condicion_receptor" NOT NULL,
    "receptor_cuit" TEXT,
    "receptor_dni" TEXT,
    "entrada" JSONB NOT NULL,
    "qr_url" TEXT,
    "detalle_error" TEXT,
    "original_id" UUID,
    "pedido_por_id" UUID NOT NULL,
    "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "comprobantes_fiscales_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "comprobantes_fiscales_tenant_id_venta_id_idx" ON "comprobantes_fiscales"("tenant_id", "venta_id");

-- AddForeignKey
ALTER TABLE "comprobantes_fiscales" ADD CONSTRAINT "comprobantes_fiscales_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comprobantes_fiscales" ADD CONSTRAINT "comprobantes_fiscales_venta_id_fkey" FOREIGN KEY ("venta_id") REFERENCES "ventas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comprobantes_fiscales" ADD CONSTRAINT "comprobantes_fiscales_pedido_por_id_fkey" FOREIGN KEY ("pedido_por_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comprobantes_fiscales" ADD CONSTRAINT "comprobantes_fiscales_original_id_fkey" FOREIGN KEY ("original_id") REFERENCES "comprobantes_fiscales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Lo que Prisma no sabe escribir, a mano.

-- A lo sumo UNA factura viva por venta. Una RECHAZADA o CERRADA_SIN_EMITIR no
-- cuenta: se puede volver a intentar. Es lo que impide emitir dos facturas por
-- la misma venta aunque dos pedidos lleguen a la vez (el índice es la
-- garantía; la aplicación sólo traduce el 23505).
CREATE UNIQUE INDEX "comprobantes_fiscales_una_factura_viva"
  ON "comprobantes_fiscales"("venta_id")
  WHERE "tipo" = 'FACTURA' AND "estado" IN ('PENDIENTE', 'INDETERMINADO', 'AUTORIZADO');

-- Un comprobante autorizado sin número, CAE o vencimiento sería una factura
-- que no se puede imprimir ni consultar, y de eso no se vuelve con un UPDATE.
ALTER TABLE "comprobantes_fiscales" ADD CONSTRAINT "comprobantes_fiscales_autorizado_completo"
  CHECK ("estado" <> 'AUTORIZADO' OR ("numero" IS NOT NULL AND "cae" IS NOT NULL AND "cae_vencimiento" IS NOT NULL));

-- Las mismas validaciones que `configuraciones_fiscales`: son copias del
-- emisor, y de un CUIT o un punto de venta mal guardados salen comprobantes mal
-- emitidos.
ALTER TABLE "comprobantes_fiscales" ADD CONSTRAINT "comprobantes_fiscales_cuit_emisor_check"
  CHECK ("cuit_emisor" ~ '^[0-9]{11}$');
ALTER TABLE "comprobantes_fiscales" ADD CONSTRAINT "comprobantes_fiscales_punto_de_venta_check"
  CHECK ("punto_de_venta" BETWEEN 1 AND 99999);
ALTER TABLE "comprobantes_fiscales" ADD CONSTRAINT "comprobantes_fiscales_clase_check"
  CHECK ("clase" IN ('A', 'B', 'C'));

-- La alícuota de un artículo: la lista que ARCA acepta (la misma de
-- configuraciones_fiscales y de lib/facturacion/alicuotas.ts). NULL = usa la
-- del local.
ALTER TABLE "articulos" ADD CONSTRAINT "articulos_alicuota_iva_check"
  CHECK ("alicuota_iva" IS NULL OR "alicuota_iva" IN (0, 2.5, 5, 10.5, 21, 27));

-- RLS: la misma policy que toda tabla con tenant_id (test/rls-cobertura.test.ts).
ALTER TABLE "comprobantes_fiscales" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_aislamiento" ON "comprobantes_fiscales" FOR ALL
  USING      ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid);
