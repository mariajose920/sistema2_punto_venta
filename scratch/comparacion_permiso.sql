-- Permite guardar y borrar comparaciones de precio a quien tenga el permiso
-- "Comparar precios con otras tiendas" (la administradora siempre puede). Ejecutar en Supabase > SQL Editor.
DROP POLICY IF EXISTS "comparacion_administrar" ON public."ComparacionPrecio";
CREATE POLICY "comparacion_administrar" ON public."ComparacionPrecio"
  FOR ALL TO authenticated
  USING (public.tiene_permiso('comparar_precios'))
  WITH CHECK (public.tiene_permiso('comparar_precios'));

NOTIFY pgrst, 'reload schema';
