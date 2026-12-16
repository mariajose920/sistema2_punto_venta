-- RECARGO CON TARJETA: 1,5 %. Ejecutar en Supabase > SQL Editor. No cambia ventas anteriores.
DO $$
DECLARE d text := pg_get_functiondef('public.registrar_venta(uuid,text,uuid,jsonb,text)'::regprocedure);
BEGIN
  d := replace(d, 'v_subtotal * 0.0015)', 'v_subtotal * 0.015)');
  IF position('v_subtotal * 0.015)' IN d) = 0 THEN
    RAISE EXCEPTION 'No se encontró el recargo en registrar_venta. No se cambió nada.';
  END IF;
  EXECUTE d;
END $$;
