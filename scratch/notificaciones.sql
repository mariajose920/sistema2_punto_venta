-- AVISOS Y NOTIFICACIONES (campanita). Ejecutar COMPLETO en Supabase > SQL Editor. No borra datos.
-- Crea: bandeja de avisos, suscripciones de celulares, y los avisos automáticos (pocos y útiles).

-- Extensiones para enviar al servidor y programar el resumen diario (si ya existen, no pasa nada).
DO $$ BEGIN CREATE EXTENSION IF NOT EXISTS pg_net; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'pg_net no disponible: %', SQLERRM; END $$;
DO $$ BEGIN CREATE EXTENSION IF NOT EXISTS pg_cron; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'pg_cron no disponible: %', SQLERRM; END $$;

-- ───────────────────────── Tablas ─────────────────────────
CREATE TABLE IF NOT EXISTS public."Aviso" (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  audiencia text NOT NULL CHECK (audiencia IN ('admin', 'staff', 'usuario', 'cliente')),
  -- admin = solo administradoras; staff = administradoras + cajeras con alguno de "permisos_alguno";
  -- usuario = una persona; cliente = público del catálogo (sin cuenta)
  usuario_id uuid,
  permisos_alguno text[],
  origen_id uuid,             -- quién lo causó (no se le avisa a esa persona)
  tipo text NOT NULL,
  titulo text NOT NULL,
  cuerpo text NOT NULL,
  url text NOT NULL DEFAULT '/',
  enviado_at timestamptz,     -- cuándo se mandó al celular (evita repetir)
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS aviso_creado_idx ON public."Aviso"(created_at DESC);

CREATE TABLE IF NOT EXISTS public."AvisoLectura" (
  usuario_id uuid PRIMARY KEY,
  visto_hasta timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public."PushSuscripcion" (
  endpoint text PRIMARY KEY,
  p256dh text NOT NULL,
  auth text NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('staff', 'cliente')),
  usuario_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public."ActividadCajera" (
  usuario_id uuid NOT NULL,
  producto_id uuid NOT NULL,
  dia date NOT NULL,
  PRIMARY KEY (usuario_id, producto_id, dia)
);

ALTER TABLE public."Aviso" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AvisoLectura" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PushSuscripcion" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ActividadCajera" ENABLE ROW LEVEL SECURITY;

-- Las suscripciones y la actividad solo las maneja el servidor (sin permisos para nadie más).
REVOKE ALL ON public."PushSuscripcion", public."ActividadCajera" FROM anon, authenticated;

REVOKE ALL ON public."Aviso" FROM anon, authenticated;
GRANT SELECT (id, audiencia, tipo, titulo, cuerpo, url, created_at, usuario_id, origen_id, permisos_alguno)
  ON public."Aviso" TO authenticated;
GRANT SELECT (id, audiencia, tipo, titulo, cuerpo, url, created_at) ON public."Aviso" TO anon;

REVOKE ALL ON public."AvisoLectura" FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public."AvisoLectura" TO authenticated;

-- ───────────────────────── Quién ve qué ─────────────────────────
CREATE OR REPLACE FUNCTION public.es_admin_activo()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public."Usuario" WHERE id = auth.uid() AND activo AND rol::text = 'admin') $$;

DROP POLICY IF EXISTS aviso_personal ON public."Aviso";
CREATE POLICY aviso_personal ON public."Aviso" FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM public."Usuario" WHERE id = auth.uid() AND activo)
  AND COALESCE(origen_id <> auth.uid(), true)
  AND (
    (audiencia = 'admin' AND public.es_admin_activo())
    OR (audiencia = 'staff' AND (
          permisos_alguno IS NULL
          OR public.es_admin_activo()
          OR EXISTS (SELECT 1 FROM unnest(permisos_alguno) p WHERE public.tiene_permiso(p))))
    OR (audiencia = 'usuario' AND usuario_id = auth.uid())
    OR audiencia = 'cliente'
  )
);

DROP POLICY IF EXISTS aviso_publico ON public."Aviso";
CREATE POLICY aviso_publico ON public."Aviso" FOR SELECT TO anon USING (audiencia = 'cliente');

DROP POLICY IF EXISTS lectura_propia ON public."AvisoLectura";
CREATE POLICY lectura_propia ON public."AvisoLectura" FOR ALL TO authenticated
  USING (usuario_id = auth.uid()) WITH CHECK (usuario_id = auth.uid());

-- ───────────────────────── Envío al celular ─────────────────────────
-- Cada aviso nuevo le pide al servidor que lo mande (el servidor revisa que exista y lo manda una sola vez).
CREATE OR REPLACE FUNCTION public.enviar_aviso_push()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  BEGIN
    PERFORM net.http_post(
      url := 'https://sistema2-punto-venta.vercel.app/api/push/enviar',
      body := jsonb_build_object('aviso_id', NEW.id),
      headers := '{"Content-Type": "application/json"}'::jsonb,
      timeout_milliseconds := 5000
    );
  EXCEPTION WHEN OTHERS THEN
    NULL; -- si no se puede enviar, el aviso igual queda en la campanita
  END;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS aviso_enviar_push ON public."Aviso";
CREATE TRIGGER aviso_enviar_push AFTER INSERT ON public."Aviso"
  FOR EACH ROW EXECUTE FUNCTION public.enviar_aviso_push();

-- ───────────────────────── Avisos para administradoras ─────────────────────────
-- 1) Todo lo que ya se guarda como alerta (ventas anuladas, descuadres, solicitudes de caja).
CREATE OR REPLACE FUNCTION public.aviso_desde_alerta()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public."Aviso"(audiencia, tipo, titulo, cuerpo, url)
  VALUES ('admin', NEW.tipo, NEW.titulo, NEW.mensaje,
          CASE WHEN NEW.tipo IN ('venta_inactivada', 'venta_reactivada') THEN '/ventas/historial' ELSE '/caja' END);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS aviso_alerta ON public."NotificacionAdmin";
CREATE TRIGGER aviso_alerta AFTER INSERT ON public."NotificacionAdmin"
  FOR EACH ROW EXECUTE FUNCTION public.aviso_desde_alerta();

-- 2) Solicitud de ajuste de stock: avisa a la administradora; y a la cajera cuando se responde.
CREATE OR REPLACE FUNCTION public.aviso_solicitud_ajuste()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_cajera text; v_prod text;
BEGIN
  SELECT COALESCE(NULLIF(nombre, ''), email) INTO v_cajera FROM public."Usuario" WHERE id = NEW.cajera_id;
  SELECT nombre INTO v_prod FROM public."Producto" WHERE id = NEW.producto_id;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public."Aviso"(audiencia, origen_id, tipo, titulo, cuerpo, url)
    VALUES ('admin', NEW.cajera_id, 'solicitud_ajuste', '⚠️ Solicitud de ajuste de stock',
            COALESCE(v_cajera, 'Una cajera') || ' pide ajustar ' || COALESCE(v_prod, 'un producto') ||
            ' en ' || CASE WHEN NEW.ajuste > 0 THEN '+' ELSE '' END || NEW.ajuste, '/admin');
  ELSIF NEW.estado IN ('aprobada', 'rechazada') AND OLD.estado = 'pendiente' THEN
    INSERT INTO public."Aviso"(audiencia, usuario_id, tipo, titulo, cuerpo, url)
    VALUES ('usuario', NEW.cajera_id, 'respuesta_ajuste',
            CASE WHEN NEW.estado = 'aprobada' THEN '✅ Ajuste de stock aprobado' ELSE '❌ Ajuste de stock rechazado' END,
            'Tu solicitud para ' || COALESCE(v_prod, 'el producto') || ' fue ' || NEW.estado || '.', '/productos');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS aviso_solicitud_ajuste ON public."SolicitudAjusteStock";
CREATE TRIGGER aviso_solicitud_ajuste AFTER INSERT OR UPDATE ON public."SolicitudAjusteStock"
  FOR EACH ROW EXECUTE FUNCTION public.aviso_solicitud_ajuste();

-- 3) Merma registrada (le llega a las demás administradoras, no a quien la registró).
CREATE OR REPLACE FUNCTION public.aviso_merma()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public."Aviso"(audiencia, origen_id, tipo, titulo, cuerpo, url)
  VALUES ('admin', NEW.usuario_id, 'merma', '🗑️ Merma registrada',
          NEW.cantidad || ' × ' || NEW.producto_nombre || ' (' || NEW.motivo || ')', '/mermas');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS aviso_merma ON public."Merma";
CREATE TRIGGER aviso_merma AFTER INSERT ON public."Merma"
  FOR EACH ROW EXECUTE FUNCTION public.aviso_merma();

-- 4) Una cajera modifica muchos productos en el día: avisa al llegar a 5, 10, 15…
--    (cuenta productos distintos; las ventas normales no cuentan, solo cambios hechos a mano).
CREATE OR REPLACE FUNCTION public.registrar_actividad_cajera(p_usuario uuid, p_producto uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_dia date := (now() AT TIME ZONE 'America/Santiago')::date; v_filas int; v_total int; v_nombre text;
BEGIN
  IF p_usuario IS NULL OR p_producto IS NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM public."Usuario" WHERE id = p_usuario AND rol::text <> 'admin') THEN RETURN; END IF;
  INSERT INTO public."ActividadCajera"(usuario_id, producto_id, dia) VALUES (p_usuario, p_producto, v_dia)
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_filas = ROW_COUNT;
  IF v_filas = 0 THEN RETURN; END IF;
  SELECT count(*) INTO v_total FROM public."ActividadCajera" WHERE usuario_id = p_usuario AND dia = v_dia;
  IF v_total % 5 = 0 THEN
    SELECT COALESCE(NULLIF(nombre, ''), email) INTO v_nombre FROM public."Usuario" WHERE id = p_usuario;
    INSERT INTO public."Aviso"(audiencia, origen_id, tipo, titulo, cuerpo, url)
    VALUES ('admin', p_usuario, 'actividad_cajera', '👀 Cambios en productos',
            COALESCE(v_nombre, 'Una cajera') || ' ya modificó ' || v_total || ' productos hoy.', '/admin');
  END IF;
END $$;

-- Solo los disparadores la usan; nadie puede llamarla directamente.
REVOKE ALL ON FUNCTION public.registrar_actividad_cajera(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.actividad_por_producto()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT'
     OR (to_jsonb(NEW) - 'stock_actual') IS DISTINCT FROM (to_jsonb(OLD) - 'stock_actual') THEN
    PERFORM public.registrar_actividad_cajera(auth.uid(), NEW.id);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS actividad_producto ON public."Producto";
CREATE TRIGGER actividad_producto AFTER INSERT OR UPDATE ON public."Producto"
  FOR EACH ROW EXECUTE FUNCTION public.actividad_por_producto();

CREATE OR REPLACE FUNCTION public.actividad_por_ajuste()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.registrar_actividad_cajera(NEW.usuario_id, NEW.producto_id);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS actividad_ajuste ON public."AjusteStock";
CREATE TRIGGER actividad_ajuste AFTER INSERT ON public."AjusteStock"
  FOR EACH ROW EXECUTE FUNCTION public.actividad_por_ajuste();

-- ───────────────────────── Avisos para administradoras y cajeras ─────────────────────────
-- Pedido nuevo del catálogo: a quien gestione pedidos.
CREATE OR REPLACE FUNCTION public.aviso_pedido()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public."Aviso"(audiencia, permisos_alguno, tipo, titulo, cuerpo, url)
  VALUES ('staff', ARRAY['pedidos'], 'pedido_nuevo', '🛍️ Pedido nuevo',
          COALESCE(NEW.nombre_cliente, 'Un cliente') || ' envió su lista desde el catálogo.', '/pedidos');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS aviso_pedido ON public."Pedido";
CREATE TRIGGER aviso_pedido AFTER INSERT ON public."Pedido"
  FOR EACH ROW EXECUTE FUNCTION public.aviso_pedido();

-- ───────────────────────── Avisos para clientes (catálogo) ─────────────────────────
-- Oferta nueva o activada: se avisa al momento (casi no ocurre).
CREATE OR REPLACE FUNCTION public.aviso_promocion()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_detalle text;
BEGIN
  IF NOT NEW.activa THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.activa THEN RETURN NEW; END IF;
  v_detalle := CASE NEW.tipo
    WHEN 'porcentaje' THEN NEW.valor || '% de descuento'
    WHEN 'fijo' THEN '$' || NEW.valor || ' de descuento'
    ELSE '2x1' END;
  INSERT INTO public."Aviso"(audiencia, tipo, titulo, cuerpo, url)
  VALUES ('cliente', 'oferta', '🏷️ Nueva oferta', NEW.nombre || ': ' || v_detalle, '/catalogo');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS aviso_promocion ON public."Promocion";
CREATE TRIGGER aviso_promocion AFTER INSERT OR UPDATE ON public."Promocion"
  FOR EACH ROW EXECUTE FUNCTION public.aviso_promocion();

-- ───────────────────────── Resumen diario (1 aviso al día, como máximo) ─────────────────────────
CREATE OR REPLACE FUNCTION public.generar_avisos_diarios()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_agotados int; v_bajos int; v_ejemplos text; v_nuevos int; v_nombres text;
BEGIN
  -- Stock: agotados y con poco stock (para administradoras y cajeras con permiso de stock).
  SELECT count(*) FILTER (WHERE stock_actual <= 0),
         count(*) FILTER (WHERE stock_actual > 0 AND stock_actual <= stock_minimo)
    INTO v_agotados, v_bajos FROM public."Producto";
  IF v_agotados + v_bajos > 0 THEN
    SELECT string_agg(nombre, ', ') INTO v_ejemplos FROM (
      SELECT nombre FROM public."Producto" WHERE stock_actual <= stock_minimo
      ORDER BY stock_actual, nombre LIMIT 3) t;
    INSERT INTO public."Aviso"(audiencia, permisos_alguno, tipo, titulo, cuerpo, url)
    VALUES ('staff', ARRAY['agregar_stock', 'modificar_stock', 'editar_productos'], 'stock_diario', '📦 Hay que reponer',
            v_agotados || ' agotados y ' || v_bajos || ' con poco stock. Ej: ' || COALESCE(v_ejemplos, ''), '/productos');
  END IF;

  -- Productos nuevos para clientes (si son más de 30 se considera una carga masiva y no se avisa).
  SELECT count(*), string_agg(nombre, ', ') INTO v_nuevos, v_nombres FROM (
    SELECT nombre FROM public."Producto"
    WHERE created_at >= now() - interval '24 hours' AND stock_actual > 0
    ORDER BY created_at DESC LIMIT 3) t;
  SELECT count(*) INTO v_nuevos FROM public."Producto"
    WHERE created_at >= now() - interval '24 hours' AND stock_actual > 0;
  IF v_nuevos BETWEEN 1 AND 30 THEN
    INSERT INTO public."Aviso"(audiencia, tipo, titulo, cuerpo, url)
    VALUES ('cliente', 'productos_nuevos', '🆕 Productos nuevos',
            'Llegaron: ' || v_nombres || CASE WHEN v_nuevos > 3 THEN ' y ' || (v_nuevos - 3) || ' más' ELSE '' END, '/catalogo');
  END IF;

  -- Limpieza: avisos de más de 30 días.
  DELETE FROM public."Aviso" WHERE created_at < now() - interval '30 days';
  DELETE FROM public."ActividadCajera" WHERE dia < (now() AT TIME ZONE 'America/Santiago')::date - 7;
END $$;
REVOKE ALL ON FUNCTION public.generar_avisos_diarios() FROM PUBLIC, anon, authenticated;

-- Se ejecuta todos los días a las 12:30 UTC (≈ 9:30 en verano y 8:30 en invierno, hora de Chile).
DO $$ BEGIN
  PERFORM cron.unschedule('avisos-diarios');
EXCEPTION WHEN OTHERS THEN NULL; END $$;
DO $$ BEGIN
  PERFORM cron.schedule('avisos-diarios', '30 12 * * *', 'SELECT public.generar_avisos_diarios()');
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'No se pudo programar el resumen diario: %', SQLERRM; END $$;

NOTIFY pgrst, 'reload schema';
