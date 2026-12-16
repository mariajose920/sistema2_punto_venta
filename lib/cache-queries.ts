import { supabase } from './supabase';
import { measureAsync } from './perf';
import { nombreConMedida } from './medidas';

export type CatalogProduct = {
  id: string;
  nombre: string;
  categoria: string | null;
  precio_venta_publico: number | null;
  stock_actual: number | null;
  imagen_url: string | null;
};

type CatalogQueryItem = {
  contenido: number | null;
  unidad_medida: string | null;
  id: string;
  nombre: string;
  categoria: string | null;
  precio_venta_publico: number | null;
  stock_actual: number | null;
  imagen_url: string | null;
};

async function loadCatalogProducts(): Promise<CatalogProduct[]> {
  const result = await measureAsync(
    '[Cache] catalogo-productos',
    async () => {
      const response = await supabase
        .from('Producto')
        .select('id, nombre, categoria, precio_venta_publico, stock_actual, imagen_url, contenido, unidad_medida')
        .gt('stock_actual', 0)
        .order('nombre');

      const data = response.data as CatalogQueryItem[] | null;
      const error = response.error;

      if (error) {
        throw error;
      }

      return (data ?? []).map(item => ({
        id: item.id,
        nombre: nombreConMedida(item),
        categoria: item.categoria ?? null,
        precio_venta_publico: item.precio_venta_publico ?? 0,
        stock_actual: item.stock_actual ?? 0,
        imagen_url: item.imagen_url ?? null,
      }));
    },
    { source: 'supabase', route: 'catalogo' }
  );

  return result;
}

export async function getCatalogProducts(): Promise<CatalogProduct[]> {
  return loadCatalogProducts();
}

export async function warmCriticalCaches() {
  const [catalogProducts] = await Promise.all([
    getCatalogProducts(),
  ]);

  return {
    catalogProducts: catalogProducts.length,
  };
}
