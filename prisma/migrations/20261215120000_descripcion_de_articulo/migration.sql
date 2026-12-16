-- Descripción de artículo: qué es cada cosa, para que el bot la encuentre y
-- la lea. Aditiva: una columna con default, sin backfill; un artículo sin
-- descripción se comporta exactamente como antes.
-- docs/superpowers/specs/2026-12-15-descripcion-de-articulo-design.md

-- AlterTable
ALTER TABLE "articulos" ADD COLUMN "descripcion" TEXT NOT NULL DEFAULT '';
