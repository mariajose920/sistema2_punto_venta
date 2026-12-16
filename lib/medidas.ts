export const UNIDADES = ['g', 'kg', 'ml', 'L', 'un'] as const;

type ConMedida = { nombre?: string | null; contenido?: number | null; unidad_medida?: string | null };

/** "coca cola" + 1.5 + "L" -> "coca cola 1,5 L". Sin medida devuelve solo el nombre. */
export function nombreConMedida(p: ConMedida | null | undefined): string {
  if (!p?.nombre) return '';
  if (!p.contenido || !p.unidad_medida) return p.nombre;
  return `${p.nombre} ${String(p.contenido).replace('.', ',')} ${p.unidad_medida}`;
}

export function conMedida<T extends ConMedida>(lista: T[] | null | undefined): T[] {
  return (lista || []).map(p => ({ ...p, nombre: nombreConMedida(p) }));
}

/** Precio por litro, kilo o unidad, para comparar formatos. Vacío si no hay medida. */
export function precioPorUnidad(precio: number | null | undefined, p: ConMedida): string {
  if (!precio || !p.contenido || !p.unidad_medida) return '';
  const chica = p.unidad_medida === 'g' || p.unidad_medida === 'ml';
  const cantidad = chica ? p.contenido / 1000 : p.contenido;
  const base = p.unidad_medida === 'g' ? 'kg' : p.unidad_medida === 'ml' ? 'L' : p.unidad_medida;
  return `$${Math.round(precio / cantidad).toLocaleString('es-CL')} por ${base === 'un' ? 'unidad' : base}`;
}
