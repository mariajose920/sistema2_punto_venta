-- Medida del producto (ej: 1.5 L, 350 ml, 1 kg). Ambos campos son opcionales.
ALTER TABLE "public"."Producto" ADD COLUMN IF NOT EXISTS "contenido" NUMERIC CHECK ("contenido" > 0);
ALTER TABLE "public"."Producto" ADD COLUMN IF NOT EXISTS "unidad_medida" TEXT CHECK ("unidad_medida" IN ('g', 'kg', 'ml', 'L', 'un'));

-- El catálogo público necesita leer las dos columnas nuevas.
GRANT SELECT (contenido, unidad_medida) ON public."Producto" TO anon;

NOTIFY pgrst, 'reload schema';

-- Revisión: si aquí aparece una restricción o índice único sobre "nombre",
-- no se podrán tener dos tamaños con el mismo nombre.
SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'Producto';
