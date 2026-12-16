-- VENTA EN UNA SOLA OPERACIÓN. Ejecutar completo en Supabase > SQL Editor.
-- Se guarda todo o nada: venta, detalle, stock, saldo del cliente y fiado.
-- SECURITY INVOKER: se aplican los mismos permisos de la persona que vende.
CREATE OR REPLACE FUNCTION public.registrar_venta(
  p_id_venta uuid,          -- lo crea la pantalla: si se reintenta, no se duplica
  p_forma_pago text,
  p_id_cliente uuid,
  p_items jsonb,            -- [{id_producto, nombre, cantidad, precio, descuento, subtotal}]
  p_observacion text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public
AS $$
DECLARE
  v public."Venta"%ROWTYPE;
  v_cliente public."Cliente"%ROWTYPE;
  v_subtotal numeric;
  v_recargo numeric;
  v_total numeric;
  v_favor numeric := 0;
  v_a_pagar numeric;
BEGIN
  SELECT * INTO v FROM "Venta" WHERE id_venta = p_id_venta;
  IF FOUND THEN RETURN to_jsonb(v); END IF;

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'La venta no tiene productos.';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_items) AS i(cantidad int, precio numeric, subtotal numeric)
             WHERE COALESCE(i.cantidad, 0) <= 0 OR COALESCE(i.precio, -1) < 0 OR COALESCE(i.subtotal, -1) < 0) THEN
    RAISE EXCEPTION 'Hay cantidades o precios no válidos.';
  END IF;
  IF p_forma_pago = 'fiado' AND p_id_cliente IS NULL THEN
    RAISE EXCEPTION 'Seleccione un cliente para vender fiado.';
  END IF;

  SELECT round(sum(i.subtotal)) INTO v_subtotal
  FROM jsonb_to_recordset(p_items) AS i(subtotal numeric);
  v_recargo := CASE WHEN p_forma_pago = 'tarjeta' THEN round(v_subtotal * 0.015) ELSE 0 END;
  v_total := v_subtotal + v_recargo;

  IF p_id_cliente IS NOT NULL THEN
    SELECT * INTO v_cliente FROM "Cliente" WHERE id = p_id_cliente FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Cliente no encontrado.'; END IF;
    v_favor := LEAST(COALESCE(v_cliente.saldo_favor, 0), v_total);
  END IF;
  v_a_pagar := v_total - v_favor;

  v.forma_pago := p_forma_pago;

  INSERT INTO "Venta" (id_venta, id_usuario_cajera, id_cliente, id_caja, subtotal, recargo,
                       total_venta, saldo_favor_usado, forma_pago, iva, estado, observacion)
  VALUES (p_id_venta, auth.uid(), p_id_cliente,
          (SELECT id FROM "Caja" WHERE estado = 'abierta' AND id_usuario_apertura = auth.uid()
           ORDER BY fecha_apertura LIMIT 1),
          v_subtotal, v_recargo, v_total, v_favor, v.forma_pago, v_total - round(v_total / 1.19), 'cerrada', p_observacion)
  RETURNING * INTO v;

  INSERT INTO "DetalleVenta" (id_venta, id_producto, cantidad, precio_unitario_venta,
                              descuento_aplicado, subtotal, es_personalizado, descripcion_personalizada)
  SELECT p_id_venta, i.id_producto, i.cantidad, round(i.precio), round(COALESCE(i.descuento, 0)),
         round(i.subtotal), i.id_producto IS NULL,
         CASE WHEN i.id_producto IS NULL THEN i.nombre END
  FROM jsonb_to_recordset(p_items)
    AS i(id_producto uuid, nombre text, cantidad int, precio numeric, descuento numeric, subtotal numeric);

  UPDATE "Producto" p SET stock_actual = GREATEST(p.stock_actual - d.cantidad, 0)
  FROM (SELECT id_producto, sum(cantidad)::int AS cantidad FROM "DetalleVenta"
        WHERE id_venta = p_id_venta AND id_producto IS NOT NULL GROUP BY id_producto) d
  WHERE p.id = d.id_producto;

  IF p_id_cliente IS NOT NULL THEN
    UPDATE "Cliente"
    SET saldo_favor = COALESCE(saldo_favor, 0) - v_favor,
        saldo_deudado = COALESCE(saldo_deudado, 0) + CASE WHEN p_forma_pago = 'fiado' THEN v_a_pagar ELSE 0 END
    WHERE id = p_id_cliente;

    IF p_forma_pago = 'fiado' AND v_a_pagar > 0 THEN
      INSERT INTO "Credito" (cliente_id, venta_id, monto_inicial, saldo_pendiente, estado)
      VALUES (p_id_cliente, p_id_venta, v_a_pagar, v_a_pagar, 'vigente');
    END IF;
  END IF;

  RETURN to_jsonb(v);
END $$;

REVOKE EXECUTE ON FUNCTION public.registrar_venta(uuid, text, uuid, jsonb, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.registrar_venta(uuid, text, uuid, jsonb, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
