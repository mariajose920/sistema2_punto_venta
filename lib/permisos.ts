// Permisos que la administradora puede dar a cada cajera.
export const PERMISOS = [
  { key: 'vender', label: 'Hacer ventas' },
  { key: 'fiar', label: 'Vender fiado' },
  { key: 'anular_ventas', label: 'Anular ventas' },
  { key: 'ver_productos', label: 'Ver la lista de productos' },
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

// Apartados que puede abrir una cajera: basta con tener uno de los permisos.
// Lo que no está aquí es solo para la administradora.
const APARTADOS: [string, Permiso[]][] = [
  ['/ventas/nueva', ['vender']],
  ['/ventas/historial', ['vender', 'anular_ventas']],
  ['/productos', ['ver_productos', 'agregar_stock', 'modificar_stock', 'editar_productos', 'eliminar_productos']],
  ['/clientes', ['clientes']],
  ['/pedidos', ['pedidos']],
  ['/caja', ['caja']],
];

export function puedeAbrir(ruta: string, role: string | null | undefined, puede: (p: Permiso) => boolean): boolean {
  if (role === 'admin' || ruta === '/cajera') return true;
  const apartado = APARTADOS.find(([base]) => ruta === base || ruta.startsWith(`${base}/`));
  return !!apartado && apartado[1].some(puede);
}

// Cuenta principal: siempre administradora y activa; no se le puede cambiar el rango ni quitar permisos.
export const ADMIN_PRINCIPAL = 'admin@gmail.com';
export const esAdminPrincipal = (email?: string | null) => (email ?? '').trim().toLowerCase() === ADMIN_PRINCIPAL;
