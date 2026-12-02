-- El cobro del plan con Suscripciones de Mercado Pago: el catálogo de planes,
-- su historial de precios, las suscripciones y los cobros de cada local, y la
-- fecha de acceso pago en `tenants`.
-- Todo aditivo: un enum, cuatro tablas, dos columnas nullable en `tenants` y
-- tres funciones nuevas. `resolver_tenant(text)` NO se toca: la imagen vieja la
-- sigue usando durante el deploy, y se dropea en un deploy posterior
-- (expand/contract).
-- docs/superpowers/specs/2026-12-02-suscripcion-mercado-pago-design.md,
-- *Modelo de datos* y *El webhook*.

-- CreateEnum
CREATE TYPE "clave_plan" AS ENUM ('BASICO', 'NEGOCIO', 'PROFESIONAL');

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "acceso_hasta" TIMESTAMPTZ(3),
ADD COLUMN     "plan_id" UUID;

-- CreateTable
CREATE TABLE "planes_comerciales" (
    "id" UUID NOT NULL,
    "clave" "clave_plan" NOT NULL,
    "nombre" TEXT NOT NULL,
    "orden" INTEGER NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "planes_comerciales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "precios_de_plan" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "monto" DECIMAL(12,2) NOT NULL,
    "anunciado_en" TIMESTAMPTZ(3) NOT NULL,
    "vigente_desde" TIMESTAMPTZ(3) NOT NULL,
    "carga_inicial" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "precios_de_plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suscripciones" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "mp_preapproval_id" TEXT NOT NULL,
    "estado_mp" TEXT NOT NULL,
    "monto_en_mp" DECIMAL(12,2) NOT NULL,
    "payer_email" TEXT NOT NULL,
    "creada_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelada_en" TIMESTAMPTZ(3),

    CONSTRAINT "suscripciones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cobros_de_suscripcion" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "suscripcion_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "mp_authorized_payment_id" TEXT NOT NULL,
    "mp_payment_id" TEXT,
    "monto" DECIMAL(12,2) NOT NULL,
    "estado" TEXT NOT NULL,
    "fecha_debito" TIMESTAMPTZ(3) NOT NULL,
    "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cobros_de_suscripcion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "planes_comerciales_clave_key" ON "planes_comerciales"("clave");

-- CreateIndex
CREATE UNIQUE INDEX "suscripciones_mp_preapproval_id_key" ON "suscripciones"("mp_preapproval_id");

-- CreateIndex
CREATE UNIQUE INDEX "cobros_de_suscripcion_mp_authorized_payment_id_key" ON "cobros_de_suscripcion"("mp_authorized_payment_id");

-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "planes_comerciales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "precios_de_plan" ADD CONSTRAINT "precios_de_plan_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "planes_comerciales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suscripciones" ADD CONSTRAINT "suscripciones_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suscripciones" ADD CONSTRAINT "suscripciones_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "planes_comerciales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cobros_de_suscripcion" ADD CONSTRAINT "cobros_de_suscripcion_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cobros_de_suscripcion" ADD CONSTRAINT "cobros_de_suscripcion_suscripcion_id_fkey" FOREIGN KEY ("suscripcion_id") REFERENCES "suscripciones"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cobros_de_suscripcion" ADD CONSTRAINT "cobros_de_suscripcion_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "planes_comerciales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Lo que Prisma no sabe escribir, a mano.

-- El aviso de 30 días de una suba (decisión 3: alcanza a los ya suscriptos)
-- lo exige la base y no sólo `npm run planes:precio`: una fila insertada por
-- otro lado con menos aviso le cobraría de más a un local que no se enteró.
-- La carga inicial es la única excepción, porque no había a quién avisarle.
ALTER TABLE "precios_de_plan" ADD CONSTRAINT "precios_de_plan_aviso_check"
  CHECK ("carga_inicial" OR "vigente_desde" >= "anunciado_en" + interval '30 days');

-- Y la excepción no puede usarse dos veces: sin este índice, marcar
-- carga_inicial = true serviría para meter cualquier suba sin aviso.
CREATE UNIQUE INDEX "precios_de_plan_una_carga_inicial_por_plan"
  ON "precios_de_plan" ("plan_id")
  WHERE "carga_inicial";

-- A lo sumo UNA suscripción no cancelada por local. Índice y no validación de
-- aplicación por lo mismo que `cajas_una_abierta_por_tenant`: dos pestañas
-- apretando "Suscribirme" en el mismo segundo pasan las dos cualquier chequeo
-- previo, y dos PreApproval vivos son dos débitos al mismo dueño — el peor
-- resultado posible del flujo.
CREATE UNIQUE INDEX "suscripciones_una_viva_por_tenant"
  ON "suscripciones" ("tenant_id")
  WHERE "cancelada_en" IS NULL;

-- RLS: la misma policy que toda tabla con tenant_id (test/rls-cobertura.test.ts).
ALTER TABLE "suscripciones" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_aislamiento" ON "suscripciones" FOR ALL
  USING      ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid);

ALTER TABLE "cobros_de_suscripcion" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_aislamiento" ON "cobros_de_suscripcion" FOR ALL
  USING      ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid);

-- `planes_comerciales` y `precios_de_plan` NO llevan RLS ni tenant_id: son el
-- catálogo global de Arándano, igual para todos los locales. Las protege el
-- privilegio: setup-db-roles.sh le revoca INSERT, UPDATE y DELETE al rol de la
-- app, que sólo las lee. Quedan en la lista blanca de test/rls-cobertura.test.ts.

-- La carga inicial: los tres planes con los precios de la landing
-- (app/sitio/datos.ts), en ARS con IVA incluido. Premium no está: es a medida
-- y no se cobra por Mercado Pago. Los ids salen de gen_random_uuid() porque el
-- uuid(7) de schema.prisma lo genera el cliente de Prisma, no la base.
INSERT INTO "planes_comerciales" ("id", "clave", "nombre", "orden") VALUES
  (gen_random_uuid(), 'BASICO',      'Básico',      1),
  (gen_random_uuid(), 'NEGOCIO',     'Negocio',     2),
  (gen_random_uuid(), 'PROFESIONAL', 'Profesional', 3);

INSERT INTO "precios_de_plan" ("id", "plan_id", "monto", "anunciado_en", "vigente_desde", "carga_inicial")
SELECT gen_random_uuid(), p."id", v.monto,
       TIMESTAMPTZ '2026-12-01T00:00:00Z', TIMESTAMPTZ '2026-12-01T00:00:00Z', true
  FROM (VALUES ('BASICO'::"clave_plan",      24900.00),
               ('NEGOCIO'::"clave_plan",     44900.00),
               ('PROFESIONAL'::"clave_plan", 79900.00)) AS v(clave, monto)
  JOIN "planes_comerciales" p ON p."clave" = v.clave;

-- Y lo que NO hace esta migración: tocar `acceso_hasta` de nadie. La columna
-- nace NULL, que es EXENTO, para todo local que ya existe, canario incluido
-- (decisión 10). Sin eso el gate suspendería a su propio canario a los 5 días
-- y el healthcheck se caería.

-- Las tres puertas SECURITY DEFINER del ciclo. Mismo molde que resolver_tenant
-- (prisma/migrations/20260808203015_resolver_tenant/migration.sql, que explica
-- cada línea): STABLE porque no escriben, search_path fijado porque sin él
-- quien llama puede hacer que el cuerpo resuelva `tenants` a una tabla suya, y
-- REVOKE a PUBLIC porque Postgres le da EXECUTE por defecto al crear una
-- función. El GRANT a arandano_app NO va acá —una migración no puede nombrar un
-- rol: corre sobre la shadow database del gate, que no lo tiene—; lo da
-- scripts/setup-db-roles.sh por nombre. Funcionan porque arandano_owner no
-- está sujeto a las policies de sus propias tablas (ninguna tiene FORCE ROW
-- LEVEL SECURITY).

-- resolver_tenant con la fecha de acceso y el plan: la resolución de tenant
-- evalúa el acceso efectivo (lib/suscripcion/acceso.ts) con lo que devuelve
-- ésta. Es una función NUEVA y no un cambio de resolver_tenant: cambiar el
-- RETURNS TABLE de la vieja exige DROP + CREATE, y la imagen que sigue
-- sirviendo durante el deploy la llama con la firma de siempre.
CREATE FUNCTION resolver_tenant_acceso(p_subdominio text)
RETURNS TABLE (id uuid, nombre text, estado estado_tenant, acceso_hasta timestamptz, plan_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT t.id, t.nombre, t.estado, t.acceso_hasta, t.plan_id
    FROM tenants t
   WHERE t.subdominio = p_subdominio;
$$;

REVOKE ALL ON FUNCTION resolver_tenant_acceso(text) FROM PUBLIC;

-- El webhook de Mercado Pago llega al ápex, sin subdominio: el local se
-- resuelve por el id del PreApproval, y RLS esconde `suscripciones` hasta que
-- se sabe el tenant — el mismo huevo y la misma gallina que resolver_tenant.
-- Busca en TODO el historial, canceladas incluidas: un cobro tardío de una
-- suscripción ya reemplazada también se registra y se acredita. Un PreApproval
-- que Arándano no creó devuelve NULL y el webhook lo ignora.
-- El ancho es el del problema: quien no conoce un id de PreApproval no puede
-- preguntar nada, y conocerlo ya es haberlo recibido de Mercado Pago.
CREATE FUNCTION tenant_de_preapproval(p_preapproval_id text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT s.tenant_id
    FROM suscripciones s
   WHERE s.mp_preapproval_id = p_preapproval_id;
$$;

REVOKE ALL ON FUNCTION tenant_de_preapproval(text) FROM PUBLIC;

-- Para el healthcheck: sin credenciales de Mercado Pago, falla sólo si existe
-- algún local NO exento y no suspendido a mano — ese podría quedar suspendido
-- sin forma de pagar. Devuelve un booleano y nada más: la app no aprende
-- cuántos ni cuáles, que es lo que RLS sobre `tenants` le esconde.
CREATE FUNCTION hay_locales_con_cobro()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM tenants
     WHERE acceso_hasta IS NOT NULL AND estado <> 'SUSPENDIDO'
  );
$$;

REVOKE ALL ON FUNCTION hay_locales_con_cobro() FROM PUBLIC;
