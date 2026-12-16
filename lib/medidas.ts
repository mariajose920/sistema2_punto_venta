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
