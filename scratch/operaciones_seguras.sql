-- ABONOS, COMPRAS, MERMAS E IVA. Ejecutar completo en Supabase > SQL Editor.
-- Cada operación se guarda entera o no se guarda. No borra datos.
BEGIN;

-- 1. Abono: pago, saldo del cliente y fiados (del más antiguo al más nuevo).
CREATE OR REPLACE FUNCTION public.registrar_abono(
  p_id uuid, p_cliente uuid, p_monto numeric, p_metodo text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  c public."Cliente"%ROWTYPE;
  v_deuda numeric; v_favor numeric; v_cruce numeric; v_resto numeric; v_pago numeric;
  cred record;
BEGIN
  IF COALESCE(p_monto, 0) <= 0 THEN RAISE EXCEPTION 'El monto debe ser mayor que cero.'; END IF;

  SELECT * INTO c FROM "Cliente" WHERE id = p_cliente FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cliente no encontrado.'; END IF;

  -- Si la pantalla reintenta el mismo abono, no se duplica.
  IF EXISTS (SELECT 1 FROM "Pago" WHERE id = p_id) THEN
    RETURN jsonb_build_object('saldo_deudado', c.saldo_deudado, 'saldo_favor', c.saldo_favor);
  END IF;

  v_deuda := COALESCE(c.saldo_deudado, 0);
  v_favor := COALESCE(c.saldo_favor, 0);
  v_cruce := LEAST(v_deuda, v_favor);
  v_deuda := v_deuda - v_cruce;
  v_favor := v_favor - v_cruce;

  v_pago := LEAST(v_deuda, p_monto);
  v_deuda := v_deuda - v_pago;
  v_favor := v_favor + (p_monto - v_pago);

  INSERT INTO "Pago" (id, cliente_id, monto, metodo_pago) VALUES (p_id, p_cliente, p_monto, p_metodo);
  UPDATE "Cliente" SET saldo_deudado = v_deuda, saldo_favor = v_favor WHERE id = p_cliente;

  v_resto := p_monto;
  FOR cred IN SELECT id, saldo_pendiente FROM "Credito"
              WHERE cliente_id = p_cliente AND estado = 'vigente' ORDER BY created_at FOR UPDATE LOOP
    EXIT WHEN v_resto <= 0;
    v_pago := LEAST(cred.saldo_pendiente, v_resto);
    UPDATE "Credito"
    SET saldo_pendiente = cred.saldo_pendiente - v_pago,
        estado = CASE WHEN cred.saldo_pendiente - v_pago <= 0 THEN 'pagado' ELSE 'vigente' END
    WHERE id = cred.id;
    v_resto := v_resto - v_pago;
  END LOOP;

  RETURN jsonb_build_object('saldo_deudado', v_deuda, 'saldo_favor', v_favor);
END $$;

-- 2. Compra: compra, detalle, stock y precio de compra.
CREATE OR REPLACE FUNCTION public.registrar_compra(
  p_id uuid, p_proveedor uuid, p_items jsonb   -- [{id_producto, cantidad, costo}]
) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE i record;
BEGIN
  IF EXISTS (SELECT 1 FROM "Compra" WHERE id_compra = p_id) THEN RETURN; END IF;
  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'La compra no tiene productos.';
  END IF;

  INSERT INTO "Compra" (id_compra, id_proveedor, total_compra, fecha_compra, forma_pago_compra)
  SELECT p_id, p_proveedor, sum(x.cantidad * x.costo), now(), 'efectivo'
  FROM jsonb_to_recordset(p_items) AS x(cantidad int, costo numeric);

  FOR i IN SELECT * FROM jsonb_to_recordset(p_items) AS x(id_producto uuid, cantidad int, costo numeric) LOOP
    IF COALESCE(i.cantidad, 0) <= 0 OR COALESCE(i.costo, -1) < 0 THEN
      RAISE EXCEPTION 'Hay cantidades o precios no válidos.';
    END IF;
    INSERT INTO "DetalleCompra" (id_compra, id_producto, cantidad_comprada, precio_compra_unitario)
    VALUES (p_id, i.id_producto, i.cantidad, i.costo);
    UPDATE "Producto" SET stock_actual = COALESCE(stock_actual, 0) + i.cantidad, precio_compra = i.costo
    WHERE id = i.id_producto;
    IF NOT FOUND THEN RAISE EXCEPTION 'Producto no encontrado.'; END IF;
  END LOOP;
END $$;

-- 3. Mermas: productos vencidos o rotos que salen del stock.
CREATE TABLE IF NOT EXISTS public."Merma" (
  id uuid PRIMARY KEY,
  producto_id uuid REFERENCES public."Producto"(id) ON DELETE SET NULL,
  producto_nombre text NOT NULL,
  usuario_id uuid NOT NULL,
  cantidad integer NOT NULL CHECK (cantidad > 0),
  motivo text NOT NULL CHECK (motivo IN ('vencido', 'roto', 'otro')),
  nota text,
  costo_unitario numeric NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public."Merma" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."Merma" FROM anon, authenticated;
GRANT SELECT ON public."Merma" TO authenticated;
DROP POLICY IF EXISTS merma_leer_admin ON public."Merma";
CREATE POLICY merma_leer_admin ON public."Merma" FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public."Usuario" WHERE id = auth.uid() AND activo AND rol::text = 'admin'));

-- Solo se puede escribir a través de esta función.
CREATE OR REPLACE FUNCTION public.registrar_merma(
  p_id uuid, p_producto uuid, p_cantidad int, p_motivo text, p_nota text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public."Producto"%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Usuario" WHERE id = auth.uid() AND activo
                 AND (rol::text = 'admin' OR permisos->>'modificar_stock' = 'true')) THEN
    RAISE EXCEPTION 'No tiene permiso para registrar mermas.';
  END IF;

  SELECT * INTO p FROM "Producto" WHERE id = p_producto FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Producto no encontrado.'; END IF;
  IF EXISTS (SELECT 1 FROM "Merma" WHERE id = p_id) THEN RETURN; END IF;
  IF COALESCE(p_cantidad, 0) <= 0 OR p_cantidad > COALESCE(p.stock_actual, 0) THEN
    RAISE EXCEPTION 'La cantidad debe estar entre 1 y el stock actual (%).', p.stock_actual;
  END IF;

  INSERT INTO "Merma" (id, producto_id, producto_nombre, usuario_id, cantidad, motivo, nota, costo_unitario)
  VALUES (p_id, p_producto,
          concat_ws(' ', p.nombre, replace(p.contenido::text, '.', ','), p.unidad_medida),
          auth.uid(), p_cantidad, p_motivo, p_nota, COALESCE(p.precio_compra, 0));
  UPDATE "Producto" SET stock_actual = stock_actual - p_cantidad WHERE id = p_producto;
END $$;

REVOKE EXECUTE ON FUNCTION public.registrar_abono(uuid, uuid, numeric, text) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.registrar_compra(uuid, uuid, jsonb) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.registrar_merma(uuid, uuid, int, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.registrar_abono(uuid, uuid, numeric, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_compra(uuid, uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_merma(uuid, uuid, int, text, text) TO authenticated;

-- 4. IVA incluido en el precio, para las ventas nuevas (no cambia las antiguas).
DO $$
DECLARE f record; d text;
BEGIN
  FOR f IN SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname IN ('registrar_venta', 'procesar_entrega_pedido') LOOP
    d := pg_get_functiondef(f.oid);
    d := replace(d, 'round(v_total * 0.19)', 'v_total - round(v_total / 1.19)');
    d := replace(d, 'ROUND(v_total_venta * 0.19)', 'v_total_venta - ROUND(v_total_venta / 1.19)');
    EXECUTE d;
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
