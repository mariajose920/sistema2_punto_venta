-- PERMISOS. Ejecutar completo en Supabase > SQL Editor.
-- No borra datos ni políticas existentes: solo agrega restricciones.
--   1. El público ve del producto solo lo que muestra el catálogo (no el precio de compra).
--   2. Con sesión, solo trabaja quien esté en "Usuario" y activo.
--   3. Solo un administrador crea, cambia o borra usuarios.
--   4. Anular, reactivar y entregar pedidos exige sesión.
-- Para deshacer, ver el final del archivo.

BEGIN;

-- Seguro: si no hay un administrador activo, no se cambia nada.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public."Usuario" WHERE rol::text = 'admin' AND activo) THEN
    RAISE EXCEPTION 'No hay un administrador activo en la tabla Usuario. No se cambió nada.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.es_usuario_activo()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public."Usuario" WHERE id = auth.uid() AND activo) $$;

CREATE OR REPLACE FUNCTION public.es_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public."Usuario" WHERE id = auth.uid() AND activo AND rol::text = 'admin') $$;

-- 1. Público: solo las columnas del catálogo.
REVOKE SELECT, INSERT, UPDATE, DELETE ON public."Producto" FROM anon;
GRANT SELECT (id, nombre, categoria, precio_venta_publico, stock_actual, imagen_url, contenido, unidad_medida)
  ON public."Producto" TO anon;

-- 2. Con sesión: solo personal activo, en todas las tablas.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'Usuario' LOOP
    EXECUTE format('DROP POLICY IF EXISTS solo_personal_activo ON public.%I', t.tablename);
    EXECUTE format(
      'CREATE POLICY solo_personal_activo ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
       USING (public.es_usuario_activo()) WITH CHECK (public.es_usuario_activo())', t.tablename);
  END LOOP;
END $$;

-- 3. Usuarios.
DROP POLICY IF EXISTS usuario_leer_restringido ON public."Usuario";
CREATE POLICY usuario_leer_restringido ON public."Usuario" AS RESTRICTIVE
  FOR SELECT TO authenticated USING (id = auth.uid() OR public.es_usuario_activo());

DROP POLICY IF EXISTS usuario_crear_solo_admin ON public."Usuario";
CREATE POLICY usuario_crear_solo_admin ON public."Usuario" AS RESTRICTIVE
  FOR INSERT TO authenticated WITH CHECK (public.es_admin());

DROP POLICY IF EXISTS usuario_cambiar_solo_admin ON public."Usuario";
CREATE POLICY usuario_cambiar_solo_admin ON public."Usuario" AS RESTRICTIVE
  FOR UPDATE TO authenticated USING (public.es_admin()) WITH CHECK (public.es_admin());

DROP POLICY IF EXISTS usuario_borrar_solo_admin ON public."Usuario";
CREATE POLICY usuario_borrar_solo_admin ON public."Usuario" AS RESTRICTIVE
  FOR DELETE TO authenticated USING (public.es_admin());

-- 4. Funciones: sin acceso anónimo.
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS firma FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('inactivar_venta', 'reactivar_venta', 'procesar_entrega_pedido')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM public, anon', f.firma);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.firma);
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- REVISIÓN: mira esta tabla al terminar.
SELECT 'cuenta' AS tipo, email AS nombre, rol::text || CASE WHEN activo THEN ' (activa)' ELSE ' (inactiva)' END AS detalle
FROM public."Usuario"
UNION ALL
SELECT 'tabla SIN proteccion', tablename, 'RLS desactivado'
FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity
UNION ALL
SELECT 'accion automatica al registrarse', tgname, tgfoid::regproc::text
FROM pg_trigger WHERE tgrelid = 'auth.users'::regclass AND NOT tgisinternal;

-- PARA DESHACER (copiar sin los guiones y ejecutar):
-- DO $$ DECLARE p record; BEGIN
--   FOR p IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public'
--     AND policyname IN ('solo_personal_activo','usuario_leer_restringido','usuario_crear_solo_admin',
--                        'usuario_cambiar_solo_admin','usuario_borrar_solo_admin')
--   LOOP EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename); END LOOP;
-- END $$;
-- GRANT SELECT ON public."Producto" TO anon;
