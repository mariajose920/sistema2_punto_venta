"use client";

export const dynamic = 'force-dynamic';

import { conMedida, nombreConMedida } from '@/lib/medidas';
import { useEffect, useState, useMemo, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { usePermisos } from '@/hooks/usePermisos';
import { formatCurrency, normalizeText, roundMoney } from '@/lib/utils';
import { Database } from '@/types/database.types';

type VentaRow = Database['public']['Tables']['Venta']['Row'];
type ProductoRow = Database['public']['Tables']['Producto']['Row'];
type UsuarioRow = Database['public']['Tables']['Usuario']['Row'];
type DetalleVentaRow = Database['public']['Tables']['DetalleVenta']['Row'];

interface ReportData {
  ventas: VentaRow[];
  productos: ProductoRow[];
  usuarios: UsuarioRow[];
  detalles: (DetalleVentaRow & { Producto: ProductoRow | null })[];
}

export default function ReportesPage() {
  const { isMounted } = useAuth();
  const { puede, listo } = usePermisos();
  const autorizado = puede('reportes');
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Filtros de fecha
  const [fechaDesde, setFechaDesde] = useState(new Date(new Date().setDate(new Date().getDate() - 30)).toLocaleDateString('en-CA'));
  const [fechaHasta, setFechaHasta] = useState(new Date().toLocaleDateString('en-CA'));

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const sessionInfo = await supabase.auth.getSession();
      const hasSession = Boolean(sessionInfo.data?.session);
      const userId = sessionInfo.data?.session?.user?.id ?? 'no_session';
      console.log('🔍 REPORTES DIAGNÓSTICO — Sesión:', { hasSession, userId, error: sessionInfo.error?.message ?? null });

      // 1. Fetch Ventas en rango
      // Los días se cuentan en la hora del equipo; la base guarda en UTC.
      const desde = new Date(`${fechaDesde}T00:00:00`).toISOString();
      const hasta = new Date(`${fechaHasta}T23:59:59.999`).toISOString();
      console.log('🔍 REPORTES DIAGNÓSTICO — Query Venta:', { desde, hasta });
      const { data: vData, error: vError } = await (supabase.from('Venta') as any)
        .select('*')
        .gte('fecha_venta', desde)
        .lte('fecha_venta', hasta)
        .neq('estado', 'anulada')
        .order('fecha_venta', { ascending: false });

      console.log('🔍 REPORTES DIAGNÓSTICO — Venta rows:', vData?.length ?? 0, 'error:', vError?.message ?? null);
      if (vData && vData.length > 0) {
        console.log('🔍 REPORTES DIAGNÓSTICO — Venta primera fila:', JSON.stringify(vData[0]));
        console.log('🔍 REPORTES DIAGNÓSTICO — Venta última fila:', JSON.stringify(vData[vData.length - 1]));
      }

      if (vError) throw vError;

      // 2. Fetch Detalles vinculados a esas ventas
      const ventaIds = (vData || []).map((v: any) => v.id_venta);
      console.log('🔍 REPORTES DIAGNÓSTICO — ventaIds count:', ventaIds.length);
      let dData: any[] = [];
      if (ventaIds.length > 0) {
        const { data: detData, error: detError } = await (supabase.from('DetalleVenta') as any)
          .select('*, Producto!detalleventa_id_producto_fkey(*)')
          .in('id_venta', ventaIds);
        console.log('🔍 REPORTES DIAGNÓSTICO — DetalleVenta rows:', detData?.length ?? 0, 'error:', detError?.message ?? null);
        if (detData && detData.length > 0) {
          console.log('🔍 REPORTES DIAGNÓSTICO — DetalleVenta first row:', JSON.stringify(detData[0]));
          // Verificar si Producto(*) nested se resolvió
          if (detData[0].Producto) {
            console.log('🔍 REPORTES DIAGNÓSTICO — Producto(*) nested OK, keys:', Object.keys(detData[0].Producto));
          } else {
            console.warn('🔍 REPORTES DIAGNÓSTICO — Producto(*) nested NULL — posible falta de FK o RLS');
          }
        }
        if (detError) throw detError;
        dData = detData || [];
      }

      // 3. Fetch Todos los productos (para stock y costos)
      const { data: pData, error: pError } = await (supabase.from('Producto') as any).select('*');
      console.log('🔍 REPORTES DIAGNÓSTICO — Producto rows:', pData?.length ?? 0, 'error:', pError?.message ?? null);
      if (pData && pData.length > 0) {
        console.log('🔍 REPORTES DIAGNÓSTICO — Producto primer nombre:', pData[0].nombre);
      }
      if (pError) throw pError;

      // 4. Fetch Usuarios
      const { data: uData, error: uError } = await (supabase.from('Usuario') as any).select('*');
      console.log('🔍 REPORTES DIAGNÓSTICO — Usuario rows:', uData?.length ?? 0, 'error:', uError?.message ?? null);
      if (uData && uData.length > 0) {
        console.log('🔍 REPORTES DIAGNÓSTICO — Usuario first:', uData[0].nombre, uData[0].email);
      }
      if (uError) throw uError;

      console.log('🔍 REPORTES DIAGNÓSTICO — RESUMEN:', {
        ventas: vData?.length ?? 0,
        detalles: dData.length,
        productos: pData?.length ?? 0,
        usuarios: uData?.length ?? 0,
      });

      setData({
        ventas: vData || [],
        productos: conMedida(pData as any[]),
        usuarios: uData || [],
        detalles: dData
      });

    } catch (err: any) {
      console.error('🔍 REPORTES DIAGNÓSTICO — ERROR en fetchData:', err.message ?? err);
      setError('Error al cargar los datos del reporte.');
    } finally {
      setLoading(false);
    }
  }, [fechaDesde, fechaHasta]);

  useEffect(() => {
    if (isMounted && listo && autorizado) {
      fetchData();
    }
  }, [isMounted, listo, autorizado, fetchData]);

  // Cálculos Memorizados
  const stats = useMemo(() => {
    if (!data) return null;

    const { ventas, detalles, productos, usuarios } = data;

    // A. Resumen General (con redondeo de montos)
    const totalVentas = roundMoney(ventas.reduce((acc, v) => acc + (v.total_venta || 0), 0));
    const cantidadVentas = ventas.length;
    const ticketPromedio = cantidadVentas > 0 ? roundMoney(totalVentas / cantidadVentas) : 0;

    const porMetodo = {
      efectivo: roundMoney(ventas.filter(v => v.forma_pago?.toLowerCase() === 'efectivo').reduce((acc, v) => acc + (v.total_venta || 0), 0)),
      transferencia: roundMoney(ventas.filter(v => v.forma_pago?.toLowerCase() === 'transferencia').reduce((acc, v) => acc + (v.total_venta || 0), 0)),
      tarjeta: roundMoney(ventas.filter(v => v.forma_pago?.toLowerCase() === 'tarjeta').reduce((acc, v) => acc + (v.total_venta || 0), 0)),
      fiado: roundMoney(ventas.filter(v => v.forma_pago?.toLowerCase() === 'fiado').reduce((acc, v) => acc + (v.total_venta || 0), 0)),
    };

    // B. Análisis de Productos (con redondeo de ganancias)
    const prodStats: Record<string, { cant: number; ganancia: number; nombre: string }> = {};
    detalles.forEach(d => {
      if (!d.id_producto) return;
      if (!prodStats[d.id_producto]) {
        prodStats[d.id_producto] = { cant: 0, ganancia: 0, nombre: nombreConMedida(d.Producto) || 'Producto Eliminado' };
      }
      prodStats[d.id_producto].cant += (d.cantidad || 0);
      
      const costo = d.Producto?.precio_compra || 0;
      const venta = d.precio_unitario_venta || 0;
      prodStats[d.id_producto].ganancia += (venta - costo) * (d.cantidad || 0);
    });

    const validProds = Object.values(prodStats).filter(p => p.cant > 0);
    validProds.forEach(p => p.ganancia = roundMoney(p.ganancia));

    const sortedByCant = [...validProds].sort((a, b) => b.cant - a.cant);
    const sortedByProfit = [...validProds].sort((a, b) => b.ganancia - a.ganancia);

    const stockBajo = productos.filter(p => p.stock_actual > 0 && p.stock_actual <= (p.stock_minimo || 5));
    const sinStock = productos.filter(p => p.stock_actual <= 0);

    // C. Rendimiento Cajeras (con redondeo de montos)
    const cajeraStats: Record<string, { monto: number; cant: number; nombre: string }> = {};
    ventas.forEach(v => {
      const cajeraId = v.id_usuario_cajera || 'unknown';
      if (!cajeraStats[cajeraId]) {
        const u = usuarios.find(user => user.id === cajeraId);
        const nombre = u ? `${u.nombre} ${u.apellido || ''}`.trim() : 'Cajera Desconocida';
        cajeraStats[cajeraId] = { monto: 0, cant: 0, nombre };
      }
      cajeraStats[cajeraId].monto += (v.total_venta || 0);
      cajeraStats[cajeraId].cant += 1;
    });
    
    // Redondear montos finales de cada cajera
    Object.keys(cajeraStats).forEach(key => {
      cajeraStats[key].monto = roundMoney(cajeraStats[key].monto);
    });

    const mejorCajera = Object.values(cajeraStats).sort((a, b) => b.monto - a.monto)[0] || null;

    return {
      totalVentas,
      cantidadVentas,
      ticketPromedio,
      porMetodo,
      masVendido: sortedByCant[0] || null,
      mayorGanancia: sortedByProfit[0] || null,
      menorGanancia: sortedByProfit[sortedByProfit.length - 1] || null,
      stockBajo,
      sinStock,
      cajeraStats: Object.values(cajeraStats).sort((a, b) => b.monto - a.monto),
      mejorCajera
    };
  }, [data]);

  // Función de exportación a CSV
  const exportCSV = () => {
    if (!data || !stats) return;

    let csvContent = "data:text/csv;charset=utf-8,";
    csvContent += "REPORTE DE VENTAS\n";
    csvContent += `Rango: ${fechaDesde} al ${fechaHasta}\n\n`;
    
    csvContent += "RESUMEN GENERAL\n";
    csvContent += `Total Ventas,${stats.totalVentas}\n`;
    csvContent += `Cantidad Ventas,${stats.cantidadVentas}\n`;
    csvContent += `Ticket Promedio,${stats.ticketPromedio}\n\n`;

    csvContent += "DETALLE POR METODO DE PAGO\n";
    csvContent += `Efectivo,${stats.porMetodo.efectivo}\n`;
    csvContent += `Transferencia,${stats.porMetodo.transferencia}\n`;
    csvContent += `Tarjeta,${stats.porMetodo.tarjeta}\n`;
    csvContent += `Fiado,${stats.porMetodo.fiado}\n\n`;

    csvContent += "DETALLE DE VENTAS EN EL PERIODO\n";
    csvContent += "ID Venta,Fecha,Cajera,Metodo,Total\n";
    data.ventas.forEach(v => {
      const u = data.usuarios.find(user => user.id === v.id_usuario_cajera);
      const cajera = u ? `${u.nombre} ${u.apellido || ''}` : 'N/A';
      csvContent += `${v.id_venta},${v.fecha_venta},${cajera},${v.forma_pago},${v.total_venta}\n`;
    });

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `Reporte_POS_${fechaDesde}_${fechaHasta}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  if (!isMounted || loading) {
    return <div className="p-8 sm:p-20 text-center animate-pulse font-black text-gray-400 uppercase tracking-widest break-words">Generando Inteligencia de Negocios...</div>;
  }

  if (!listo) return null;
  if (!autorizado) {
    return (
      <div className="p-8 sm:p-16 text-center max-w-2xl mx-auto bg-white dark:bg-gray-800 rounded-[2rem] sm:rounded-[3rem] border border-gray-100 shadow-2xl">
        <div className="text-5xl sm:text-6xl mb-4 sm:mb-6">🔒</div>
        <h2 className="text-2xl sm:text-3xl break-words font-black text-gray-900 dark:text-white uppercase italic tracking-tighter">Área Restringida</h2>
        <p className="text-gray-400 font-bold mt-4 leading-relaxed">No tienes permiso para ver Reportes y Análisis.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 sm:space-y-10 animate-in fade-in duration-700 min-w-0">
      
      {/* Header con Filtros */}
      <div className="bg-white dark:bg-gray-900 p-4 min-[400px]:p-5 sm:p-8 lg:p-10 rounded-[2rem] sm:rounded-[3rem] shadow-2xl border border-gray-50 dark:border-gray-800 space-y-4">
        <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-4xl font-black text-gray-900 dark:text-white tracking-tighter italic break-words">Reportes & Análisis</h1>
            <p className="text-[10px] font-black text-gray-400 uppercase tracking-[0.15em] sm:tracking-[0.3em] mt-1 sm:mt-2 opacity-60 break-words">Auditoría Financiera y Operativa</p>
          </div>
          <button 
            onClick={exportCSV}
            className="w-full sm:w-auto shrink-0 min-h-[48px] px-6 sm:px-8 py-3 sm:py-4 bg-emerald-600 text-white rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-emerald-700 transition-all shadow-lg active:scale-95 text-center"
          >
            📥 Exportar CSV
          </button>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="flex flex-col min-[480px]:flex-row min-[480px]:items-center gap-1 min-[480px]:gap-3 w-full sm:w-auto min-w-0 bg-gray-50 dark:bg-gray-800 px-4 py-2 sm:p-4 rounded-2xl border border-gray-100 dark:border-gray-700">
            <input type="date" aria-label="Fecha desde" value={fechaDesde} onChange={e => setFechaDesde(e.target.value)} className="w-full min-[480px]:w-auto min-w-0 bg-transparent border-none p-0 text-base font-black text-blue-600 focus:ring-0 cursor-pointer min-h-[44px]" />
            <span className="hidden min-[480px]:inline text-gray-300 font-black">→</span>
            <input type="date" aria-label="Fecha hasta" value={fechaHasta} onChange={e => setFechaHasta(e.target.value)} className="w-full min-[480px]:w-auto min-w-0 bg-transparent border-none p-0 text-base font-black text-blue-600 focus:ring-0 cursor-pointer min-h-[44px]" />
          </div>
        </div>
      </div>

      {/* A. Resumen General */}
      <div className="grid grid-cols-1 min-[480px]:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-6">
        <ReportCard title="Ventas Totales" value={formatCurrency(stats?.totalVentas || 0)} icon="💰" color="text-gray-900 dark:text-white" />
        <ReportCard title="Cantidad Ventas" value={`${stats?.cantidadVentas || 0} Operaciones`} icon="🧾" color="text-blue-600" />
        <ReportCard title="Ticket Promedio" value={formatCurrency(stats?.ticketPromedio || 0)} icon="📊" color="text-indigo-600" />
        <ReportCard title="Mejor Cajera" value={stats?.mejorCajera?.nombre || 'N/A'} icon="⭐" color="text-emerald-600" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 sm:gap-8">
        {/* Métodos de Pago */}
        <div className="min-w-0 bg-white dark:bg-gray-800 p-4 min-[400px]:p-5 sm:p-8 xl:p-10 rounded-[2rem] sm:rounded-[3rem] border border-gray-100 dark:border-gray-700 shadow-sm">
          <h3 className="text-xs font-black text-gray-400 uppercase tracking-widest mb-5 sm:mb-8">Flujo por Método de Pago</h3>
          <div className="space-y-5 sm:space-y-6">
            <PaymentRow label="Efectivo" value={stats?.porMetodo.efectivo || 0} total={stats?.totalVentas || 1} color="bg-emerald-500" />
            <PaymentRow label="Tarjeta" value={stats?.porMetodo.tarjeta || 0} total={stats?.totalVentas || 1} color="bg-blue-500" />
            <PaymentRow label="Transferencia" value={stats?.porMetodo.transferencia || 0} total={stats?.totalVentas || 1} color="bg-purple-500" />
            <PaymentRow label="Fiado" value={stats?.porMetodo.fiado || 0} total={stats?.totalVentas || 1} color="bg-amber-500" />
          </div>
        </div>

        {/* Productos Top */}
        <div className="min-w-0 lg:col-span-2 bg-white dark:bg-gray-800 p-4 min-[400px]:p-5 sm:p-8 xl:p-10 rounded-[2rem] sm:rounded-[3rem] border border-gray-100 dark:border-gray-700 shadow-sm overflow-hidden">
          <h3 className="text-xs font-black text-gray-400 uppercase tracking-widest mb-5 sm:mb-8">Análisis de Productos</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 2xl:grid-cols-3 gap-3 sm:gap-4">
            <div className="min-w-0 p-4 sm:p-5 bg-blue-50 dark:bg-blue-900/10 rounded-2xl border border-blue-100 dark:border-blue-900/30">
              <p className="text-[9px] font-black text-blue-600 uppercase tracking-widest mb-2">Más Vendido (Cantidad)</p>
              <p className="text-lg font-black text-gray-900 dark:text-white uppercase break-words">{stats?.masVendido?.nombre || 'N/A'}</p>
              <p className="text-xl sm:text-2xl font-black text-blue-600 mt-1 [overflow-wrap:anywhere]">{stats?.masVendido?.cant || 0} <span className="text-[10px] uppercase opacity-50">Unidades</span></p>
            </div>
            <div className="min-w-0 p-4 sm:p-5 bg-emerald-50 dark:bg-emerald-900/10 rounded-2xl border border-emerald-100 dark:border-emerald-900/30">
              <p className="text-[9px] font-black text-emerald-600 uppercase tracking-widest mb-2">Mayor Utilidad</p>
              <p className="text-lg font-black text-gray-900 dark:text-white uppercase break-words">{stats?.mayorGanancia?.nombre || 'N/A'}</p>
              <p className="text-xl sm:text-2xl font-black text-emerald-600 mt-1 [overflow-wrap:anywhere]">{formatCurrency(stats?.mayorGanancia?.ganancia || 0)} <span className="text-[10px] uppercase opacity-50">Ganancia Neta</span></p>
            </div>
            <div className="min-w-0 p-4 sm:p-5 bg-rose-50 dark:bg-rose-900/10 sm:max-lg:col-span-2 xl:max-2xl:col-span-2 rounded-2xl border border-rose-100 dark:border-rose-900/30">
              <p className="text-[9px] font-black text-rose-600 uppercase tracking-widest mb-2">Menor Utilidad</p>
              <p className="text-lg font-black text-gray-900 dark:text-white uppercase break-words">{stats?.menorGanancia?.nombre || 'N/A'}</p>
              <p className="text-xl sm:text-2xl font-black text-rose-600 mt-1 [overflow-wrap:anywhere]">{formatCurrency(stats?.menorGanancia?.ganancia || 0)} <span className="text-[10px] uppercase opacity-50">Ganancia Neta</span></p>
            </div>
          </div>

          <div className="mt-6 sm:mt-8">
            <h4 className="text-xs font-bold text-gray-500 mb-3">Alertas de inventario</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-3">
              {[
                { titulo: 'Sin stock', lista: stats?.sinStock || [], caja: 'bg-red-50 border-red-200', texto: 'text-red-700' },
                { titulo: 'Stock bajo', lista: stats?.stockBajo || [], caja: 'bg-amber-50 border-amber-200', texto: 'text-amber-700' },
              ].map(grupo => (
                <div key={grupo.titulo} className={`min-w-0 rounded-xl border p-3 ${grupo.caja}`}>
                  <p className={`text-sm font-bold mb-2 ${grupo.texto}`}>{grupo.titulo}: {grupo.lista.length}</p>
                  {grupo.lista.length === 0 ? (
                    <p className="text-sm text-gray-500">No hay productos.</p>
                  ) : (
                    <ul className="max-h-72 overflow-y-auto custom-scrollbar rounded-lg bg-white divide-y divide-gray-100">
                      {[...grupo.lista]
                        .sort((x, y) => (x.stock_actual || 0) - (y.stock_actual || 0) || String(x.nombre).localeCompare(String(y.nombre)))
                        .map(p => (
                          <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                            <span className="min-w-0 break-words text-gray-900">{p.nombre}</span>
                            <span className={`shrink-0 font-bold whitespace-nowrap ${grupo.texto}`}>{p.stock_actual ?? 0} un.</span>
                          </li>
                        ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* C. Rendimiento Cajeras */}
      <div className="bg-white dark:bg-gray-800 rounded-[2rem] sm:rounded-[3rem] border border-gray-100 dark:border-gray-700 shadow-sm overflow-hidden">
        <div className="p-4 sm:p-8 lg:p-10 border-b border-gray-50 dark:border-gray-700 flex justify-between items-center bg-gray-50/20 dark:bg-gray-900/10">
          <h3 className="min-w-0 break-words text-[10px] font-black text-gray-900 dark:text-white uppercase tracking-widest">Rendimiento Comparativo Cajeras</h3>
        </div>
        {/* Desktop table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-gray-50/50 dark:bg-gray-900/50 text-[10px] font-black text-gray-400 uppercase tracking-[0.2em]">
              <tr>
                <th className="px-4 lg:px-10 py-4 lg:py-6">Perfil / Colaboradora</th>
                <th className="px-4 lg:px-10 py-4 lg:py-6">Tickets Emitidos</th>
                <th className="px-4 lg:px-10 py-4 lg:py-6 text-right">Monto Recaudado</th>
                <th className="px-4 lg:px-10 py-4 lg:py-6 text-right">Porcentaje de Venta</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50 dark:divide-gray-800">
              {stats?.cajeraStats.map(c => (
                <tr key={c.nombre} className="hover:bg-gray-50/50 dark:hover:bg-gray-800/40 transition-colors">
                  <td className="px-4 lg:px-10 py-5 lg:py-8">
                    <div className="flex items-center gap-3 lg:gap-4">
                      <div className="w-10 h-10 shrink-0 bg-indigo-100 dark:bg-indigo-900/30 rounded-xl flex items-center justify-center text-indigo-600 font-black">
                        {c.nombre.charAt(0)}
                      </div>
                      <span className="font-black text-gray-900 dark:text-white uppercase text-sm italic">{c.nombre}</span>
                    </div>
                  </td>
                  <td className="px-4 lg:px-10 py-5 lg:py-8 font-bold text-gray-500 whitespace-nowrap">{c.cant} Ventas</td>
                  <td className="px-4 lg:px-10 py-5 lg:py-8 text-right font-black text-gray-900 dark:text-white text-lg lg:text-xl tracking-tighter whitespace-nowrap">{formatCurrency(c.monto)}</td>
                  <td className="px-4 lg:px-10 py-5 lg:py-8 text-right">
                    <div className="flex items-center justify-end gap-3">
                      <div className="w-16 lg:w-24 h-2 bg-gray-100 dark:bg-gray-900 rounded-full overflow-hidden">
                        <div className="h-full bg-blue-600" style={{ width: `${(c.monto / (stats.totalVentas || 1)) * 100}%` }}></div>
                      </div>
                      <span className="text-[10px] font-black text-blue-600">{Math.round((c.monto / (stats.totalVentas || 1)) * 100)}%</span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {/* Mobile cards */}
        <div className="md:hidden p-3 min-[400px]:p-4 space-y-3 min-[400px]:space-y-4">
          {stats?.cajeraStats.map(c => (
            <div key={c.nombre} className="bg-gray-50 dark:bg-gray-900/50 rounded-2xl p-4 min-[400px]:p-5 border border-gray-200 dark:border-gray-700 space-y-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <div className="w-10 h-10 bg-indigo-100 dark:bg-indigo-900/30 rounded-xl flex items-center justify-center text-indigo-600 font-black shrink-0">
                  {c.nombre.charAt(0)}
                </div>
                <div className="min-w-0 flex-1 basis-28">
                  <p className="font-black text-gray-900 dark:text-white uppercase text-sm italic break-words">{c.nombre}</p>
                  <p className="text-[10px] font-bold text-gray-500">{c.cant} Ventas</p>
                </div>
                <p className="shrink-0 ml-auto font-black text-gray-900 dark:text-white text-lg tracking-tighter">{formatCurrency(c.monto)}</p>
              </div>
              <div className="flex items-center gap-3 pt-2 border-t border-gray-200 dark:border-gray-700">
                <div className="flex-1 h-2 bg-gray-100 dark:bg-gray-900 rounded-full overflow-hidden">
                  <div className="h-full bg-blue-600" style={{ width: `${(c.monto / (stats.totalVentas || 1)) * 100}%` }}></div>
                </div>
                <span className="text-[10px] font-black text-blue-600 shrink-0">{Math.round((c.monto / (stats.totalVentas || 1)) * 100)}%</span>
              </div>
            </div>
          ))}
        </div>
      </div>

    </div>
  );
}

function ReportCard({ title, value, icon, color }: any) {
  return (
    <div className="min-w-0 bg-white dark:bg-gray-800 p-4 min-[400px]:p-5 sm:p-6 2xl:p-8 rounded-[2rem] sm:rounded-[2.5rem] border border-gray-100 dark:border-gray-700 shadow-sm transition-all hover:shadow-2xl group">
      <div className="flex justify-between items-center gap-2 mb-3 sm:mb-6">
        <p className="min-w-0 text-[10px] font-black text-gray-400 uppercase tracking-widest">{title}</p>
        <span className="text-2xl group-hover:scale-125 transition-transform shrink-0">{icon}</span>
      </div>
      <p className={`text-xl min-[400px]:text-2xl 2xl:text-3xl font-black ${color} tracking-tighter [overflow-wrap:anywhere]`}>{value}</p>
    </div>
  );
}

function PaymentRow({ label, value, total, color }: any) {
  const percentage = Math.round((value / total) * 100);
  return (
    <div className="space-y-2">
      <div className="flex justify-between items-start gap-3 text-[10px] font-black uppercase tracking-widest text-gray-500">
        <span className="min-w-0 break-words">{label}</span>
        <span className="shrink-0 text-gray-900 dark:text-white">{formatCurrency(value)}</span>
      </div>
      <div className="w-full h-3 bg-gray-50 dark:bg-gray-900 rounded-full overflow-hidden">
        <div className={`h-full ${color} transition-all duration-1000`} style={{ width: `${percentage}%` }}></div>
      </div>
    </div>
  );
}
