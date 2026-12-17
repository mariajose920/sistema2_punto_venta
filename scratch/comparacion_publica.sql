-- Permite que el catálogo público muestre los precios de otras tiendas (solo precios, nada interno).
-- Ejecutar en Supabase > SQL Editor. No borra datos.
GRANT SELECT (producto_id, tienda, precio_normal, precio_oferta) ON public."ComparacionPrecio" TO anon;

DROP POLICY IF EXISTS "comparacion_publica" ON public."ComparacionPrecio";
CREATE POLICY "comparacion_publica" ON public."ComparacionPrecio"
  FOR SELECT TO anon USING (true);

NOTIFY pgrst, 'reload schema';
