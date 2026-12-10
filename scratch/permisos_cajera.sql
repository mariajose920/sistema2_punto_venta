-- PERMISOS POR CAJERA. Ejecutar completo en Supabase > SQL Editor.
BEGIN;

ALTER TABLE public."Usuario" ADD COLUMN IF NOT EXISTS permisos jsonb NOT NULL DEFAULT
  '{"vender":true,"fiar":true,"anular_ventas":true,"agregar_stock":true,"clientes":true,"pedidos":true,"caja":true}'::jsonb;

CREATE OR REPLACE FUNCTION public.tiene_permiso(p text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public."Usuario"
  WHERE id = auth.uid() AND activo AND (rol::text = 'admin' OR permisos->>p = 'true')) $$;

-- Solo una administradora cambia cuentas (el servidor y este editor no tienen auth.uid()).
CREATE OR REPLACE FUNCTION public.control_usuario()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public."Usuario" WHERE id = auth.uid() AND activo AND rol::text = 'admin') THEN
    RAISE EXCEPTION 'Solo la administradora puede modificar cuentas.';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;

CREATE OR REPLACE FUNCTION public.control_producto()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;

  IF TG_OP = 'INSERT' AND NOT tiene_permiso('editar_productos') THEN
    RAISE EXCEPTION 'No tiene permiso para crear productos.';
  ELSIF TG_OP = 'DELETE' AND NOT tiene_permiso('eliminar_productos') THEN
    RAISE EXCEPTION 'No tiene permiso para eliminar productos.';
  ELSIF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'stock_actual') IS DISTINCT FROM (to_jsonb(OLD) - 'stock_actual')
       AND NOT tiene_permiso('editar_productos') THEN
      RAISE EXCEPTION 'No tiene permiso para editar productos.';
    END IF;
    IF NEW.stock_actual > OLD.stock_actual
       AND NOT (tiene_permiso('agregar_stock') OR tiene_permiso('anular_ventas')) THEN
      RAISE EXCEPTION 'No tiene permiso para agregar stock.';
    END IF;
    IF NEW.stock_actual < OLD.stock_actual
       AND NOT (tiene_permiso('vender') OR tiene_permiso('modificar_stock') OR tiene_permiso('pedidos')) THEN
      RAISE EXCEPTION 'No tiene permiso para descontar stock.';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;

CREATE OR REPLACE FUNCTION public.control_venta()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT (tiene_permiso('vender') OR tiene_permiso('pedidos')) THEN
      RAISE EXCEPTION 'No tiene permiso para vender.';
    END IF;
    IF NEW.forma_pago::text = 'fiado' AND NOT tiene_permiso('fiar') THEN
      RAISE EXCEPTION 'No tiene permiso para vender fiado.';
    END IF;
  ELSIF NEW.estado::text = 'anulada' AND OLD.estado::text <> 'anulada'
        AND NOT tiene_permiso('anular_ventas') THEN
    RAISE EXCEPTION 'No tiene permiso para anular ventas.';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS control_usuario ON public."Usuario";
CREATE TRIGGER control_usuario BEFORE INSERT OR UPDATE OR DELETE ON public."Usuario"
  FOR EACH ROW EXECUTE FUNCTION public.control_usuario();

DROP TRIGGER IF EXISTS control_producto ON public."Producto";
CREATE TRIGGER control_producto BEFORE INSERT OR UPDATE OR DELETE ON public."Producto"
  FOR EACH ROW EXECUTE FUNCTION public.control_producto();

DROP TRIGGER IF EXISTS control_venta ON public."Venta";
CREATE TRIGGER control_venta BEFORE INSERT OR UPDATE ON public."Venta"
  FOR EACH ROW EXECUTE FUNCTION public.control_venta();

COMMIT;

NOTIFY pgrst, 'reload schema';
