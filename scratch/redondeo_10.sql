-- MONTOS DE $10 EN $10. Ejecutar completo en Supabase > SQL Editor.
-- Del 1 al 5 baja, del 6 al 9 sube. No cambia ventas anteriores.
DO $$
DECLARE d text := pg_get_functiondef('public.registrar_venta(uuid,text,uuid,jsonb,text)'::regprocedure);
BEGIN
  d := replace(d, 'SELECT round(sum(i.subtotal)) INTO', 'SELECT ceil((sum(i.subtotal) - 5) / 10) * 10 INTO');
  d := replace(d, 'round(v_subtotal * 0.015)', 'ceil((v_subtotal * 0.015 - 5) / 10) * 10');
  IF position('ceil((sum(i.subtotal) - 5) / 10) * 10' IN d) = 0
     OR position('ceil((v_subtotal * 0.015 - 5) / 10) * 10' IN d) = 0 THEN
    RAISE EXCEPTION 'registrar_venta no es la versión esperada. No se cambió nada.';
  END IF;
  EXECUTE d;
END $$;

-- Precios ya guardados que no terminan en 0 (se redondean; no se les suma IVA).
UPDATE public."Producto"
SET precio_venta_publico = ceil((precio_venta_publico - 5) / 10.0) * 10
WHERE precio_venta_publico % 10 <> 0;
