-- DESCUENTOS EN LA VENTA. Ejecutar completo en Supabase > SQL Editor ANTES de publicar la versión nueva.
-- No cambia ventas anteriores ni precios de productos. Si algo no calza, no cambia nada y avisa.
-- La cajera necesita el permiso "Dar descuentos" (la administradora siempre puede).

-- 1) La venta recuerda cuánto se descontó a mano y por qué (el precio del producto no se toca).
ALTER TABLE public."Venta" ADD COLUMN IF NOT EXISTS descuento_manual numeric NOT NULL DEFAULT 0;
ALTER TABLE public."Venta" ADD COLUMN IF NOT EXISTS motivo_descuento text;

-- 2) registrar_venta: revisa el permiso y guarda el descuento y el motivo, todo en la misma operación.
DO $$
DECLARE d text;
BEGIN
  IF to_regprocedure('public.registrar_venta(uuid,text,uuid,jsonb,text)') IS NULL THEN
    RAISE NOTICE 'registrar_venta ya está actualizada. No se cambió nada.';
    RETURN;
  END IF;

  d := pg_get_functiondef('public.registrar_venta(uuid,text,uuid,jsonb,text)'::regprocedure);

  d := replace(d, 'p_observacion text DEFAULT NULL::text)',
                  'p_observacion text DEFAULT NULL::text, p_motivo_descuento text DEFAULT NULL::text)');
  d := replace(d, 'v_a_pagar numeric;',
                  E'v_a_pagar numeric;\n  v_desc_manual numeric := 0;\n  v_bruto numeric := 0;');
  d := replace(d, 'SELECT ceil((sum(i.subtotal) - 5) / 10) * 10 INTO v_subtotal',
$blk$SELECT COALESCE(sum(i.descuento_manual), 0), COALESCE(sum(i.precio * i.cantidad), 0)
    INTO v_desc_manual, v_bruto
  FROM jsonb_to_recordset(p_items) AS i(cantidad int, precio numeric, descuento_manual numeric);
  IF v_desc_manual < 0 OR v_desc_manual > v_bruto THEN
    RAISE EXCEPTION 'El descuento no es válido.';
  END IF;
  IF v_desc_manual > 0 THEN
    IF NOT public.tiene_permiso('dar_descuentos') THEN
      RAISE EXCEPTION 'No tiene permiso para dar descuentos.';
    END IF;
    IF COALESCE(btrim(p_motivo_descuento), '') = '' THEN
      RAISE EXCEPTION 'Indique el motivo del descuento.';
    END IF;
  END IF;

  SELECT ceil((sum(i.subtotal) - 5) / 10) * 10 INTO v_subtotal$blk$);
  d := replace(d, 'iva, estado, observacion)', 'iva, estado, observacion, descuento_manual, motivo_descuento)');
  d := replace(d, '''cerrada'', p_observacion)', '''cerrada'', p_observacion, v_desc_manual, nullif(btrim(p_motivo_descuento), ''''))');

  IF position('p_motivo_descuento text DEFAULT NULL::text)' IN d) = 0
     OR position('v_desc_manual numeric := 0;' IN d) = 0
     OR position('No tiene permiso para dar descuentos' IN d) = 0
     OR position('observacion, descuento_manual, motivo_descuento)' IN d) = 0
     OR position('p_observacion, v_desc_manual' IN d) = 0 THEN
    RAISE EXCEPTION 'registrar_venta no es la versión esperada. No se cambió nada.';
  END IF;

  EXECUTE d;  -- crea la versión nueva (con el motivo del descuento)
  DROP FUNCTION public.registrar_venta(uuid, text, uuid, jsonb, text);  -- quita la versión anterior
END $$;

REVOKE EXECUTE ON FUNCTION public.registrar_venta(uuid, text, uuid, jsonb, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.registrar_venta(uuid, text, uuid, jsonb, text, text) TO authenticated;

-- 3) Aviso a la administradora solo cuando una cajera ya dio varios descuentos en el día (5, 10, 15…).
CREATE OR REPLACE FUNCTION public.aviso_descuentos()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_total int; v_nombre text; v_dia date := (now() AT TIME ZONE 'America/Santiago')::date;
BEGIN
  IF COALESCE(NEW.descuento_manual, 0) <= 0 THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public."Usuario" WHERE id = NEW.id_usuario_cajera AND rol::text <> 'admin') THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO v_total FROM public."Venta"
   WHERE id_usuario_cajera = NEW.id_usuario_cajera AND descuento_manual > 0
     AND (fecha_venta AT TIME ZONE 'America/Santiago')::date = v_dia;
  IF v_total % 5 = 0 THEN
    SELECT COALESCE(NULLIF(nombre, ''), email) INTO v_nombre FROM public."Usuario" WHERE id = NEW.id_usuario_cajera;
    INSERT INTO public."Aviso"(audiencia, origen_id, tipo, titulo, cuerpo, url)
    VALUES ('admin', NEW.id_usuario_cajera, 'descuentos', '🏷️ Descuentos en ventas',
            COALESCE(v_nombre, 'Una cajera') || ' ya dio ' || v_total || ' descuentos hoy.', '/ventas/historial');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS aviso_descuentos ON public."Venta";
CREATE TRIGGER aviso_descuentos AFTER INSERT ON public."Venta"
  FOR EACH ROW EXECUTE FUNCTION public.aviso_descuentos();

NOTIFY pgrst, 'reload schema';
