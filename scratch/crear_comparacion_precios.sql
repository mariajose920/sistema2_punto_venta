-- COMPARAR PRECIOS: guarda qué producto de Líder / Jumbo corresponde a cada producto tuyo.
-- Ejecutar completo en Supabase > SQL Editor.
-- Solo la administradora puede crear, cambiar o borrar; el personal activo puede leer.

BEGIN;

CREATE TABLE IF NOT EXISTS public."ComparacionPrecio" (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  producto_id uuid NOT NULL REFERENCES public."Producto"(id) ON DELETE CASCADE,
  tienda text NOT NULL CHECK (tienda IN ('lider', 'jumbo', 'santaisabel')),
  nombre_externo text NOT NULL,
  url text,
  imagen_url text,
  precio_normal integer NOT NULL CHECK (precio_normal >= 0),
  precio_oferta integer CHECK (precio_oferta >= 0),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  confirmado_por uuid REFERENCES public."Usuario"(id),
  UNIQUE (producto_id, tienda)
);

ALTER TABLE public."ComparacionPrecio" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public."ComparacionPrecio" FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public."ComparacionPrecio" TO authenticated;

DROP POLICY IF EXISTS "comparacion_leer" ON public."ComparacionPrecio";
CREATE POLICY "comparacion_leer" ON public."ComparacionPrecio"
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public."Usuario" u WHERE u.id = auth.uid() AND COALESCE(u.activo, true)));

DROP POLICY IF EXISTS "comparacion_administrar" ON public."ComparacionPrecio";
CREATE POLICY "comparacion_administrar" ON public."ComparacionPrecio"
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public."Usuario" u WHERE u.id = auth.uid() AND u.rol = 'admin' AND COALESCE(u.activo, true)))
  WITH CHECK (EXISTS (SELECT 1 FROM public."Usuario" u WHERE u.id = auth.uid() AND u.rol = 'admin' AND COALESCE(u.activo, true)));

COMMIT;

NOTIFY pgrst, 'reload schema';
