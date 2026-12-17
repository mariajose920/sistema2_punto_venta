-- VER TODAS LAS CAJAS. Ejecutar completo en Supabase > SQL Editor. No borra datos.
-- La administradora ve y puede cerrar todas las cajas. Una cajera ve solo la suya,
-- salvo que se le dé el permiso "Ver las cajas de todas las cajeras".

-- Resumen de ventas por caja (se calcula en la base para poder mirar la caja de otra persona).
-- Una cajera solo recibe el efectivo; la administradora recibe todas las formas de pago.
CREATE OR REPLACE FUNCTION public.resumen_cajas(p_ids uuid[])
RETURNS TABLE(id_caja uuid, forma_pago text, total numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT v.id_caja, v.forma_pago::text, SUM(v.total_venta - COALESCE(v.saldo_favor_usado, 0))::numeric
  FROM public."Venta" v
  JOIN public."Caja" c ON c.id = v.id_caja
  WHERE v.id_caja = ANY(p_ids)
    AND v.estado::text <> 'anulada'
    AND (c.id_usuario_apertura = auth.uid() OR public.tiene_permiso('ver_todas_cajas'))
    AND (public.es_admin_activo() OR v.forma_pago::text = 'efectivo')
  GROUP BY v.id_caja, v.forma_pago
$$;
REVOKE ALL ON FUNCTION public.resumen_cajas(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resumen_cajas(uuid[]) TO authenticated;

-- Quién puede ver y cerrar cajas.
DROP POLICY IF EXISTS "Permitir SELECT Caja a autenticados" ON public."Caja";
DROP POLICY IF EXISTS caja_ver ON public."Caja";
CREATE POLICY caja_ver ON public."Caja" FOR SELECT TO authenticated
  USING (id_usuario_apertura = auth.uid() OR public.tiene_permiso('ver_todas_cajas'));

DROP POLICY IF EXISTS "Permitir UPDATE Caja a autenticados" ON public."Caja";
DROP POLICY IF EXISTS caja_cerrar ON public."Caja";
CREATE POLICY caja_cerrar ON public."Caja" FOR UPDATE TO authenticated
  USING (id_usuario_apertura = auth.uid() OR public.es_admin_activo());

NOTIFY pgrst, 'reload schema';
