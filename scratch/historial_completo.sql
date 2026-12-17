-- Permiso "Ver el historial de todas las ventas". Ejecutar en Supabase > SQL Editor. No borra datos.
-- Cada cajera siempre ve sus propias ventas. Ven todas: la administradora y quien tenga
-- "Ver el historial de todas las ventas", "Ver clientes y recibir abonos" o "Reportes y análisis".
DROP POLICY IF EXISTS venta_solo_propia ON public."Venta";
CREATE POLICY venta_solo_propia ON public."Venta" AS RESTRICTIVE FOR SELECT TO authenticated
  USING (id_usuario_cajera = auth.uid()
         OR public.tiene_permiso('historial_completo')
         OR public.tiene_permiso('clientes')
         OR public.tiene_permiso('reportes'));
