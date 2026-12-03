-- Funciones por plan: qué da cada plan (bot, ARCA, reportes, cuántos
-- usuarios) vive en la base, para poder moverlo sin deploy.
-- Todo aditivo: un enum, tres tablas nuevas y dos funciones de trigger;
-- ninguna columna existente se toca.
-- docs/superpowers/specs/2026-12-03-funciones-por-plan-design.md, decisiones
-- 1, 2, 7 y 12.

-- CreateEnum
CREATE TYPE "tipo_funcion" AS ENUM ('INTERRUPTOR', 'CANTIDAD');

-- CreateTable
CREATE TABLE "funciones" (
    "clave" TEXT NOT NULL,
    "tipo" "tipo_funcion" NOT NULL,
    "rotulo" TEXT NOT NULL,
    "orden" INTEGER NOT NULL,

    CONSTRAINT "funciones_pkey" PRIMARY KEY ("clave")
);

-- CreateTable
CREATE TABLE "funciones_de_plan" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "funcion" TEXT NOT NULL,
    "valor" INTEGER,
    "anunciado_en" TIMESTAMPTZ(3) NOT NULL,
    "vigente_desde" TIMESTAMPTZ(3) NOT NULL,
    "carga_inicial" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "funciones_de_plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "excepciones_de_funcion" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "funcion" TEXT NOT NULL,
    "valor" INTEGER,
    "creada_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "quitada_en" TIMESTAMPTZ(3),

    CONSTRAINT "excepciones_de_funcion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "funciones_de_plan_plan_id_funcion_vigente_desde_idx" ON "funciones_de_plan"("plan_id", "funcion", "vigente_desde");

-- AddForeignKey
ALTER TABLE "funciones_de_plan" ADD CONSTRAINT "funciones_de_plan_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "planes_comerciales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "funciones_de_plan" ADD CONSTRAINT "funciones_de_plan_funcion_fkey" FOREIGN KEY ("funcion") REFERENCES "funciones"("clave") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excepciones_de_funcion" ADD CONSTRAINT "excepciones_de_funcion_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excepciones_de_funcion" ADD CONSTRAINT "excepciones_de_funcion_funcion_fkey" FOREIGN KEY ("funcion") REFERENCES "funciones"("clave") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Lo que Prisma no sabe escribir, a mano.

-- El valor tiene que ser del tipo de la función: un interruptor es 0 o 1 y
-- nunca NULL (un NULL leído como "ilimitado" prendería la función); una
-- cantidad es ≥ 0, o NULL = ilimitado. Trigger y no CHECK porque el tipo vive
-- en otra tabla (`funciones`), y un CHECK no puede mirarla. Mismo error que un
-- CHECK (23514), así quien llama no distingue cómo se hizo cumplir.
--
-- SECURITY INVOKER (el default) a propósito: no saltea nada, corre con los
-- privilegios de quien inserta, que es el owner — la app no puede escribir
-- estas tablas (setup-db-roles.sh). search_path fijado por lo mismo que en
-- resolver_tenant, y REVOKE a PUBLIC porque nadie tiene por qué llamarla: un
-- trigger no pide EXECUTE al dispararse.
CREATE FUNCTION validar_valor_de_funcion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tipo tipo_funcion;
BEGIN
  SELECT f.tipo INTO v_tipo FROM funciones f WHERE f.clave = NEW.funcion;
  -- Función inexistente: la rechaza la FK, con su propio código (23503).
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF v_tipo = 'INTERRUPTOR' AND (NEW.valor IS NULL OR NEW.valor NOT IN (0, 1)) THEN
    RAISE EXCEPTION 'la función % es un interruptor: el valor es 0 o 1, no %',
      NEW.funcion, coalesce(NEW.valor::text, 'NULL')
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_tipo = 'CANTIDAD' AND NEW.valor < 0 THEN
    RAISE EXCEPTION 'la función % es una cantidad: el valor es ≥ 0 o NULL (ilimitado), no %',
      NEW.funcion, NEW.valor
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION validar_valor_de_funcion() FROM PUBLIC;

CREATE TRIGGER "funciones_de_plan_validar_valor"
  BEFORE INSERT OR UPDATE ON "funciones_de_plan"
  FOR EACH ROW EXECUTE FUNCTION validar_valor_de_funcion();

CREATE TRIGGER "excepciones_de_funcion_validar_valor"
  BEFORE INSERT OR UPDATE ON "excepciones_de_funcion"
  FOR EACH ROW EXECUTE FUNCTION validar_valor_de_funcion();

-- El aviso de un recorte (decisión 7). Bajar un límite o apagar una función en
-- un plan que ya se paga es, para el que paga, una suba de precio: lleva los
-- mismos 30 días que exige `precios_de_plan_aviso_check`. Dar algo rige ya.
-- Lo exige la base y no sólo `npm run planes:funcion`, por lo mismo que el
-- CHECK de precios: una fila insertada por otro lado le sacaría algo a un
-- local que no se enteró.
--
-- "Recorte" se mide contra lo que regiría en la fecha de la fila nueva (la de
-- `vigente_desde` más reciente hasta esa fecha), no contra lo de hoy: si ya
-- hay un recorte programado, repetir ese valor más adelante no recorta nada.
-- NULL es ilimitado, el mayor de todos: NULL → número es recorte, número →
-- NULL no. Para un interruptor 1 → 0 es recorte, por la misma comparación.
--
-- Y se mira también la fila programada que sigue: una suba intercalada antes
-- de ella la convierte en recorte (8 hoy, 5 en 10 días = sacarle 3 usuarios
-- con 10 días de aviso). Si esa fila no tiene sus 30 días, la suba no entra.
--
-- La carga inicial no se mide: no había a quién avisarle, y el índice único
-- de abajo impide reusar la excepción.
CREATE FUNCTION valor_de_funcion_recorta(anterior integer, nuevo integer)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN nuevo IS NULL THEN false     -- pasar a ilimitado nunca recorta
    WHEN anterior IS NULL THEN true   -- de ilimitado a un número, siempre
    ELSE nuevo < anterior
  END;
$$;

REVOKE ALL ON FUNCTION valor_de_funcion_recorta(integer, integer) FROM PUBLIC;

CREATE FUNCTION exigir_aviso_de_recorte()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_anterior funciones_de_plan;
  v_siguiente funciones_de_plan;
BEGIN
  IF NEW.carga_inicial THEN
    RETURN NEW;
  END IF;

  -- Dos altas simultáneas para el mismo plan y función se verían cada una sin
  -- la otra, y entre las dos podrían armar el recorte intercalado de arriba.
  -- Las serializa un lock de transacción por (plan, función).
  PERFORM pg_advisory_xact_lock(hashtext('funciones_de_plan:' || NEW.plan_id::text || ':' || NEW.funcion));

  SELECT * INTO v_anterior
    FROM funciones_de_plan
   WHERE plan_id = NEW.plan_id AND funcion = NEW.funcion AND id <> NEW.id
     AND vigente_desde <= NEW.vigente_desde
   ORDER BY vigente_desde DESC, anunciado_en DESC
   LIMIT 1;

  IF FOUND
     AND valor_de_funcion_recorta(v_anterior.valor, NEW.valor)
     AND NEW.vigente_desde < NEW.anunciado_en + interval '30 days' THEN
    RAISE EXCEPTION 'recortar % de % a % pide 30 días de aviso: vigente_desde tiene que ser >= %',
      NEW.funcion, coalesce(v_anterior.valor::text, 'ilimitado'), NEW.valor,
      NEW.anunciado_en + interval '30 days'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_siguiente
    FROM funciones_de_plan
   WHERE plan_id = NEW.plan_id AND funcion = NEW.funcion AND id <> NEW.id
     AND vigente_desde > NEW.vigente_desde
   ORDER BY vigente_desde ASC, anunciado_en ASC
   LIMIT 1;

  IF FOUND
     AND NOT v_siguiente.carga_inicial
     AND valor_de_funcion_recorta(NEW.valor, v_siguiente.valor)
     AND v_siguiente.vigente_desde < v_siguiente.anunciado_en + interval '30 days' THEN
    RAISE EXCEPTION 'con % en %, la fila programada para % pasa a recortar sin 30 días de aviso',
      coalesce(NEW.valor::text, 'ilimitado'), NEW.funcion, v_siguiente.vigente_desde
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION exigir_aviso_de_recorte() FROM PUBLIC;

-- AFTER y no BEFORE el validador de valor: los triggers BEFORE del mismo
-- evento corren por orden alfabético, y es más claro que un valor inválido
-- falle por inválido antes que por recorte. Con BEFORE y este nombre
-- ("..._aviso" < "..._validar") correría primero, así que va como AFTER: para
-- entonces la fila ya pasó la validación, y una excepción acá igual deshace
-- el INSERT.
CREATE TRIGGER "funciones_de_plan_aviso_de_recorte"
  AFTER INSERT OR UPDATE ON "funciones_de_plan"
  FOR EACH ROW EXECUTE FUNCTION exigir_aviso_de_recorte();

-- Una sola carga inicial por plan y función: sin este índice, marcar
-- carga_inicial = true serviría para meter cualquier recorte sin aviso. Mismo
-- motivo que `precios_de_plan_una_carga_inicial_por_plan`.
CREATE UNIQUE INDEX "funciones_de_plan_una_carga_inicial"
  ON "funciones_de_plan" ("plan_id", "funcion")
  WHERE "carga_inicial";

-- Una sola excepción sin quitar por local y función. Si hubiera dos, cuál gana
-- dependería del orden de lectura. Quitar una es poner quitada_en: la fila
-- queda como historial de qué se le dio a ese local y cuándo.
CREATE UNIQUE INDEX "excepciones_de_funcion_una_viva"
  ON "excepciones_de_funcion" ("tenant_id", "funcion")
  WHERE "quitada_en" IS NULL;

-- RLS: la misma policy que toda tabla con tenant_id
-- (test/rls-cobertura.test.ts). La app lee las excepciones de su local con la
-- GUC de siempre. Escribir no puede, ni las propias: un local no se da su
-- propia excepción. Eso no lo resuelve la policy —el WITH CHECK dejaría pasar
-- una fila de su propio tenant— sino el privilegio: setup-db-roles.sh le
-- revoca INSERT, UPDATE y DELETE a arandano_app. Las escribe el owner, con
-- `npm run planes:excepcion`.
ALTER TABLE "excepciones_de_funcion" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_aislamiento" ON "excepciones_de_funcion" FOR ALL
  USING      ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid);

-- `funciones` y `funciones_de_plan` NO llevan RLS ni tenant_id: son catálogo
-- global, igual para todos los locales, como `planes_comerciales` y
-- `precios_de_plan`. Las protege el privilegio (setup-db-roles.sh) y quedan
-- en la lista blanca de test/rls-cobertura.test.ts.

-- La carga inicial: el catálogo y los valores de la página de precios de hoy
-- (spec, *Valores iniciales*). "Ventas, stock y caja" y "Catálogo público"
-- van como interruptores prendidos en todos los planes para que ninguna línea
-- de la página quede escrita a mano (decisión 8). Premium no tiene filas: es a
-- medida. Las fechas son las de la carga inicial de precios.
INSERT INTO "funciones" ("clave", "tipo", "rotulo", "orden") VALUES
  ('usuarios',          'CANTIDAD',    '{n} usuarios',         10),
  ('ventas_stock_caja', 'INTERRUPTOR', 'Ventas, stock y caja', 20),
  ('catalogo_publico',  'INTERRUPTOR', 'Catálogo público',     30),
  ('bot',               'INTERRUPTOR', 'Bot de WhatsApp',      40),
  ('reportes',          'INTERRUPTOR', 'Reportes',             50),
  ('arca',              'INTERRUPTOR', 'Facturación ARCA',     60);

INSERT INTO "funciones_de_plan" ("id", "plan_id", "funcion", "valor", "anunciado_en", "vigente_desde", "carga_inicial")
SELECT gen_random_uuid(), p."id", v.funcion, v.valor,
       TIMESTAMPTZ '2026-12-01T00:00:00Z', TIMESTAMPTZ '2026-12-01T00:00:00Z', true
  FROM (VALUES
          ('BASICO'::"clave_plan",      'usuarios',           3),
          ('NEGOCIO'::"clave_plan",     'usuarios',           5),
          ('PROFESIONAL'::"clave_plan", 'usuarios',          15),
          ('BASICO'::"clave_plan",      'ventas_stock_caja',  1),
          ('NEGOCIO'::"clave_plan",     'ventas_stock_caja',  1),
          ('PROFESIONAL'::"clave_plan", 'ventas_stock_caja',  1),
          ('BASICO'::"clave_plan",      'catalogo_publico',   1),
          ('NEGOCIO'::"clave_plan",     'catalogo_publico',   1),
          ('PROFESIONAL'::"clave_plan", 'catalogo_publico',   1),
          ('BASICO'::"clave_plan",      'bot',                0),
          ('NEGOCIO'::"clave_plan",     'bot',                1),
          ('PROFESIONAL'::"clave_plan", 'bot',                1),
          ('BASICO'::"clave_plan",      'reportes',           0),
          ('NEGOCIO'::"clave_plan",     'reportes',           1),
          ('PROFESIONAL'::"clave_plan", 'reportes',           1),
          ('BASICO'::"clave_plan",      'arca',               0),
          ('NEGOCIO'::"clave_plan",     'arca',               0),
          ('PROFESIONAL'::"clave_plan", 'arca',               1)
       ) AS v(clave, funcion, valor)
  JOIN "planes_comerciales" p ON p."clave" = v.clave;
