"use client";

import { useEffect, useState, useCallback, useMemo } from 'react';
import { PERMISOS, PERMISOS_POR_DEFECTO, esAdminPrincipal, type Permisos } from '@/lib/permisos';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { normalizeText, formatCurrency } from '@/lib/utils';
import { Database } from '@/types/database.types';

type UsuarioRow = Database['public']['Tables']['Usuario']['Row'];
type VentaRow = Database['public']['Tables']['Venta']['Row'];

interface UserMetrics {
  totalVentas: number;
  cantidadVentas: number;
  ticketPromedio: number;
}

interface AuditLogRow {
  id: string;
  id_usuario: string | null;
  modulo: string;
  accion: string;
  entidad_afectada: string;
  id_entidad: string;
  descripcion: string;
  old_values: any;
  new_values: any;
  fecha_hora: string;
}

async function llamarApiUsuarios(method: string, body?: unknown, query = '') {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`/api/usuarios${query}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(result.message || 'No se pudo completar la operación.');
}

export default function UsuariosPage() {
  const { role: currentRole, user: currentUser } = useAuth();
  
  // Estados generales
  const [usuarios, setUsuarios] = useState<UsuarioRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedUser, setSelectedUser] = useState<UsuarioRow | null>(null);
  const [metrics, setMetrics] = useState<UserMetrics | null>(null);
  const [historial, setHistorial] = useState<VentaRow[]>([]);
  const [search, setSearch] = useState('');
  
  // Pestañas (Metrics / Auditoría)
  const [activeTab, setActiveTab] = useState<'metrics' | 'audit'>('metrics');
  
  // Estados para Auditoría / Historial de Movimientos
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditTotalCount, setAuditTotalCount] = useState(0);
  const [auditPage, setAuditPage] = useState(1);
  const [auditLimit] = useState(10);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  
  // Filtros de Auditoría
  const [auditModulo, setAuditModulo] = useState<string>('todos');
  const [auditAccion, setAuditAccion] = useState<string>('todas');
  const [auditSearch, setAuditSearch] = useState<string>('');
  const [auditOrder, setAuditOrder] = useState<'desc' | 'asc'>('desc');
  
  // Estado local para notas internas
  const [userNotes, setUserNotes] = useState<Record<string, string>>({});
  
  // Estados para Modales
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formData, setFormData] = useState({
    id: '',
    email: '',
    nombre: '',
    apellido: '',
    rol: 'cajera' as UsuarioRow['rol'],
    activo: true,
    password: '',
    permisos: PERMISOS_POR_DEFECTO as Permisos
  });

  // Filtros de Fechas de Ventas
  const [fechaDesde, setFechaDesde] = useState(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]);
  const [fechaHasta, setFechaHasta] = useState(new Date().toISOString().split('T')[0]);

  const fetchUsuarios = useCallback(async () => {
    try {
      setLoading(true);
      const { data, error } = await (supabase.from('Usuario') as any)
        .select('*')
        .order('rol');
      if (error) throw error;
      setUsuarios(data || []);
    } catch (err: unknown) {
      console.error('Error cargando usuarios:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchUserStats = useCallback(async (user: UsuarioRow) => {
    setSelectedUser(user);
    setLoading(true);
    setExpandedLogId(null);
    setAuditPage(1);
    
    try {
      const { data, error } = await (supabase.from('Venta') as any)
        .select('id_venta, total_venta, fecha_venta, forma_pago')
        .eq('id_usuario_cajera', user.id)
        .gte('fecha_venta', fechaDesde)
        .lte('fecha_venta', `${fechaHasta}T23:59:59`)
        .neq('estado', 'anulada')
        .order('fecha_venta', { ascending: false });

      if (error) throw error;

      const ventas = (data as VentaRow[]) || [];
      const total = ventas.reduce((acc, v) => acc + (v.total_venta || 0), 0);
      const cantidad = ventas.length;
      
      setMetrics({
        totalVentas: total,
        cantidadVentas: cantidad,
        ticketPromedio: cantidad > 0 ? total / cantidad : 0
      });
      setHistorial(ventas);
    } catch (err: unknown) {
      console.error('Error cargando estadísticas:', err);
    } finally {
      setLoading(false);
    }
  }, [fechaDesde, fechaHasta]);

  // Carga de logs de auditoría paginados
  const fetchAuditLogs = useCallback(async (userId: string, page: number = 1, currentFilters?: any) => {
    try {
      setAuditLoading(true);
      const limit = auditLimit;
      const from = (page - 1) * limit;
      const to = from + limit - 1;

      const targetModulo = currentFilters?.modulo ?? auditModulo;
      const targetAccion = currentFilters?.accion ?? auditAccion;
      const targetSearch = currentFilters?.search ?? auditSearch;
      const targetOrder = currentFilters?.order ?? auditOrder;

      let query = (supabase.from('AuditLog') as any)
        .select('*', { count: 'exact' })
        .eq('id_usuario', userId);

      if (targetModulo !== 'todos') {
        query = query.eq('modulo', targetModulo);
      }
      if (targetAccion !== 'todas') {
        query = query.eq('accion', targetAccion);
      }
      if (targetSearch.trim() !== '') {
        query = query.or(`descripcion.ilike.%${targetSearch}%,entidad_afectada.ilike.%${targetSearch}%`);
      }

      const { data, count, error } = await query
        .order('fecha_hora', { ascending: targetOrder === 'asc' })
        .range(from, to);

      if (error) throw error;

      setAuditLogs(data || []);
      setAuditTotalCount(count || 0);
    } catch (err) {
      console.error('Error cargando logs de auditoría:', err);
    } finally {
      setAuditLoading(false);
    }
  }, [auditModulo, auditAccion, auditSearch, auditOrder, auditLimit]);

  // Ejecuta la carga de auditoría cuando se cambia de pestaña o usuario
  useEffect(() => {
    if (selectedUser && activeTab === 'audit') {
      fetchAuditLogs(selectedUser.id, auditPage);
    }
  }, [selectedUser, activeTab, auditPage, fetchAuditLogs]);

  // Manejador reactivo para cambios en filtros
  const handleFilterChange = (updates: { modulo?: string; accion?: string; search?: string; order?: 'desc' | 'asc' }) => {
    if (!selectedUser) return;
    setAuditPage(1);
    setExpandedLogId(null);
    
    const newModulo = updates.modulo ?? auditModulo;
    const newAccion = updates.accion ?? auditAccion;
    const newSearch = updates.search ?? auditSearch;
    const newOrder = updates.order ?? auditOrder;

    if (updates.modulo !== undefined) setAuditModulo(updates.modulo);
    if (updates.accion !== undefined) setAuditAccion(updates.accion);
    if (updates.search !== undefined) setAuditSearch(updates.search);
    if (updates.order !== undefined) setAuditOrder(updates.order);

    fetchAuditLogs(selectedUser.id, 1, {
      modulo: newModulo,
      accion: newAccion,
      search: newSearch,
      order: newOrder
    });
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setLoading(true);
      await llamarApiUsuarios(formData.id ? 'PATCH' : 'POST', {
        ...formData,
        nombre: normalizeText(formData.nombre),
        apellido: normalizeText(formData.apellido)
      });
      setSelectedUser(null);

      setIsModalOpen(false);
      fetchUsuarios();
    } catch (err: any) {
      console.error('ERROR DETALLADO EN GESTIÓN DE USUARIOS:', err);
      const message = err?.message || err?.details || JSON.stringify(err);
      alert('⚠️ Error al guardar usuario:\n\n' + message);
    } finally {
      setLoading(false);
    }
  };

  const [guardandoCuenta, setGuardandoCuenta] = useState(false);
  const [claveNueva, setClaveNueva] = useState<{ id: string; valor: string } | null>(null);

  // Guarda un cambio puntual (un permiso o la contraseña) sin abrir el formulario.
  const actualizarCuenta = async (user: UsuarioRow, cambios: { permisos?: Permisos; password?: string }) => {
    setGuardandoCuenta(true);
    try {
      const permisos = cambios.permisos ?? (user as any).permisos ?? PERMISOS_POR_DEFECTO;
      await llamarApiUsuarios('PATCH', { ...user, permisos, password: cambios.password ?? '' });
      const nuevo = { ...user, permisos } as UsuarioRow;
      setSelectedUser(actual => (actual?.id === user.id ? nuevo : actual));
      setUsuarios(lista => lista.map(u => (u.id === user.id ? nuevo : u)));
      return true;
    } catch (err: any) {
      alert('No se pudo guardar el cambio: ' + err.message);
      return false;
    } finally {
      setGuardandoCuenta(false);
    }
  };

  const guardarClave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUser || !claveNueva) return;
    if (await actualizarCuenta(selectedUser, { password: claveNueva.valor })) {
      setClaveNueva(null);
      alert('Contraseña cambiada.');
    }
  };

  // La única administradora activa no puede dejar de serlo.
  const motivoBloqueo = (u?: { email?: string; rol?: string; activo?: boolean } | null): string | null => {
    if (!u) return null;
    if (esAdminPrincipal(u.email)) return 'Es la administradora principal: no se le puede cambiar el tipo, bloquear ni eliminar.';
    if (u.rol === 'admin' && u.activo === true && usuarios.filter(x => x.rol === 'admin' && x.activo).length === 1) {
      return 'Es la única administradora: primero deja a otra persona como administradora.';
    }
    return null;
  };

  // Pasa la cuenta de cajera a administradora o al revés.
  const cambiarRango = async (u: UsuarioRow) => {
    const nuevoRol = u.rol === 'admin' ? 'cajera' : 'admin';
    const mensaje = nuevoRol === 'admin'
      ? `¿Pasar a ${u.nombre || u.email} a administradora? Podrá ver todo y gestionar cuentas.`
      : `¿Pasar a ${u.nombre || u.email} a cajera? Solo podrá hacer lo que le dejes marcado en Permisos.`;
    if (!window.confirm(mensaje)) return;
    setGuardandoCuenta(true);
    try {
      await llamarApiUsuarios('PATCH', { ...u, rol: nuevoRol, password: '' });
      const nuevo = { ...u, rol: nuevoRol } as UsuarioRow;
      setSelectedUser(actual => (actual?.id === u.id ? nuevo : actual));
      setUsuarios(lista => lista.map(x => (x.id === u.id ? nuevo : x)));
    } catch (err: any) {
      alert('No se pudo cambiar el tipo de cuenta: ' + err.message);
    } finally {
      setGuardandoCuenta(false);
    }
  };

  const handleToggleStatus = async (user: UsuarioRow) => {
    if (user.id === currentUser?.id) {
      alert('No puedes deshabilitar tu propia cuenta.');
      return;
    }

    try {
      await llamarApiUsuarios('PATCH', { ...user, activo: !user.activo, password: '' });
    } catch (err: any) {
      alert('Error: ' + err.message);
      return;
    }
    {
      fetchUsuarios();
      if (selectedUser?.id === user.id) {
        setSelectedUser({...user, activo: !user.activo});
      }
    }
  };

  const handleDeleteUser = async (userId: string) => {
    if (userId === currentUser?.id) {
      alert('No puedes eliminar tu propia cuenta administrativa.');
      return;
    }

    if (window.confirm('¿Estás seguro de eliminar este acceso? El usuario no podrá operar en el sistema.')) {
      try {
        await llamarApiUsuarios('DELETE', undefined, `?id=${userId}`);
        setSelectedUser(null);
        fetchUsuarios();
      } catch (err: any) {
        alert(err.message);
      }
    }
  };

  const filteredUsers = useMemo(() => {
    const term = normalizeText(search);
    return usuarios.filter(u => 
      normalizeText(u.nombre || '').includes(term) || 
      normalizeText(u.apellido || '').includes(term) || 
      u.email.toLowerCase().includes(term)
    );
  }, [usuarios, search]);

  useEffect(() => {
    if (currentRole === 'admin') fetchUsuarios();
  }, [currentRole, fetchUsuarios]);

  // En celular y tablet se ve la lista o el detalle (no ambos): al cambiar, volvemos arriba.
  const idSeleccionado = selectedUser?.id ?? null;
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [idSeleccionado]);

  if (currentRole !== 'admin') {
    return <div className="p-20 text-center font-black text-red-500 uppercase tracking-[0.5em] animate-pulse">Acceso Denegado</div>;
  }

  // Mapeador de estilos visuales para acciones de auditoría
  const getActionBadgeStyles = (accion: string) => {
    switch (accion) {
      case 'creacion':
        return { bg: 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900', icon: '➕' };
      case 'edicion':
        return { bg: 'bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-400 border border-blue-200 dark:border-blue-900', icon: '✏️' };
      case 'eliminacion':
      case 'anulacion':
        return { bg: 'bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-400 border border-rose-200 dark:border-rose-900', icon: '🗑️' };
      case 'cambio_precio':
        return { bg: 'bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-900', icon: '💰' };
      case 'cambio_stock':
        return { bg: 'bg-purple-50 dark:bg-purple-950/30 text-purple-700 dark:text-purple-400 border border-purple-200 dark:border-purple-900', icon: '📦' };
      case 'activacion':
      case 'desactivacion':
        return { bg: 'bg-slate-50 dark:bg-slate-950/30 text-slate-700 dark:text-gray-500 border border-slate-200 dark:border-slate-900', icon: '🔒' };
      default:
        return { bg: 'bg-gray-50 dark:bg-gray-950/30 text-gray-700 dark:text-gray-400 border border-gray-200 dark:border-gray-900', icon: '⚙️' };
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      
      {/* Header Administrativo (en celular/tablet se oculta mientras se ve el detalle de una cuenta) */}
      <div className={`${selectedUser ? 'hidden xl:block' : ''} bg-white dark:bg-gray-800 p-4 sm:p-8 xl:p-10 rounded-[2rem] sm:rounded-[3rem] shadow-sm border border-gray-100 dark:border-gray-700 space-y-4`}>
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-4xl font-black text-gray-900 dark:text-gray-900 tracking-tighter italic">Personal & Roles</h1>
            <p className="text-[10px] font-black text-gray-400 uppercase tracking-[0.3em] mt-1 sm:mt-2 opacity-60 italic">Gestión Centralizada de Operaciones</p>
          </div>
          <button
            type="button"
            onClick={() => {
              setFormData({ id: '', email: '', nombre: '', apellido: '', rol: 'cajera' as UsuarioRow['rol'], activo: true, password: '', permisos: PERMISOS_POR_DEFECTO });
              setIsModalOpen(true);
            }}
            className="w-full sm:w-auto sm:shrink-0 px-6 py-3 bg-blue-600 text-white rounded-2xl font-black text-sm min-h-[48px]"
          >
            ➕ Nueva cuenta
          </button>
        </div>
        <div className="relative">
          <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none">🔍</span>
          <input 
            type="text" 
            placeholder="Buscar por nombre o correo..." 
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full min-w-0 pl-12 pr-4 sm:pr-6 py-3 sm:py-4 bg-gray-50 dark:bg-gray-900 border-none rounded-2xl font-bold text-sm focus:ring-4 focus:ring-blue-600/10 transition-all"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[18rem_minmax(0,1fr)] gap-6">
        
        {/* Lado Izquierdo: Lista de Usuarios (en celular/tablet: pantalla completa; se oculta al abrir una cuenta) */}
        <div className={`${selectedUser ? 'hidden xl:block' : ''} min-w-0 space-y-3`}>
          <h2 className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-2">Equipo Operativo</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-2 xl:max-h-[700px] xl:overflow-y-auto xl:pr-1 custom-scrollbar">
            {loading && !selectedUser ? (
              <p className="p-10 text-center animate-pulse text-gray-400 font-black text-xs uppercase tracking-widest">Sincronizando...</p>
            ) : filteredUsers.map(u => (
              <button 
                key={u.id}
                onClick={() => fetchUserStats(u)}
                className={`w-full min-w-0 min-h-[64px] text-left p-3 sm:p-4 rounded-[2rem] border-2 transition-all relative overflow-hidden group ${!u.activo ? 'opacity-40 grayscale' : ''} ${selectedUser?.id === u.id ? 'border-blue-600 bg-blue-50 dark:bg-blue-900/10 shadow-xl' : 'border-transparent bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700/50 shadow-sm'}`}
              >
                <div className="flex items-center gap-3 sm:gap-4 relative z-10">
                  <div className={`w-12 h-12 sm:w-14 sm:h-14 shrink-0 rounded-2xl flex items-center justify-center font-black text-white shadow-lg text-lg ${u.rol === 'admin' ? 'bg-indigo-600' : 'bg-emerald-600'}`}>
                    {u.email.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-black text-gray-900 dark:text-gray-900 text-sm uppercase italic break-words">{u.nombre ? `${u.nombre} ${u.apellido || ''}` : u.email.split('@')[0]}</p>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1">
                      <span className={`text-[8px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full ${u.rol === 'admin' ? 'bg-indigo-50 text-indigo-600' : 'bg-emerald-50 text-emerald-600'}`}>{u.rol}</span>
                      {!u.activo && <span className="text-[8px] font-black uppercase tracking-widest px-2 py-0.5 bg-red-50 text-red-600 rounded-full">Inactivo</span>}
                    </div>
                  </div>
                </div>
                {selectedUser?.id === u.id && <div className="absolute right-0 top-0 bottom-0 w-1 bg-blue-600" />}
              </button>
            ))}
          </div>
        </div>

        {/* Lado Derecho: Gestión y Analítica */}
        <div className="min-w-0 space-y-6">
          {selectedUser ? (
            <div className="min-w-0 animate-in slide-in-from-right-10 duration-500">
              {/* Volver a la lista (solo celular y tablet) */}
              <button
                type="button"
                onClick={() => setSelectedUser(null)}
                className="xl:hidden mb-3 inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-2xl bg-white border border-gray-200 text-sm font-black text-gray-700 shadow-sm"
              >
                ← Volver a la lista
              </button>
              {/* Acciones de Gestión de Perfil */}
              <div className="bg-white dark:bg-gray-800 p-4 sm:p-8 xl:p-10 rounded-[2rem] sm:rounded-[3rem] border border-gray-100 dark:border-gray-700 shadow-sm space-y-6">
                <div className="flex flex-col sm:flex-row items-center gap-4 sm:gap-8 min-w-0">
                   <div className={`w-16 h-16 sm:w-24 sm:h-24 rounded-[1.5rem] sm:rounded-[2rem] flex items-center justify-center text-2xl sm:text-4xl font-black text-white shadow-2xl shrink-0 ${selectedUser.rol === 'admin' ? 'bg-indigo-600' : 'bg-emerald-600'}`}>
                    {selectedUser.email.charAt(0).toUpperCase()}
                  </div>
                  <div className="text-center sm:text-left min-w-0 max-w-full">
                    <h3 className="text-xl sm:text-3xl font-black text-gray-900 dark:text-gray-900 uppercase italic tracking-tighter break-words">{selectedUser.nombre ? `${selectedUser.nombre} ${selectedUser.apellido || ''}` : 'Usuario Genérico'}</h3>
                    <p className="text-xs sm:text-sm text-gray-400 font-bold uppercase tracking-[0.2em] mt-1 break-all">{selectedUser.email} • <span className="text-blue-600">{selectedUser.rol.toUpperCase()}</span></p>
                  </div>
                </div>
                <div className="grid grid-cols-1 min-[480px]:grid-cols-2 sm:flex sm:flex-wrap sm:justify-start gap-2">
                  <button 
                    onClick={() => {
                      setFormData({ 
                        id: selectedUser.id, 
                        email: selectedUser.email, 
                        nombre: selectedUser.nombre || '', 
                        apellido: selectedUser.apellido || '', 
                        rol: selectedUser.rol as UsuarioRow['rol'], 
                        activo: selectedUser.activo,
                        password: '',
                        permisos: ((selectedUser as any).permisos ?? PERMISOS_POR_DEFECTO) as Permisos
                      });
                      setIsModalOpen(true);
                    }}
                    className="min-h-[48px] px-4 py-3 rounded-2xl font-black text-xs leading-tight text-center uppercase tracking-widest bg-gray-100 dark:bg-gray-900 text-gray-600 dark:text-gray-300 hover:bg-gray-900 hover:text-white transition-all shadow-sm"
                  >
                    ✏️ Editar
                  </button>
                  <button
                    onClick={() => setClaveNueva({ id: selectedUser.id, valor: '' })}
                    className="min-h-[48px] px-4 py-3 rounded-2xl font-black text-xs leading-tight text-center uppercase tracking-widest bg-blue-50 text-blue-700"
                  >
                    🔑 Cambiar contraseña
                  </button>
                  <button
                    onClick={() => cambiarRango(selectedUser)}
                    disabled={!!motivoBloqueo(selectedUser) || selectedUser.id === currentUser?.id || guardandoCuenta}
                    title={motivoBloqueo(selectedUser) ?? (selectedUser.id === currentUser?.id ? 'No puedes cambiar tu propio tipo de cuenta' : undefined)}
                    className="min-h-[48px] px-4 py-3 rounded-2xl font-black text-xs leading-tight text-center uppercase tracking-widest bg-indigo-50 text-indigo-700 disabled:opacity-40"
                  >
                    {selectedUser.rol === 'admin' ? '⬇️ Pasar a cajera' : '⬆️ Pasar a administradora'}
                  </button>
                  <button 
                    onClick={() => handleToggleStatus(selectedUser)}
                    disabled={!!motivoBloqueo(selectedUser)}
                    title={motivoBloqueo(selectedUser) ?? undefined}
                    className={`min-h-[48px] px-4 py-3 rounded-2xl font-black text-xs leading-tight text-center uppercase tracking-widest transition-all shadow-sm disabled:opacity-40 ${selectedUser.activo ? 'bg-amber-50 text-amber-600 hover:bg-amber-600 hover:text-white' : 'bg-emerald-50 text-emerald-600 hover:bg-emerald-600 hover:text-white'}`}
                  >
                    {selectedUser.activo ? 'Suspender' : 'Reactivar'}
                  </button>
                  <button 
                    onClick={() => handleDeleteUser(selectedUser.id)}
                    disabled={!!motivoBloqueo(selectedUser)}
                    title={motivoBloqueo(selectedUser) ?? undefined}
                    className="min-h-[48px] px-4 py-3 rounded-2xl font-black text-xs leading-tight text-center uppercase tracking-widest bg-red-50 text-red-600 hover:bg-red-600 hover:text-white transition-all shadow-sm disabled:opacity-40"
                  >
                    🗑️ Eliminar
                  </button>
                </div>
              </div>

              {claveNueva?.id === selectedUser.id && (
                <form onSubmit={guardarClave} className="mt-4 bg-white p-4 sm:p-6 rounded-2xl border border-blue-200 flex flex-col sm:flex-row gap-3 min-w-0">
                  <input
                    autoFocus
                    required
                    type="text"
                    minLength={8}
                    autoComplete="off"
                    placeholder="Contraseña nueva (mínimo 8 caracteres)"
                    value={claveNueva.valor}
                    onChange={e => setClaveNueva({ id: selectedUser.id, valor: e.target.value })}
                    className="min-w-0 w-full flex-1 p-3 rounded-xl border border-gray-300 text-gray-900"
                  />
                  <button disabled={guardandoCuenta} className="min-h-[48px] px-5 py-3 rounded-xl bg-blue-600 text-white font-bold disabled:opacity-50">Guardar</button>
                  <button type="button" onClick={() => setClaveNueva(null)} className="min-h-[48px] px-5 py-3 rounded-xl text-gray-600 font-bold">Cancelar</button>
                </form>
              )}

              {/* Permisos */}
              <div className="my-6 bg-white p-4 sm:p-8 rounded-[2rem] border border-gray-100 shadow-sm min-w-0">
                <h4 className="text-lg font-bold text-gray-900">Permisos</h4>
                {selectedUser.rol === 'admin' ? (
                  <p className="text-sm text-gray-600 mt-1">{esAdminPrincipal(selectedUser.email) ? 'Administradora principal: tiene todos los permisos y no se pueden quitar.' : 'La administradora puede hacer todo. Para elegir sus permisos, pásala a cajera.'}</p>
                ) : (
                  <>
                    <p className="text-sm text-gray-600 mt-1 mb-3">Cada cambio se guarda al momento. La cajera lo ve al recargar la página.</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {PERMISOS.map(p => {
                        const actuales: Permisos = (selectedUser as any).permisos ?? PERMISOS_POR_DEFECTO;
                        return (
                          <label key={p.key} className="flex items-center gap-3 p-3 min-h-[48px] min-w-0 rounded-xl border border-gray-200 text-sm font-semibold text-gray-800 cursor-pointer leading-snug">
                            <input
                              type="checkbox"
                              className="w-6 h-6 min-h-0 min-w-0 shrink-0"
                              disabled={guardandoCuenta}
                              checked={actuales[p.key] === true}
                              onChange={e => actualizarCuenta(selectedUser, { permisos: { ...actuales, [p.key]: e.target.checked } })}
                            />
                            {p.label}
                          </label>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>

              {/* Nota Interna */}
              <div className="bg-white dark:bg-gray-800 p-4 sm:p-8 xl:p-10 rounded-[2rem] sm:rounded-[3rem] border border-gray-100 dark:border-gray-700 shadow-sm mb-6">
                <h3 className="text-[10px] font-black text-gray-400 uppercase tracking-[0.3em] mb-3 sm:mb-4 px-2">Comentario del perfil / Nota interna</h3>
                <textarea 
                  value={userNotes[selectedUser.id] || ''}
                  onChange={(e) => setUserNotes({ ...userNotes, [selectedUser.id]: e.target.value })}
                  placeholder="Escribe una nota privada sobre este colaborador... (Solo visible en esta sesión)"
                  className="w-full p-4 sm:p-6 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none font-medium text-sm focus:ring-4 focus:ring-gray-200 transition-all min-h-[100px] sm:min-h-[120px] resize-none"
                />
                <p className="text-[8px] font-bold text-gray-300 uppercase tracking-widest mt-2 sm:mt-3 px-2 italic opacity-50">Nota: Este comentario se maneja solo en memoria y no afecta la base de datos.</p>
              </div>

              {/* Selector de Pestañas (Ventas vs Auditoría) */}
              <div className="flex border-b border-gray-200 dark:border-gray-700 mb-4 sm:mb-8">
                <button
                  onClick={() => setActiveTab('metrics')}
                  className={`flex-1 min-w-0 min-h-[48px] px-2 py-3 text-center leading-tight font-black text-xs uppercase tracking-widest transition-all border-b-4 ${activeTab === 'metrics' ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-400 dark:text-gray-500 hover:text-gray-900 dark:hover:text-gray-900'}`}
                >
                  📈 Ventas & Estadísticas
                </button>
                <button
                  onClick={() => setActiveTab('audit')}
                  className={`flex-1 min-w-0 min-h-[48px] px-2 py-3 text-center leading-tight font-black text-xs uppercase tracking-widest transition-all border-b-4 ${activeTab === 'audit' ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-400 dark:text-gray-500 hover:text-gray-900 dark:hover:text-gray-900'}`}
                >
                  📜 Historial de Actividad
                </button>
              </div>

              {activeTab === 'metrics' ? (
                /* SECCIÓN ORIGINAL DE VENTAS & RENDIMIENTO */
                <div className="space-y-6 sm:space-y-8">
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-4 px-0 sm:px-4">
                    <h3 className="text-xs font-black text-gray-400 uppercase tracking-[0.3em]">Rendimiento Operativo</h3>
                    <div className="grid grid-cols-1 min-[380px]:grid-cols-2 sm:flex sm:items-center gap-2 sm:gap-3 bg-white dark:bg-gray-800 p-2 sm:p-3 rounded-2xl shadow-sm border border-gray-50 dark:border-gray-700 w-full sm:w-auto min-w-0">
                      <label className="flex items-center gap-2 min-w-0">
                        <span className="text-[9px] font-black text-gray-400 uppercase tracking-widest shrink-0">Desde</span>
                        <input type="date" value={fechaDesde} onChange={e => setFechaDesde(e.target.value)} className="min-w-0 w-full bg-transparent border-none p-0 text-base font-black text-blue-600 focus:ring-0 cursor-pointer min-h-[44px]" />
                      </label>
                      <span className="text-gray-300 mx-1 hidden sm:inline">→</span>
                      <label className="flex items-center gap-2 min-w-0">
                        <span className="text-[9px] font-black text-gray-400 uppercase tracking-widest shrink-0">Hasta</span>
                        <input type="date" value={fechaHasta} onChange={e => setFechaHasta(e.target.value)} className="min-w-0 w-full bg-transparent border-none p-0 text-base font-black text-blue-600 focus:ring-0 cursor-pointer min-h-[44px]" />
                      </label>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6">
                    <StatCard title="Ventas Totales" value={formatCurrency(metrics?.totalVentas || 0)} icon="💰" color="text-gray-900 dark:text-gray-900" />
                    <StatCard title="Total Tickets" value={`${metrics?.cantidadVentas || 0} U.`} icon="🧾" color="text-blue-600" />
                    <StatCard title="Ticket Promedio" value={formatCurrency(metrics?.ticketPromedio || 0)} icon="📊" color="text-emerald-600" />
                  </div>

                  <div className="bg-white dark:bg-gray-800 rounded-[3rem] border border-gray-100 dark:border-gray-700 overflow-hidden shadow-sm">
                    <div className="p-4 sm:p-8 border-b border-gray-50 dark:border-gray-700 bg-gray-50/20 dark:bg-gray-900/10 flex flex-wrap gap-2 justify-between items-center">
                      <h3 className="text-[10px] font-black text-gray-900 dark:text-gray-900 uppercase tracking-widest">Auditoría de Ventas</h3>
                      <span className="text-[9px] font-black text-gray-400 uppercase opacity-50">Cajero ID: {selectedUser.id.slice(0,8)}</span>
                    </div>
                    <div className="max-h-[60dvh] sm:max-h-[500px] overflow-auto custom-scrollbar">
                      {/* Desktop table */}
                      <table className="hidden md:table w-full text-left">
                        <thead className="bg-gray-50/50 dark:bg-gray-900/50 text-[10px] font-black text-gray-400 uppercase tracking-[0.2em] sticky top-0">
                          <tr>
                            <th className="px-6 xl:px-10 py-4 xl:py-6">Fecha / Hora</th>
                            <th className="px-6 xl:px-10 py-4 xl:py-6">Método de Pago</th>
                            <th className="px-6 xl:px-10 py-4 xl:py-6 text-right">Subtotal</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50 dark:divide-gray-800">
                          {historial.length === 0 ? (
                            <tr><td colSpan={3} className="p-10 xl:p-32 text-center text-gray-300 font-black uppercase tracking-widest italic opacity-40">Sin actividad de ventas</td></tr>
                          ) : historial.map(v => (
                            <tr key={v.id_venta} className="hover:bg-gray-50/50 dark:hover:bg-gray-700/20 transition-colors">
                              <td className="px-6 xl:px-10 py-4 xl:py-6">
                                <p className="font-black text-gray-900 dark:text-gray-900 text-sm">{new Date(v.fecha_venta).toLocaleDateString()}</p>
                                <p className="text-[9px] text-gray-400 font-black uppercase mt-1 tracking-widest">{new Date(v.fecha_venta).toLocaleTimeString()}</p>
                              </td>
                              <td className="px-6 xl:px-10 py-4 xl:py-6">
                                <span className={`px-4 py-1.5 rounded-xl text-[9px] font-black uppercase tracking-widest shadow-sm ${v.forma_pago === 'efectivo' ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-700'}`}>
                                  {v.forma_pago}
                                </span>
                              </td>
                              <td className="px-6 xl:px-10 py-4 xl:py-6 text-right font-black text-gray-900 dark:text-gray-900 text-lg xl:text-xl tracking-tighter">
                                {formatCurrency(v.total_venta)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {/* Mobile cards */}
                      <div className="md:hidden p-3 sm:p-4 space-y-3">
                        {historial.length === 0 ? (
                          <div className="p-8 text-center text-gray-300 font-black uppercase tracking-widest italic opacity-40">Sin actividad de ventas</div>
                        ) : historial.map(v => (
                          <div key={v.id_venta} className="bg-gray-50 dark:bg-gray-900/50 rounded-2xl p-4 border border-gray-200 dark:border-gray-700 space-y-2">
                            <div className="flex justify-between items-center">
                              <div>
                                <p className="font-black text-gray-900 dark:text-gray-900 text-sm">{new Date(v.fecha_venta).toLocaleDateString()}</p>
                                <p className="text-[9px] text-gray-400 font-black uppercase tracking-widest">{new Date(v.fecha_venta).toLocaleTimeString()}</p>
                              </div>
                              <span className={`px-3 py-1 rounded-xl text-[8px] font-black uppercase tracking-widest ${v.forma_pago === 'efectivo' ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-700'}`}>
                                {v.forma_pago}
                              </span>
                            </div>
                            <div className="flex justify-between items-center pt-2 border-t border-gray-200 dark:border-gray-700">
                              <span className="text-[9px] font-black text-gray-400 uppercase tracking-widest">Total</span>
                              <span className="font-black text-gray-900 dark:text-gray-900 text-lg tracking-tighter">{formatCurrency(v.total_venta)}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                /* NUEVA SECCIÓN DE AUDITORÍA AVANZADA */
                <div className="space-y-6">
                  
                  {/* Panel de Filtros Rápidos */}
                  <div className="bg-white dark:bg-gray-800 p-4 sm:p-8 rounded-[2rem] sm:rounded-[2.5rem] border border-gray-100 dark:border-gray-700 shadow-sm space-y-4 sm:space-y-6">
                    <div className="flex flex-col sm:flex-row gap-3">
                      {/* Búsqueda por texto */}
                      <div className="relative flex-1 min-w-0">
                        <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none">🔍</span>
                        <input
                          type="text"
                          placeholder="Buscar movimientos por texto o entidad..."
                          value={auditSearch}
                          onChange={e => handleFilterChange({ search: e.target.value })}
                          className="w-full min-w-0 pl-12 pr-4 py-3 sm:py-4 bg-gray-50 dark:bg-gray-900 border-none rounded-2xl font-bold text-base focus:ring-4 focus:ring-blue-600/10 transition-all"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 sm:gap-3">
                      {/* Filtro por Módulo */}
                      <div className="flex-1 min-w-[min(100%,12rem)]">
                        <select
                          value={auditModulo}
                          onChange={e => handleFilterChange({ modulo: e.target.value })}
                          className="w-full min-w-0 p-3 sm:p-4 bg-gray-50 dark:bg-gray-900 border-none rounded-2xl font-black text-base uppercase tracking-widest"
                        >
                          <option value="todos">🗂️ Todos los Módulos</option>
                          <option value="productos">📦 Productos</option>
                          <option value="ventas">💰 Ventas</option>
                          <option value="clientes">👥 Clientes</option>
                          <option value="usuarios">🔑 Usuarios</option>
                        </select>
                      </div>

                      {/* Filtro por Acción */}
                      <div className="flex-1 min-w-[min(100%,12rem)]">
                        <select
                          value={auditAccion}
                          onChange={e => handleFilterChange({ accion: e.target.value })}
                          className="w-full min-w-0 p-3 sm:p-4 bg-gray-50 dark:bg-gray-900 border-none rounded-2xl font-black text-base uppercase tracking-widest"
                        >
                          <option value="todas">⚙️ Todas las Acciones</option>
                          <option value="creacion">➕ Creaciones</option>
                          <option value="edicion">✏️ Ediciones</option>
                          <option value="eliminacion">🗑️ Eliminaciones</option>
                          <option value="anulacion">⚠️ Anulaciones</option>
                          <option value="cambio_precio">🏷️ Cambios de Precio</option>
                          <option value="cambio_stock">📊 Cambios de Stock</option>
                        </select>
                      </div>

                      {/* Ordenación */}
                      <div className="flex-1 min-w-[min(100%,12rem)]">
                        <select
                          value={auditOrder}
                          onChange={e => handleFilterChange({ order: e.target.value as 'desc' | 'asc' })}
                          className="w-full min-w-0 p-3 sm:p-4 bg-gray-50 dark:bg-gray-900 border-none rounded-2xl font-black text-base uppercase tracking-widest"
                        >
                          <option value="desc">🕒 Más Recientes</option>
                          <option value="asc">⏳ Más Antiguos</option>
                        </select>
                      </div>
                    </div>

                    {/* Filtros Rápidos Semánticos */}
                    <div className="flex flex-wrap gap-2 pt-2 sm:pt-3 border-t border-gray-100 dark:border-gray-700/50">
                      <span className="text-[9px] font-black text-gray-400 uppercase tracking-widest self-center mr-1 w-full min-[400px]:w-auto">Filtros:</span>
                      <button
                        onClick={() => handleFilterChange({ modulo: 'todos', accion: 'todas', search: '' })}
                        className={`px-4 py-2 rounded-xl text-[8px] font-black uppercase tracking-widest transition-all min-h-[44px] ${auditModulo === 'todos' && auditAccion === 'todas' && auditSearch === '' ? 'bg-blue-600 text-white shadow-sm' : 'bg-gray-100 dark:bg-gray-900 text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-800'}`}
                      >
                        Reset
                      </button>
                      <button
                        onClick={() => handleFilterChange({ modulo: 'productos', accion: 'todas' })}
                        className={`px-4 py-2 rounded-xl text-[8px] font-black uppercase tracking-widest transition-all min-h-[44px] ${auditModulo === 'productos' ? 'bg-blue-600 text-white shadow-sm' : 'bg-gray-100 dark:bg-gray-900 text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-800'}`}
                      >
                        📦 Productos
                      </button>
                      <button
                        onClick={() => handleFilterChange({ modulo: 'ventas', accion: 'todas' })}
                        className={`px-4 py-2 rounded-xl text-[8px] font-black uppercase tracking-widest transition-all min-h-[44px] ${auditModulo === 'ventas' ? 'bg-blue-600 text-white shadow-sm' : 'bg-gray-100 dark:bg-gray-900 text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-800'}`}
                      >
                        💰 Ventas
                      </button>
                      <button
                        onClick={() => handleFilterChange({ accion: 'edicion', modulo: 'todos' })}
                        className={`px-4 py-2 rounded-xl text-[8px] font-black uppercase tracking-widest transition-all min-h-[44px] ${auditAccion === 'edicion' ? 'bg-blue-600 text-white shadow-sm' : 'bg-gray-100 dark:bg-gray-900 text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-800'}`}
                      >
                        ✏️ Ediciones
                      </button>
                    </div>
                  </div>

                  {/* Línea de Tiempo (Timeline) */}
                  <div className="bg-white dark:bg-gray-800 p-4 sm:p-8 xl:p-10 rounded-[2rem] sm:rounded-[3rem] border border-gray-100 dark:border-gray-700 shadow-sm min-w-0">
                    {auditLoading ? (
                      <p className="p-10 sm:p-20 text-center animate-pulse text-gray-400 font-black text-xs uppercase tracking-widest">Buscando en historial de auditoría...</p>
                    ) : auditLogs.length === 0 ? (
                      <div className="text-center py-20">
                        <span className="text-5xl block mb-6 opacity-35">📭</span>
                        <h4 className="text-sm font-black text-gray-400 uppercase tracking-widest">Sin coincidencia en el historial</h4>
                        <p className="text-[10px] text-gray-400 mt-2">Intenta cambiar los filtros o expandir los parámetros de búsqueda.</p>
                      </div>
                    ) : (
                      <div className="relative border-l-2 border-gray-100 dark:border-gray-700 ml-3 sm:ml-4 pl-5 sm:pl-8 space-y-6 sm:space-y-8">
                        {auditLogs.map(log => {
                          const badge = getActionBadgeStyles(log.accion);
                          return (
                            <div key={log.id} className="relative group min-w-0">
                              {/* Punto en el Timeline */}
                              <div className={`absolute -left-[37px] sm:-left-[45px] top-1 w-6 h-6 sm:w-8 sm:h-8 rounded-full flex items-center justify-center text-[10px] sm:text-sm shadow-md transition-transform group-hover:scale-110 ${badge.bg}`}>
                                {badge.icon}
                              </div>

                              {/* Bloque del Evento */}
                              <div className="space-y-1 sm:space-y-2">
                                <div className="flex flex-wrap items-center gap-1 sm:gap-2">
                                  <span className={`text-[8px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md ${badge.bg}`}>
                                    {log.accion}
                                  </span>
                                  <span className="text-[8px] font-black text-blue-600 dark:text-blue-400 uppercase tracking-widest bg-blue-50 dark:bg-blue-950/20 px-2 py-0.5 rounded-md">
                                    {log.modulo}
                                  </span>
                                  <span className="text-[8px] sm:text-[9px] text-gray-300 font-black uppercase tracking-widest ml-auto">
                                    {new Date(log.fecha_hora).toLocaleDateString()} {new Date(log.fecha_hora).toLocaleTimeString()}
                                  </span>
                                </div>

                                <h4 className="font-bold text-gray-900 dark:text-gray-900 text-xs sm:text-sm">
                                  {log.descripcion}
                                </h4>

                                <p className="text-[9px] sm:text-[10px] text-gray-400 font-medium">
                                  Entidad: <span className="font-bold text-gray-600 dark:text-gray-300">{log.entidad_afectada}</span> • ID: <span className="font-mono bg-gray-50 dark:bg-gray-900 px-1 py-0.5 rounded text-gray-500 break-all">{log.id_entidad}</span>
                                </p>

                                {/* Botón para ver diferencias JSON */}
                                {(Object.keys(log.old_values || {}).length > 0 || Object.keys(log.new_values || {}).length > 0) && (
                                  <div className="pt-1">
                                    <button
                                      onClick={() => setExpandedLogId(expandedLogId === log.id ? null : log.id)}
                                      className="min-h-[44px] py-2 text-[9px] font-black text-blue-600 dark:text-blue-400 uppercase tracking-widest hover:underline flex items-center gap-1 text-left"
                                    >
                                      {expandedLogId === log.id ? '🔼 Ocultar Cambios Técnicos' : '🔽 Ver Cambios Técnicos (JSON)'}
                                    </button>

                                    {/* Panel de Cambios Técnicos Side-by-Side */}
                                    {expandedLogId === log.id && (
                                      <div className="mt-2 p-3 sm:p-5 bg-gray-50 dark:bg-gray-900 rounded-2xl border border-gray-100 dark:border-gray-800 text-xs font-mono grid grid-cols-1 2xl:grid-cols-2 gap-4 min-w-0 animate-in slide-in-from-top-2 duration-200">
                                        <div className="min-w-0">
                                          <p className="text-[9px] font-black text-red-500 uppercase tracking-widest mb-2 px-1">Valor Anterior</p>
                                          <pre className="p-3 bg-white dark:bg-gray-950 rounded-xl overflow-auto max-h-48 text-[10px] text-gray-600 dark:text-gray-400 custom-scrollbar border border-red-50 dark:border-red-950/20">
                                            {JSON.stringify(log.old_values, null, 2)}
                                          </pre>
                                        </div>
                                        <div className="min-w-0">
                                          <p className="text-[9px] font-black text-emerald-500 uppercase tracking-widest mb-2 px-1">Valor Nuevo</p>
                                          <pre className="p-3 bg-white dark:bg-gray-950 rounded-xl overflow-auto max-h-48 text-[10px] text-gray-800 dark:text-gray-200 custom-scrollbar border border-emerald-50 dark:border-emerald-950/20">
                                            {JSON.stringify(log.new_values, null, 2)}
                                          </pre>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Controles de Paginación */}
                    {auditTotalCount > auditLimit && (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-6 sm:pt-10 mt-6 sm:mt-10 border-t border-gray-100 dark:border-gray-700/50">
                        <span className="text-[9px] font-black text-gray-400 uppercase tracking-widest">
                          Mostrando {((auditPage - 1) * auditLimit) + 1} - {Math.min(auditPage * auditLimit, auditTotalCount)} de {auditTotalCount} movimientos
                        </span>
                        
                        <div className="grid grid-cols-2 sm:flex gap-2">
                          <button
                            disabled={auditPage === 1 || auditLoading}
                            onClick={() => setAuditPage(p => Math.max(p - 1, 1))}
                            className="min-h-[48px] px-4 py-2 bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300 disabled:opacity-40 transition-all"
                          >
                            ◀️ Anterior
                          </button>
                          
                          <button
                            disabled={(auditPage * auditLimit) >= auditTotalCount || auditLoading}
                            onClick={() => setAuditPage(p => p + 1)}
                            className="min-h-[48px] px-4 py-2 bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300 disabled:opacity-40 transition-all"
                          >
                            Siguiente ▶️
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="hidden xl:flex h-[700px] flex-col items-center justify-center p-10 text-center bg-white dark:bg-gray-800 rounded-[4rem] border border-gray-100 dark:border-gray-700 shadow-sm animate-in fade-in duration-700">
              <div className="w-32 h-32 bg-gray-50 dark:bg-gray-900 rounded-[2.5rem] flex items-center justify-center text-5xl mb-8 grayscale opacity-30">👥</div>
              <h3 className="text-3xl font-black text-gray-200 uppercase tracking-[0.4em] italic">Equipo & Roles</h3>
              <p className="text-xs font-bold text-gray-300 mt-6 max-w-sm uppercase leading-relaxed tracking-widest opacity-50">Selecciona un colaborador para supervisar sus métricas, permisos y actividad reciente en el sistema.</p>
            </div>
          )}
        </div>

      </div>

      {/* Modal de Usuario Premium */}
      {isModalOpen && (
        <div className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center p-0 sm:p-4 pt-[env(safe-area-inset-top)] bg-black/70 backdrop-blur-md">
          <div className="bg-white dark:bg-gray-800 w-full max-w-lg min-w-0 rounded-t-[2rem] sm:rounded-[2rem] p-5 sm:p-10 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-10 max-h-[92dvh] sm:max-h-[90dvh] overflow-y-auto overscroll-contain shadow-2xl animate-in slide-in-from-bottom sm:zoom-in-95 duration-300">
            <h2 className="text-2xl sm:text-4xl font-black text-gray-900 dark:text-gray-900 mb-2 italic tracking-tighter">
              {formData.id ? 'Editar cuenta' : 'Nueva cuenta'}
            </h2>
            <p className="text-[10px] font-black text-gray-400 uppercase tracking-[0.3em] mb-5 sm:mb-8">Configuración de Acceso</p>

            <form onSubmit={handleSaveUser} className="space-y-4 sm:space-y-6">
                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Tipo de cuenta</label>
                  <select disabled={formData.id !== '' && !!motivoBloqueo(usuarios.find(u => u.id === formData.id))} value={formData.rol} onChange={e => setFormData({...formData, rol: e.target.value as UsuarioRow['rol']})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none font-black text-base uppercase tracking-widest">
                    <option value="cajera">Cajera</option>
                    <option value="admin">Administradora</option>
                  </select>
                  {formData.id !== '' && !!motivoBloqueo(usuarios.find(u => u.id === formData.id)) && (
                    <p className="mt-2 px-2 text-xs font-bold text-amber-700">{motivoBloqueo(usuarios.find(u => u.id === formData.id))}</p>
                  )}
                </div>

              <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-4 sm:gap-6">
                <div className="min-w-0">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Nombre</label>
                  <input required value={formData.nombre || ''} onChange={e => setFormData({...formData, nombre: e.target.value})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none font-bold uppercase italic" placeholder="Juan" />
                </div>
                <div className="min-w-0">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Apellido</label>
                  <input required value={formData.apellido || ''} onChange={e => setFormData({...formData, apellido: e.target.value})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none font-bold uppercase italic" placeholder="Pérez" />
                </div>
              </div>

              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Correo para ingresar</label>
                <input 
                  required 
                  type="email" 
                  value={formData.email || ''} 
                  onChange={e => setFormData({...formData, email: e.target.value})} 
                  className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none font-bold"
                  placeholder="usuario@sistema.cl" 
                />
              </div>

              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">
                  {formData.id ? 'Nueva contraseña (vacío = no cambiar)' : 'Contraseña (mínimo 8 caracteres)'}
                </label>
                <input
                  type="text"
                  required={!formData.id}
                  minLength={8}
                  autoComplete="off"
                  value={formData.password}
                  onChange={e => setFormData({ ...formData, password: e.target.value })}
                  className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none font-bold"
                />
              </div>

              {formData.id ? (
                <p className="text-sm font-bold text-gray-500 px-2">Los permisos se marcan y quitan en el panel de la cuenta, bajo "Permisos". Cada cambio se guarda al momento.</p>
              ) : formData.rol === 'cajera' ? (
                <fieldset className="space-y-1">
                  <legend className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2 px-2">Qué puede hacer</legend>
                  {PERMISOS.map(p => (
                    <label key={p.key} className="flex items-center gap-3 p-2 min-h-[48px] min-w-0 text-sm font-bold text-gray-700 dark:text-gray-200 cursor-pointer leading-snug">
                      <input
                        type="checkbox"
                        className="w-6 h-6 min-h-0 min-w-0 shrink-0"
                        checked={formData.permisos[p.key] === true}
                        onChange={e => setFormData({ ...formData, permisos: { ...formData.permisos, [p.key]: e.target.checked } })}
                      />
                      {p.label}
                    </label>
                  ))}
                </fieldset>
              ) : (
                <p className="text-sm font-bold text-gray-500 px-2">La administradora puede hacer todo.</p>
              )}

              <div className="grid grid-cols-1 gap-4 sm:gap-6">
                <div className="min-w-0">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Vigencia</label>
                  <select disabled={formData.id !== '' && !!motivoBloqueo(usuarios.find(u => u.id === formData.id))} value={formData.activo ? 'true' : 'false'} onChange={e => setFormData({...formData, activo: e.target.value === 'true'})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none font-black text-base uppercase tracking-widest">
                    <option value="true">Activo</option>
                    <option value="false">Bloqueado</option>
                  </select>
                </div>
              </div>

              <div className="flex gap-3 sm:gap-4 pt-4 sm:pt-6">
                <button type="button" onClick={() => setIsModalOpen(false)} className="flex-1 min-h-[52px] font-black text-gray-500 uppercase text-xs tracking-widest">Cancelar</button>
                <button type="submit" disabled={loading} className="flex-[2] min-h-[52px] py-4 bg-gray-900 text-white font-black rounded-3xl shadow-2xl hover:bg-black transition-all uppercase tracking-widest text-xs active:scale-95">
                  {loading ? 'Guardando...' : formData.id ? 'Guardar cambios' : 'Crear cuenta'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

interface StatCardProps {
  title: string;
  value: string;
  icon: string;
  color?: string;
}

function StatCard({ title, value, icon, color }: StatCardProps) {
  return (
    <div className="min-w-0 bg-white dark:bg-gray-800 p-5 sm:p-5 xl:p-8 rounded-[2rem] sm:rounded-[3rem] border border-gray-100 dark:border-gray-700 shadow-sm transition-all hover:shadow-2xl group relative overflow-hidden">
      <div className="flex justify-between items-center gap-2 mb-3 sm:mb-5 relative z-10">
        <p className="text-[10px] font-black text-gray-400 uppercase tracking-[0.2em]">{title}</p>
        <div className="w-10 h-10 bg-gray-50 dark:bg-gray-900 rounded-xl flex items-center justify-center text-xl group-hover:scale-110 transition-transform shrink-0">{icon}</div>
      </div>
      <p className={`text-2xl font-black ${color || 'text-gray-900 dark:text-gray-900'} tracking-tighter relative z-10 break-all`}>{value}</p>
      <div className="absolute -right-4 -bottom-4 text-7xl opacity-5 group-hover:opacity-10 transition-opacity grayscale">{icon}</div>
    </div>
  );
}
