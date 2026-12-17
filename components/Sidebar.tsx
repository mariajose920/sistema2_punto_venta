import { usePermisos } from '@/hooks/usePermisos';
import { puedeAbrir } from '@/lib/permisos';
import Link from 'next/link';
import type { User } from '@supabase/supabase-js';
import { Role } from '@/hooks/useAuth';
import LogoutButton from './LogoutButton';

const NAV_ITEMS = {
  shared: [
    { href: '/productos', label: 'Lista de Productos', icon: '📦' },
    { href: '/clientes', label: 'Lista de Clientes', icon: '👥' },
    { href: '/pedidos', label: 'Pedidos (Web)', icon: '📥' },
  ],
  admin: [
    { href: '/admin', label: 'Panel de Control', icon: '📊' },
    { href: '/caja', label: 'Gestión de Caja', icon: '💰' },
    { href: '/usuarios', label: 'Gestión de Usuarios', icon: '👮' },
    { href: '/admin/calculadora', label: 'Calculadora de Costos', icon: '🧮' },
    { href: '/compras', label: 'Compras y Proveedores', icon: '📥' },
    { href: '/mermas', label: 'Mermas', icon: '🗑️' },
    { href: '/reportes', label: 'Reportes y Análisis', icon: '📈' },
    { href: '/comparar-precios', label: 'Comparar Precios', icon: '🏷️' },
    { href: '/ventas/nueva', label: 'Nueva Venta', icon: '🛒' },
    { href: '/ventas/historial', label: 'Historial de Ventas', icon: '🧾' },
  ],
  cajera: [
    { href: '/cajera', label: 'Inicio Caja', icon: '🏠' },
    { href: '/caja', label: 'Gestión de Caja', icon: '💰' },
    { href: '/ventas/nueva', label: 'Nueva Venta', icon: '🛒' },
    { href: '/ventas/historial', label: 'Mi Historial', icon: '🧾' },
  ]
};

interface SidebarProps {
  role: Role | null;
  user: User | null;
  pathname: string;
}

export default function Sidebar({ role, user, pathname }: SidebarProps) {
  const { puede, listo } = usePermisos();
  const ver = (ruta: string) => listo && puedeAbrir(ruta, role, puede);
  return (
    <aside className="fixed inset-y-0 left-0 w-60 bg-white dark:bg-gray-900 border-r border-gray-200 dark:border-gray-800 hidden lg:flex flex-col z-30">
      {/* Logo / Marca */}
      <div className="h-16 flex items-center px-5 border-b border-gray-100 dark:border-gray-800">
        <Link href="/" className="flex items-center gap-3 group min-w-0">
          <div className="w-10 h-10 shrink-0 bg-blue-600 rounded-xl flex items-center justify-center text-white font-black text-xl group-hover:rotate-6 transition-transform shadow-lg shadow-blue-200 dark:shadow-none">
            B
          </div>
          <span className="font-black text-xl tracking-tight text-gray-900 dark:text-white truncate">
            Balague <span className="text-blue-600">Group</span>
          </span>
        </Link>
      </div>

      {/* Navegación */}
      <nav className="custom-scrollbar flex-1 min-h-0 overflow-y-auto py-4 px-3 space-y-4">
        <div>
          <p className="px-4 text-[11px] font-bold text-gray-400 uppercase tracking-[0.2em] mb-1">Principal</p>
          <div className="space-y-1">
            {role === 'admin' && NAV_ITEMS.admin.slice(0, 2).map(item => (
              <SidebarNavLink key={item.href} item={item} active={pathname === item.href} />
            ))}
            {role === 'cajera' && NAV_ITEMS.cajera.slice(0, 2).filter(i => ver(i.href)).map(item => (
              <SidebarNavLink key={item.href} item={item} active={pathname === item.href} />
            ))}
          </div>
        </div>
        <div>
          <p className="px-4 text-[11px] font-bold text-gray-400 uppercase tracking-[0.2em] mb-1">Ventas</p>
          <div className="space-y-1">
            {role === 'admin' && NAV_ITEMS.admin.slice(8, 10).map(item => (
              <SidebarNavLink key={item.href} item={item} active={pathname === item.href} />
            ))}
            {role === 'cajera' && NAV_ITEMS.cajera.slice(2).filter(i => ver(i.href)).map(item => (
              <SidebarNavLink key={item.href} item={item} active={pathname === item.href} />
            ))}
          </div>
        </div>
        <div>
          <p className="px-4 text-[11px] font-bold text-gray-400 uppercase tracking-[0.2em] mb-1">Catálogos</p>
          <div className="space-y-1">
            {NAV_ITEMS.shared.filter(i => ver(i.href)).map(item => (
              <SidebarNavLink key={item.href} item={item} active={pathname === item.href} />
            ))}
          </div>
        </div>
        {(role === 'admin' || [3, 4, 6, 7].some(i => ver(NAV_ITEMS.admin[i].href))) && (
          <div>
            <p className="px-4 text-[11px] font-bold text-gray-400 uppercase tracking-[0.2em] mb-1">Gestión</p>
            <div className="space-y-1">
              {NAV_ITEMS.admin.slice(2, 8).filter(item => role === 'admin' || ver(item.href)).map(item => (
                <SidebarNavLink key={item.href} item={item} active={pathname === item.href} />
              ))}
            </div>
          </div>
        )}
      </nav>

      {/* Footer del Sidebar (Perfil / Logout) */}
      <div className="p-3 border-t border-gray-100 dark:border-gray-800 shrink-0">
        <div className="flex items-center gap-3 mb-2 px-2">
          <div className="w-10 h-10 shrink-0 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center text-blue-600 font-bold">
            {user?.email?.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <p className="text-sm font-bold text-gray-900 dark:text-white break-all">{user?.email}</p>
            <p className="text-[10px] font-bold text-blue-600 uppercase tracking-wider">{role}</p>
          </div>
        </div>
        <LogoutButton />
      </div>
    </aside>
  );
}

function SidebarNavLink({ item, active }: { item: any; active: boolean }) {
  return (
    <Link
      href={item.href}
      className={`flex items-center gap-3 px-3 py-2 min-h-10 rounded-xl transition-all duration-200 font-bold text-sm group ${
        active
          ? 'bg-blue-600 text-white shadow-lg shadow-blue-200 dark:shadow-none'
          : 'text-gray-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-gray-800/50'
      }`}
    >
      <span className={`text-xl shrink-0 transition-transform ${active ? 'scale-110' : 'group-hover:scale-110'}`}>
        {item.icon}
      </span>
      <span className="min-w-0 break-words">{item.label}</span>
    </Link>
  );
}
