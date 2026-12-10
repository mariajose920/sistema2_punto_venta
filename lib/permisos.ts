// Permisos que la administradora puede dar a cada cajera.
export const PERMISOS = [
  { key: 'vender', label: 'Hacer ventas' },
  { key: 'fiar', label: 'Vender fiado' },
  { key: 'anular_ventas', label: 'Anular ventas' },
  { key: 'agregar_stock', label: 'Agregar stock (llegó mercadería)' },
  { key: 'modificar_stock', label: 'Descontar stock sin pedir permiso' },
  { key: 'editar_productos', label: 'Crear y editar productos, precios y categorías' },
  { key: 'eliminar_productos', label: 'Eliminar productos' },
  { key: 'clientes', label: 'Ver clientes y recibir abonos' },
  { key: 'pedidos', label: 'Gestionar pedidos' },
  { key: 'caja', label: 'Abrir y cerrar caja' },
] as const;

export type Permiso = (typeof PERMISOS)[number]['key'];
export type Permisos = Partial<Record<Permiso, boolean>>;

// Debe coincidir con el valor por defecto de scratch/permisos_cajera.sql
export const PERMISOS_POR_DEFECTO: Permisos = {
  vender: true,
  fiar: true,
  anular_ventas: true,
  agregar_stock: true,
  clientes: true,
  pedidos: true,
  caja: true,
};
