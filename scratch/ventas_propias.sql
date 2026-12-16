-- Cada cajera ve solo sus ventas. Ejecutar en Supabase > SQL Editor. No borra datos.
-- Siguen viendo todas: la administradora y quien tenga el permiso "Ver clientes y recibir abonos"
-- (necesita las compras fiadas que hicieron otras cajeras).
DROP POLICY IF EXISTS venta_solo_propia ON public."Venta";
CREATE POLICY venta_solo_propia ON public."Venta" AS RESTRICTIVE FOR SELECT TO authenticated
  USING (id_usuario_cajera = auth.uid() OR public.tiene_permiso('clientes'));
