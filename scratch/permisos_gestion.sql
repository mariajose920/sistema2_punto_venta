-- Permisos nuevos: costos, compras, calculadora, reportes y comparar precios.
-- Ejecutar en Supabase > SQL Editor. No borra datos. Las cajeras actuales NO reciben estos permisos
-- (la administradora se los da una a una en Usuarios).
-- Quien tenga "Reportes y análisis" debe ver las ventas de todas, no solo las propias.
DROP POLICY IF EXISTS venta_solo_propia ON public."Venta";
CREATE POLICY venta_solo_propia ON public."Venta" AS RESTRICTIVE FOR SELECT TO authenticated
  USING (id_usuario_cajera = auth.uid() OR public.tiene_permiso('clientes') OR public.tiene_permiso('reportes'));
