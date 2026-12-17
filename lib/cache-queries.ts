import { supabase } from './supabase';
import { measureAsync } from './perf';
import { nombreConMedida } from './medidas';

// Precio de otra tienda que es MÁS CARO que el nuestro (solo esos se muestran al público).
export type ComparacionCatalogo = {
  tienda: string;
  precio: number;
  ahorro: number;
};

const NOMBRE_TIENDA: Record<string, string> = { lider: 'Líder', jumbo: 'Jumbo', santaisabel: 'Santa Isabel' };

export type CatalogProduct = {
  comparaciones?: ComparacionCatalogo[];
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

      // Comparaciones guardadas por la administradora. Si la tabla aún no es pública, se ignora.
      const comp = await supabase
        .from('ComparacionPrecio' as any)
        .select('producto_id, tienda, precio_normal, precio_oferta');
      const porProducto = new Map<string, { tienda: string; precio: number }[]>();
      for (const c of ((comp.error ? [] : comp.data) ?? []) as any[]) {
        const precio = c.precio_oferta != null && c.precio_oferta > 0 && c.precio_oferta < c.precio_normal ? c.precio_oferta : c.precio_normal;
        const lista = porProducto.get(c.producto_id) ?? [];
        lista.push({ tienda: NOMBRE_TIENDA[c.tienda] ?? c.tienda, precio });
        porProducto.set(c.producto_id, lista);
      }

      return (data ?? []).map(item => ({
        comparaciones: (porProducto.get(item.id) ?? [])
          .map(c => ({ ...c, ahorro: c.precio - (item.precio_venta_publico ?? 0) }))
          .filter(c => c.ahorro > 0)
          .sort((a, b) => b.ahorro - a.ahorro),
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
