-- El comprobante fiscal de una venta (plan 2 de ARCA, emisión desde el cobro).
-- Todo aditivo: cuatro enums, una tabla nueva y columnas NULLables en dos
-- tablas existentes; ninguna columna tocada.

-- CreateEnum
CREATE TYPE "tipo_comprobante" AS ENUM ('FACTURA', 'NOTA_DE_CREDITO');

-- CreateEnum
CREATE TYPE "estado_comprobante" AS ENUM ('PENDIENTE', 'AUTORIZADO', 'RECHAZADO', 'INDETERMINADO', 'EN_CONFLICTO', 'CERRADO_SIN_EMITIR');

-- CreateEnum
CREATE TYPE "condicion_receptor" AS ENUM ('CONSUMIDOR_FINAL', 'MONOTRIBUTO', 'RESPONSABLE_INSCRIPTO', 'EXENTO', 'NO_ALCANZADO');

-- CreateEnum
CREATE TYPE "tipo_documento" AS ENUM ('CUIT', 'DNI');

-- AlterTable
ALTER TABLE "articulos" ADD COLUMN "alicuota_iva" DECIMAL(4,2);

-- AlterTable
ALTER TABLE "clientes" ADD COLUMN "documento_tipo" "tipo_documento",
ADD COLUMN "documento_numero" TEXT,
ADD COLUMN "condicion_iva" "condicion_receptor";

-- CreateTable
CREATE TABLE "comprobantes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venta_id" UUID NOT NULL,
    "tipo" "tipo_comprobante" NOT NULL,
    "estado" "estado_comprobante" NOT NULL DEFAULT 'PENDIENTE',
    "cuit_emisor" TEXT NOT NULL,
    "punto_de_venta" INTEGER NOT NULL,
    "tipo_de_comprobante" INTEGER,
    "clase" TEXT,
    "numero" INTEGER,
    "cae" TEXT,
    "cae_vence" DATE,
    "fecha" DATE NOT NULL,
    "importe" DECIMAL(12,2) NOT NULL,
    "receptor_condicion" "condicion_receptor" NOT NULL,
    "receptor_doc_tipo" "tipo_documento",
    "receptor_doc_numero" TEXT,
    "qr_url" TEXT,
    "pedido" JSONB NOT NULL,
    "error" TEXT,
    "motivos" JSONB,
    "original_id" UUID,
    "pedido_por_id" UUID NOT NULL,
    "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "comprobantes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "comprobantes_tenant_id_venta_id_idx" ON "comprobantes"("tenant_id", "venta_id");

-- AddForeignKey
ALTER TABLE "comprobantes" ADD CONSTRAINT "comprobantes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comprobantes" ADD CONSTRAINT "comprobantes_venta_id_fkey" FOREIGN KEY ("venta_id") REFERENCES "ventas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comprobantes" ADD CONSTRAINT "comprobantes_original_id_fkey" FOREIGN KEY ("original_id") REFERENCES "comprobantes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comprobantes" ADD CONSTRAINT "comprobantes_pedido_por_id_fkey" FOREIGN KEY ("pedido_por_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Lo que Prisma no sabe escribir, a mano.

-- Una sola factura "viva" por venta. Es la defensa contra el doble click, el
-- reintento de red y dos cajeros facturando a la vez: el segundo INSERT choca
-- contra este índice (23505) en vez de emitir dos facturas por el mismo cobro,
-- que ARCA no deja deshacer. RECHAZADO y CERRADO_SIN_EMITIR no cuentan: son
-- intentos muertos, y la venta tiene que poder facturarse de nuevo. Las notas
-- de crédito quedan afuera: una venta puede tener varias.
CREATE UNIQUE INDEX "comprobantes_una_factura_viva" ON "comprobantes" ("venta_id")
  WHERE "tipo" = 'FACTURA' AND "estado" IN ('PENDIENTE','INDETERMINADO','AUTORIZADO','EN_CONFLICTO');

-- Un comprobante AUTORIZADO sin número, CAE o vencimiento es una factura que
-- no se puede mostrar ni acreditar. La aplicación escribe los tres juntos con
-- el estado; este CHECK frena una fila que entre por otro lado.
ALTER TABLE "comprobantes" ADD CONSTRAINT "comprobantes_autorizado_completo_check"
  CHECK ("estado" <> 'AUTORIZADO' OR ("numero" IS NOT NULL AND "cae" IS NOT NULL AND "cae_vence" IS NOT NULL));

-- Mismo criterio que configuraciones_fiscales.cuit: de un CUIT mal guardado
-- salen comprobantes fiscales mal emitidos, y no se arregla con un UPDATE.
ALTER TABLE "comprobantes" ADD CONSTRAINT "comprobantes_cuit_emisor_check"
  CHECK ("cuit_emisor" ~ '^[0-9]{11}$');

-- DNI (7 u 8 dígitos) o CUIT (11), sólo dígitos, sin puntos ni guiones: así lo
-- pide ARCA, y un número con separadores la haría rechazar el comprobante.
ALTER TABLE "comprobantes" ADD CONSTRAINT "comprobantes_receptor_doc_numero_check"
  CHECK ("receptor_doc_numero" IS NULL OR "receptor_doc_numero" ~ '^[0-9]{7,11}$');

-- Las alícuotas de IVA que ARCA acepta (las mismas que
-- configuraciones_fiscales.alicuota_por_defecto). NULL: usa la del local.
ALTER TABLE "articulos" ADD CONSTRAINT "articulos_alicuota_iva_check"
  CHECK ("alicuota_iva" IS NULL OR "alicuota_iva" IN (0, 2.5, 5, 10.5, 21, 27));

-- El mismo criterio de documento que en comprobantes: el dato del cliente es
-- la fuente de la que se copia al comprobante.
ALTER TABLE "clientes" ADD CONSTRAINT "clientes_documento_numero_check"
  CHECK ("documento_numero" IS NULL OR "documento_numero" ~ '^[0-9]{7,11}$');

-- RLS: la misma policy que toda tabla con tenant_id (test/rls-cobertura.test.ts).
ALTER TABLE "comprobantes" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_aislamiento" ON "comprobantes" FOR ALL
  USING      ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid);
