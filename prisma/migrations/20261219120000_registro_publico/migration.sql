-- Registro público con prueba de 7 días
-- (docs/superpowers/specs/2026-12-19-registro-publico-design.md, *Datos* y
-- *Funciones*).
--
-- Hasta acá crear un negocio era una operación del owner
-- (scripts/crear-tenant.mts). Esta migración le abre a arandano_app un camino
-- para hacerlo, y el camino es ANGOSTO a propósito: la app no gana ningún
-- privilegio directo sobre `tenants`, `users`, `accounts`, `tenant_modules` ni
-- sobre la tabla nueva. Todo pasa por las cinco funciones SECURITY DEFINER de
-- abajo, y cada una hace exactamente un paso del flujo.

-- CreateTable
CREATE TABLE "registros_pendientes" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "nombre_negocio" TEXT,
    "subdominio" TEXT NOT NULL,
    -- NOT NULL a mano: Prisma no lo emite para una lista (un `Modulo[]` no
    -- puede ser opcional en el schema, pero la columna sale nullable). "Sin
    -- módulos" es '{}', nunca NULL. `prisma migrate diff` no lo lee como
    -- diferencia (verificado con el mismo comando que el gate). Va en el
    -- CREATE y no como ALTER ... SET NOT NULL: el chequeo de migraciones
    -- destructivas marca ese patrón, con razón para una tabla con datos.
    "modulos" "modulo"[] NOT NULL DEFAULT ARRAY[]::"modulo"[],
    "duenio_nombre" TEXT,
    "email" TEXT,
    "password_hash" TEXT,
    "plan_id" UUID,
    "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "vence_en" TIMESTAMPTZ(3) NOT NULL,
    "confirmado_en" TIMESTAMPTZ(3),
    "tenant_id" UUID,

    CONSTRAINT "registros_pendientes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "registros_pendientes_token_hash_key" ON "registros_pendientes"("token_hash");

-- AddForeignKey
ALTER TABLE "registros_pendientes" ADD CONSTRAINT "registros_pendientes_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "planes_comerciales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Lo que Prisma no sabe escribir, a mano.

-- Un mail tiene a lo sumo UN pendiente sin confirmar: registrarse de nuevo
-- reemplaza la fila (último gana). Es además el árbitro del ON CONFLICT de
-- registrar_pendiente, así que dos envíos simultáneos del mismo formulario no
-- terminan en un 500 por la carrera entre buscar y escribir. Las confirmadas
-- quedan afuera: ya tienen el mail en NULL.
CREATE UNIQUE INDEX "registros_pendientes_un_pendiente_por_email"
  ON "registros_pendientes" ("email")
  WHERE "confirmado_en" IS NULL;

-- RLS, aunque la app no tenga ningún privilegio sobre la tabla. La columna se
-- llama tenant_id (el spec la nombra así: es la marca de qué local nació de
-- este token), y test/rls-cobertura.test.ts exige la policy a toda tabla que
-- la tenga, sin excepciones — es lo que hace que ese check no pueda pasar por
-- vacío. No cambia nada para las funciones de abajo, porque arandano_owner no
-- está sujeto a las policies de sus propias tablas (ninguna tiene FORCE), y
-- suma una capa si algún día alguien le devuelve un privilegio a la app: con
-- la GUC de un local vería, como mucho, la fila ya vaciada que creó ese local.
-- Lo que de verdad la protege es el privilegio: scripts/setup-db-roles.sh le
-- revoca a arandano_app lo que el default privilege le da a toda tabla nueva.
ALTER TABLE "registros_pendientes" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_aislamiento" ON "registros_pendientes" FOR ALL
  USING      ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('arandano.tenant_id', true), '')::uuid);


-- Validación del subdominio, replicada de lib/tenant/subdominio.ts.
--
-- Decisión del implementer (el brief la dejaba abierta): se valida TAMBIÉN acá
-- y no sólo en la app. confirmar_registro es la frontera de confianza —corre
-- con los privilegios del owner y la llama el rol de la app—, y lo que se
-- juega no es prolijidad: un tenant llamado `www`, `api` o `stage` toma un
-- host que hoy es de Arándano. La app valida antes de llamar (y es la que da
-- el mensaje legible); esto es lo que hace que un bug en la app no alcance
-- para crear uno. Duplicar la lista tiene un costo, que es que diverja: lo
-- paga test/registro-pendiente.test.ts, que compara las dos listas en las dos
-- direcciones y corre la misma tabla de casos contra las dos validaciones.
--
-- No son SECURITY DEFINER ni las ejecuta la app: las usa confirmar_registro,
-- que ya corre como owner. Sin GRANT en setup-db-roles.sh, a propósito.
CREATE FUNCTION subdominios_reservados()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  -- Misma lista, mismo orden que SUBDOMINIOS_RESERVADOS.
  SELECT ARRAY[
    'www', 'api', 'admin', 'app', 'static', 'assets', 'cdn',
    'mail', 'smtp', 'ftp', 'dev', 'stage', 'ensayo',
    'status', 'docs', 'blog', 'help', 'soporte'
  ]::text[];
$$;

REVOKE ALL ON FUNCTION subdominios_reservados() FROM PUBLIC;

CREATE FUNCTION subdominio_valido(p_subdominio text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  -- `[a-z0-9-]` explícito y no una clase con rangos de la collation: los
  -- rangos de un bracket se comparan por código de carácter, así que `ó` no
  -- entra, igual que en la regex de JavaScript. El minúsculas-y-sin-espacios
  -- de validarSubdominio queda cubierto por la misma regex.
  SELECT p_subdominio IS NOT NULL
     AND length(p_subdominio) BETWEEN 3 AND 63
     AND p_subdominio ~ '^[a-z0-9-]+$'
     AND left(p_subdominio, 1) <> '-'
     AND right(p_subdominio, 1) <> '-'
     AND NOT (p_subdominio = ANY (subdominios_reservados()));
$$;

REVOKE ALL ON FUNCTION subdominio_valido(text) FROM PUBLIC;


-- Argumento obligatorio ausente: NULL o vacío después de trim. Es un bug de
-- quien llama (la app valida el formulario antes), no un caso esperado, así
-- que es excepción y no resultado —el mismo criterio que p_dias_trial en
-- confirmar_registro—. Sin esto, un token vacío o un mail NULL entraban como
-- fila válida: un pendiente sin mail no lo reemplaza nadie, y un token_hash ''
-- lo confirma cualquiera que mande ''. Owner-only como subdominio_valido: la
-- llaman las funciones de abajo, que ya corren como owner. Sin GRANT.
CREATE FUNCTION exigir_argumento(p_nombre text, p_valor text)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_valor IS NULL OR btrim(p_valor) = '' THEN
    RAISE EXCEPTION 'argumento obligatorio vacío: %', p_nombre
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION exigir_argumento(text, text) FROM PUBLIC;


-- Las cinco puertas. Mismo molde que resolver_tenant
-- (prisma/migrations/20260808203015_resolver_tenant/migration.sql, que explica
-- cada línea): SECURITY DEFINER, search_path fijado porque sin él quien llama
-- puede hacer que el cuerpo resuelva `tenants` a una tabla suya, y REVOKE a
-- PUBLIC porque Postgres le da EXECUTE por defecto al crear una función. El
-- GRANT a arandano_app NO va acá —una migración no puede nombrar un rol: corre
-- sobre la shadow database del gate, que no lo tiene—; lo da
-- scripts/setup-db-roles.sh por nombre.
--
-- Devuelven resultados y no excepciones para los casos esperados (spec,
-- *Errores*): una excepción es un 500 de verdad.
--
-- Las que comparan mails lo hacen en minúsculas de los dos lados: la app ya
-- normaliza antes de llamar, y Better Auth guarda `users.email` en minúsculas,
-- pero un local dado de alta a mano antes del fix de crear-tenant.mts podría
-- tener un dueño en mayúsculas, y ése no puede abrir una segunda prueba.

-- ¿Existe un local con este subdominio? Revela lo mismo que visitar la URL, y
-- nada más. Los pendientes NO reservan: el primero que confirma gana.
CREATE FUNCTION subdominio_disponible(p_subdominio text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM tenants t WHERE t.subdominio = p_subdominio);
$$;

REVOKE ALL ON FUNCTION subdominio_disponible(text) FROM PUBLIC;

-- Guarda el alta hasta que la persona confirme el mail.
--
-- Si el mail ya es DUENO de algún local, NO inserta y devuelve el subdominio
-- de ese local (el más antiguo, si tiene varios): un mail es una prueba, y la
-- app le manda el mail de "ya tenés un negocio" con el link a su login. Ese
-- subdominio es para el MAIL, nunca para la respuesta HTTP: la pantalla tiene
-- que ser idéntica en los dos casos (anti-enumeración, ver el spec).
--
-- Purga acá, sin job: los vencidos hace más de 7 días, confirmados o no.
CREATE FUNCTION registrar_pendiente(
  p_token_hash text,
  p_nombre_negocio text,
  p_subdominio text,
  p_modulos modulo[],
  p_duenio_nombre text,
  p_email text,
  p_password_hash text,
  p_plan_id uuid
)
RETURNS TABLE (id uuid, ya_tiene_negocio boolean, subdominio_existente text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_email text := lower(p_email);
  v_existente text;
  v_id uuid;
BEGIN
  PERFORM exigir_argumento('p_token_hash', p_token_hash);
  PERFORM exigir_argumento('p_nombre_negocio', p_nombre_negocio);
  PERFORM exigir_argumento('p_subdominio', p_subdominio);
  PERFORM exigir_argumento('p_duenio_nombre', p_duenio_nombre);
  PERFORM exigir_argumento('p_email', p_email);
  PERFORM exigir_argumento('p_password_hash', p_password_hash);

  DELETE FROM registros_pendientes WHERE vence_en < now() - interval '7 days';

  SELECT t.subdominio INTO v_existente
    FROM users u
    JOIN tenants t ON t.id = u.tenant_id
   WHERE lower(u.email) = v_email AND u.rol = 'DUENO'
   ORDER BY t.creado_en, t.id
   LIMIT 1;
  IF FOUND THEN
    RETURN QUERY SELECT NULL::uuid, true, v_existente;
    RETURN;
  END IF;

  -- Último gana: el pendiente sin confirmar del mismo mail se reemplaza
  -- entero, id incluido —es otra alta, con otro token—. Upsert sobre el índice
  -- parcial y no DELETE + INSERT, para que dos envíos simultáneos no choquen.
  INSERT INTO registros_pendientes AS rp (
    id, token_hash, nombre_negocio, subdominio, modulos, duenio_nombre,
    email, password_hash, plan_id, creado_en, vence_en
  ) VALUES (
    gen_random_uuid(), p_token_hash, p_nombre_negocio, p_subdominio,
    coalesce(p_modulos, '{}'), p_duenio_nombre, v_email, p_password_hash,
    p_plan_id, now(), now() + interval '24 hours'
  )
  ON CONFLICT (email) WHERE confirmado_en IS NULL DO UPDATE SET
    id = EXCLUDED.id,
    token_hash = EXCLUDED.token_hash,
    nombre_negocio = EXCLUDED.nombre_negocio,
    subdominio = EXCLUDED.subdominio,
    modulos = EXCLUDED.modulos,
    duenio_nombre = EXCLUDED.duenio_nombre,
    password_hash = EXCLUDED.password_hash,
    plan_id = EXCLUDED.plan_id,
    creado_en = EXCLUDED.creado_en,
    vence_en = EXCLUDED.vence_en
  RETURNING rp.id INTO v_id;

  RETURN QUERY SELECT v_id, false, NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION registrar_pendiente(text, text, text, modulo[], text, text, text, uuid) FROM PUBLIC;

-- "No me llegó el mail". La app genera un token nuevo y pasa su hash.
--   ya_tiene_negocio — el mail es dueño: la app manda el mail de "ya tenés un
--                      negocio" (subdominio para el mail, nunca para la
--                      respuesta HTTP, igual que arriba).
--   rotado           — había un pendiente VIVO sin confirmar: se le pisa el
--                      token (el viejo deja de servir) y se le renueva el
--                      vencimiento.
--   nada             — no hay nada que reenviar. Un pendiente ya vencido
--                      tampoco revive: el link vencido se resuelve
--                      registrándose de nuevo, que es lo que dice su pantalla.
CREATE FUNCTION reenviar_confirmacion(p_email text, p_token_hash_nuevo text)
RETURNS TABLE (accion text, id uuid, subdominio text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_email text := lower(p_email);
  v_existente text;
  v_id uuid;
  v_subdominio text;
BEGIN
  PERFORM exigir_argumento('p_email', p_email);
  PERFORM exigir_argumento('p_token_hash_nuevo', p_token_hash_nuevo);

  SELECT t.subdominio INTO v_existente
    FROM users u
    JOIN tenants t ON t.id = u.tenant_id
   WHERE lower(u.email) = v_email AND u.rol = 'DUENO'
   ORDER BY t.creado_en, t.id
   LIMIT 1;
  IF FOUND THEN
    RETURN QUERY SELECT 'ya_tiene_negocio'::text, NULL::uuid, v_existente;
    RETURN;
  END IF;

  UPDATE registros_pendientes rp
     SET token_hash = p_token_hash_nuevo,
         vence_en = now() + interval '24 hours'
   WHERE rp.email = v_email
     AND rp.confirmado_en IS NULL
     AND rp.vence_en > now()
  RETURNING rp.id, rp.subdominio INTO v_id, v_subdominio;
  IF FOUND THEN
    RETURN QUERY SELECT 'rotado'::text, v_id, v_subdominio;
    RETURN;
  END IF;

  RETURN QUERY SELECT 'nada'::text, NULL::uuid, NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION reenviar_confirmacion(text, text) FROM PUBLIC;

-- Qué hay detrás de un token, sin tocar nada: la usa el GET de
-- /registro/confirmar para mostrar qué se va a crear (el GET no confirma: los
-- escáneres de links del correo lo abren antes que la persona).
--   inexistente | confirmado | vencido | pendiente
-- `confirmado` gana sobre `vencido`: un segundo click después del vencimiento
-- igual tiene que llevar al login de su local (y confirmar_registro da
-- ya_confirmado en el mismo caso). La fila confirmada ya no tiene nombre: se
-- vació al confirmar.
CREATE FUNCTION registro_por_token(p_token_hash text)
RETURNS TABLE (estado text, nombre_negocio text, subdominio text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
           WHEN rp.id IS NULL THEN 'inexistente'
           WHEN rp.confirmado_en IS NOT NULL THEN 'confirmado'
           WHEN rp.vence_en <= now() THEN 'vencido'
           ELSE 'pendiente'
         END,
         rp.nombre_negocio,
         rp.subdominio
    FROM (SELECT 1) AS uno
    LEFT JOIN registros_pendientes rp ON rp.token_hash = p_token_hash;
$$;

REVOKE ALL ON FUNCTION registro_por_token(text) FROM PUBLIC;

-- Crea el negocio. Todo en la transacción de quien llama, con la fila del
-- pendiente bloqueada (FOR UPDATE): dos clicks simultáneos sobre el mismo link
-- se serializan, y el segundo ve `confirmado_en` y da ya_confirmado.
--
--   inexistente         — ningún pendiente con ese token (o el token rotó).
--   ya_confirmado       — con el subdominio de la fila: la app manda al login.
--   vencido
--   subdominio_invalido — el subdominio efectivo no cumple el formato o está
--                         reservado (ver subdominio_valido arriba). La fila
--                         queda intacta: se puede reintentar con otro.
--   subdominio_tomado   — otro local confirmó antes con ese subdominio (los
--                         pendientes no reservan). La fila queda intacta: un
--                         reintento con p_subdominio_nuevo confirma en el
--                         acto, porque el token ya prueba que el mail es suyo.
--   ok                  — con el mail y el plan elegido, para el redirect al
--                         login (mail precargado, `siguiente` a /suscripcion).
--
-- p_subdominio_nuevo NULL usa el subdominio guardado. p_dias_trial viene de
-- DIAS_DE_TRIAL (lib/suscripcion/acceso.ts), igual que en crear-tenant.mts:
-- una sola fuente.
--
-- Las filas que crea son las mismas que crear-tenant.mts más la credencial que
-- después agrega definir-clave.mts, con el formato de Better Auth
-- (sign-up.mjs → linkAccount): provider_id 'credential', account_id = id del
-- usuario, password = el hash de ctx.password.hash. `email_verificado` en true
-- porque acá sí se verificó: el token llegó por mail. El plan elegido NO se le
-- asigna al tenant —`tenants.plan_id` es el plan que paga, NULL hasta que se
-- suscribe—: el negocio nace en prueba igual.
CREATE FUNCTION confirmar_registro(p_token_hash text, p_subdominio_nuevo text, p_dias_trial integer)
RETURNS TABLE (resultado text, subdominio text, email text, plan_id uuid)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_fila registros_pendientes%ROWTYPE;
  v_subdominio text;
  v_tenant uuid;
  v_usuario uuid;
  v_restriccion text;
BEGIN
  -- Un número de días ausente o no positivo es un bug de quien llama, no un
  -- caso esperado: un local que nace vencido. Excepción, no resultado.
  IF p_dias_trial IS NULL OR p_dias_trial < 1 THEN
    RAISE EXCEPTION 'confirmar_registro: p_dias_trial tiene que ser positivo (llegó %)', p_dias_trial
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM exigir_argumento('p_token_hash', p_token_hash);

  SELECT * INTO v_fila
    FROM registros_pendientes rp
   WHERE rp.token_hash = p_token_hash
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'inexistente'::text, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_fila.confirmado_en IS NOT NULL THEN
    RETURN QUERY SELECT 'ya_confirmado'::text, v_fila.subdominio, NULL::text, v_fila.plan_id;
    RETURN;
  END IF;

  IF v_fila.vence_en <= now() THEN
    RETURN QUERY SELECT 'vencido'::text, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  v_subdominio := coalesce(p_subdominio_nuevo, v_fila.subdominio);
  IF NOT subdominio_valido(v_subdominio) THEN
    RETURN QUERY SELECT 'subdominio_invalido'::text, v_subdominio, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  -- El unique de tenants.subdominio es la defensa real contra la carrera:
  -- chequear antes con subdominio_disponible deja una ventana. El bloque con
  -- EXCEPTION es un subtransaction, así que el fallo no aborta la transacción
  -- de quien llama y la fila del pendiente queda como estaba. Sólo se traduce
  -- la violación de ESE índice; cualquier otra es un bug y se relanza.
  BEGIN
    INSERT INTO tenants (id, subdominio, nombre, estado, acceso_hasta, creado_en, actualizado_en)
    VALUES (gen_random_uuid(), v_subdominio, v_fila.nombre_negocio, 'TRIAL',
            now() + make_interval(days => p_dias_trial), now(), now())
    RETURNING tenants.id INTO v_tenant;
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_restriccion = CONSTRAINT_NAME;
    IF v_restriccion = 'tenants_subdominio_key' THEN
      RETURN QUERY SELECT 'subdominio_tomado'::text, v_subdominio, NULL::text, NULL::uuid;
      RETURN;
    END IF;
    RAISE;
  END;

  INSERT INTO users (id, tenant_id, nombre, email, rol, email_verificado, creado_en, actualizado_en)
  VALUES (gen_random_uuid(), v_tenant, v_fila.duenio_nombre, v_fila.email, 'DUENO', true, now(), now())
  RETURNING users.id INTO v_usuario;

  INSERT INTO accounts (id, tenant_id, user_id, account_id, provider_id, password, creado_en, actualizado_en)
  VALUES (gen_random_uuid(), v_tenant, v_usuario, v_usuario::text, 'credential',
          v_fila.password_hash, now(), now());

  INSERT INTO tenant_modules (tenant_id, modulo, activado_en)
  SELECT DISTINCT v_tenant, m, now()
    FROM unnest(v_fila.modulos) AS m;

  -- La fila no se borra: se vacía. Quedan el token, el subdominio efectivo,
  -- confirmado_en y tenant_id, para que un segundo click lleve al login
  -- correcto sin guardar datos personales; la purga de registrar_pendiente
  -- se la lleva a los 7 días de vencida.
  UPDATE registros_pendientes rp
     SET email = NULL,
         duenio_nombre = NULL,
         nombre_negocio = NULL,
         password_hash = NULL,
         subdominio = v_subdominio,
         confirmado_en = now(),
         tenant_id = v_tenant
   WHERE rp.id = v_fila.id;

  RETURN QUERY SELECT 'ok'::text, v_subdominio, v_fila.email, v_fila.plan_id;
END;
$$;

REVOKE ALL ON FUNCTION confirmar_registro(text, text, integer) FROM PUBLIC;
