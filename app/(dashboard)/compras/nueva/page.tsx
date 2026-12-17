"use client";

import { precioFinal } from '@/lib/precios';
import { UNIDADES, nombreConMedida } from '@/lib/medidas';
import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { usePermisos } from '@/hooks/usePermisos';
import { useRouter } from 'next/navigation';
import { normalizeText, formatCurrency } from '@/lib/utils';
import { Database } from '@/types/database.types';

type ProductoRow = Database['public']['Tables']['Producto']['Row'];
type ProveedorRow = Database['public']['Tables']['Proveedor']['Row'];
type CategoriaRow = Database['public']['Tables']['Categoria']['Row'];

interface CompraItem extends ProductoRow {
  cantidad: number;
  costo_unitario: number;
  subtotal: number;
}

export default function NuevaCompraPage() {
  const { isMounted } = useAuth();
  const { puede, listo } = usePermisos();
  const router = useRouter();
  
  const [productos, setProductos] = useState<ProductoRow[]>([]);
  const [proveedores, setProveedores] = useState<ProveedorRow[]>([]);
  const [cart, setCart] = useState<CompraItem[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState('');
  
  const [categorias, setCategorias] = useState<CategoriaRow[]>([]);
  
  const [search, setSearch] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [loading, setLoading] = useState(false);

  // Estados para Creación Rápida
  const [isNewProvOpen, setIsNewProvOpen] = useState(false);
  const [newProvData, setNewProvData] = useState({ 
    nombre: '', rut: '', telefono: '', correo: '', direccion: '' 
  });
  
  const [isNewProdOpen, setIsNewProdOpen] = useState(false);
  const [newProdData, setNewProdData] = useState({ 
    nombre: '', codigo: '', costo: 0, venta: 0, categoria: '', stockMin: 5, contenido: '', unidad: '', ivaIncluido: true 
  });

  const fetchData = useCallback(async () => {
    try {
      const [pRes, provRes, catRes] = await Promise.all([
        (supabase.from('Producto') as any).select('*'),
        (supabase.from('Proveedor') as any).select('*'),
        (supabase.from('Categoria') as any).select('*')
      ]);
      setProductos(pRes.data || []);
      setProveedores(provRes.data || []);
      setCategorias(catRes.data || []);
    } catch (err: unknown) {
      console.error('Error fetching data:', err);
    }
  }, []);

  useEffect(() => {
    if (!isMounted || !listo) return;
    if (!puede('compras')) { router.push('/cajera'); return; }
    fetchData();
  }, [puede, listo, router, isMounted, fetchData]);

  // Búsqueda Robusta
  const filteredProducts = useMemo(() => {
    const term = normalizeText(search);
    if (!term) return [];
    return productos.filter(p => 
      normalizeText(nombreConMedida(p)).includes(term) || 
      (p.codigo_barra && p.codigo_barra.includes(term))
    ).slice(0, 8);
  }, [search, productos]);

  const handleCreateProvider = async () => {
    const nombreNorm = normalizeText(newProvData.nombre);
    if (!nombreNorm) return;

    try {
      setLoading(true);
      const { data: exist } = await (supabase.from('Proveedor') as any)
        .select('id_proveedor')
        .eq('nombre_empresa', nombreNorm)
        .maybeSingle();
      
      if (exist) {
        alert('Ya existe un proveedor con ese nombre.');
        return;
      }

      const { data, error } = await (supabase.from('Proveedor') as any)
        .insert([{ 
          id_proveedor: crypto.randomUUID(),
          nombre_empresa: nombreNorm,
          rut_empresa: normalizeText(newProvData.rut),
          telefono_: newProvData.telefono,
          correo_: normalizeText(newProvData.correo),
          direccion: normalizeText(newProvData.direccion)
        }])
        .select().single();
      
      if (error) throw error;
      if (data) {
        setProveedores([...proveedores, data]);
        setSelectedProviderId(data.id_proveedor);
        setIsNewProvOpen(false);
        setNewProvData({ nombre: '', rut: '', telefono: '', correo: '', direccion: '' });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al crear proveedor';
      alert('Error: ' + message);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateProduct = async () => {
    const nombreNorm = normalizeText(newProdData.nombre);
    if (!nombreNorm) return;
    const contenido = Number(newProdData.contenido) || null;
    const unidad = newProdData.unidad || null;
    if (!!contenido !== !!unidad) {
      alert('Para la medida completa el contenido y la unidad, o deja ambos vacíos.');
      return;
    }

    try {
      setLoading(true);
      const { data: exist } = await (supabase.from('Producto') as any)
        .select('contenido, unidad_medida')
        .eq('nombre', nombreNorm);
      
      if (exist?.some((x: any) => (x.contenido ?? null) === contenido && (x.unidad_medida ?? null) === unidad)) {
        alert('Ya existe un producto con ese nombre.');
        return;
      }

      const { data, error } = await (supabase.from('Producto') as any)
        .insert([{ 
          nombre: nombreNorm, 
          contenido,
          unidad_medida: unidad,
          codigo_barra: String(newProdData.codigo || '').trim() || null,
          precio_compra: newProdData.costo,
          precio_venta_publico: precioFinal(newProdData.venta, newProdData.ivaIncluido),
          categoria: normalizeText(newProdData.categoria),
          stock_minimo: newProdData.stockMin,
          stock_actual: 0 
        }])
        .select().single();

      if (error) throw error;
      if (data) {
        setProductos([...productos, data]);
        addToCart(data);
        setIsNewProdOpen(false);
        setNewProdData({ nombre: '', codigo: '', costo: 0, venta: 0, categoria: '', stockMin: 5, contenido: '', unidad: '', ivaIncluido: true });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al crear producto';
      alert('Error: ' + message);
    } finally {
      setLoading(false);
    }
  };

  const updateItem = (id: string, qty: number, cost: number) => {
    setCart(cart.map(item => {
      if (item.id === id) {
        const newQty = Math.max(1, qty);
        const newCost = Math.max(0, cost);
        return { ...item, cantidad: newQty, costo_unitario: newCost, subtotal: newQty * newCost };
      }
      return item;
    }));
  };

  const addToCart = (product: ProductoRow) => {
    const existing = cart.find(item => item.id === product.id);
    if (existing) {
      updateItem(product.id, existing.cantidad + 1, existing.costo_unitario);
    } else {
      setCart([...cart, { ...product, cantidad: 1, costo_unitario: product.precio_compra || 0, subtotal: product.precio_compra || 0 }]);
    }
    setSearch('');
    setShowSearch(false);
  };

  const totalCompra = useMemo(() => cart.reduce((acc, curr) => acc + curr.subtotal, 0), [cart]);

  const compraEnCurso = useRef<{ clave: string; id: string } | null>(null);

  const handleGuardarCompra = async () => {
    if (!selectedProviderId || cart.length === 0) {
      alert('Seleccione un proveedor y añada productos.');
      return;
    }

    try {
      setLoading(true);
      const items = cart.map(item => ({ id_producto: item.id, cantidad: item.cantidad, costo: item.costo_unitario }));
      // El id se conserva si hay que reintentar, para no sumar el stock dos veces.
      const clave = JSON.stringify([selectedProviderId, items]);
      if (compraEnCurso.current?.clave !== clave) compraEnCurso.current = { clave, id: crypto.randomUUID() };

      const { error } = await (supabase as any).rpc('registrar_compra', {
        p_id: compraEnCurso.current.id,
        p_proveedor: selectedProviderId,
        p_items: items
      });
      if (error) throw new Error(error.message);
      compraEnCurso.current = null;

      alert('Compra registrada exitosamente.');
      router.push('/compras');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error en registro';
      alert('Error: ' + message);
    } finally {
      setLoading(false);
    }
  };

  if (!isMounted) return null;

  return (
    <div className="flex flex-col lg:flex-row gap-4 sm:gap-6 lg:gap-8 animate-in fade-in duration-500 pb-8 lg:pb-20 min-w-0">
      
      <div className="flex-1 min-w-0 space-y-4 sm:space-y-6">
        {/* Selector de Proveedor */}
        <div className="bg-white dark:bg-gray-800 p-4 sm:p-6 lg:p-8 rounded-[2.5rem] shadow-sm border border-gray-100 dark:border-gray-700">
          <div className="flex justify-between items-center gap-3 mb-2 sm:mb-4">
            <label className="min-w-0 text-[10px] font-black text-gray-400 uppercase tracking-[0.2em] block">Proveedor de Mercancía</label>
            <button onClick={() => setIsNewProvOpen(true)} className="shrink-0 min-h-[44px] px-2 text-[10px] font-black text-blue-600 uppercase tracking-widest hover:underline">Registrar Nuevo</button>
          </div>
          <div className="relative">
            <select 
              value={selectedProviderId} 
              onChange={e => setSelectedProviderId(e.target.value)}
              className="w-full min-w-0 p-4 pr-12 min-h-[52px] bg-gray-50 dark:bg-gray-900 rounded-2xl border-none font-bold text-gray-900 dark:text-white appearance-none focus:ring-4 focus:ring-blue-600/10 transition-all uppercase text-base truncate"
            >
              <option value="">-- Seleccionar Proveedor --</option>
              {proveedores.map(p => <option key={p.id_proveedor} value={p.id_proveedor}>{p.nombre_empresa.toUpperCase()}</option>)}
            </select>
            <div className="absolute right-5 top-1/2 -translate-y-1/2 pointer-events-none opacity-40">▼</div>
          </div>
        </div>

        {/* Buscador de Productos */}
        <div className="bg-white dark:bg-gray-800 p-4 sm:p-6 lg:p-8 rounded-[2.5rem] shadow-sm border border-gray-100 dark:border-gray-700 relative">
          <div className="flex justify-between items-center gap-3 mb-2 sm:mb-4">
            <label className="min-w-0 text-[10px] font-black text-gray-400 uppercase tracking-[0.2em] block">Buscar Productos</label>
            <button onClick={() => setIsNewProdOpen(true)} className="shrink-0 min-h-[44px] px-2 text-[10px] font-black text-blue-600 uppercase tracking-widest hover:underline">+ Crear Producto</button>
          </div>
          <div className="relative">
            <span className="absolute left-4 sm:left-5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none">🔍</span>
            <input 
              type="text" 
              placeholder="Nombre o escanea código..." 
              value={search}
              onChange={e => { setSearch(e.target.value); setShowSearch(e.target.value.length > 0); }}
              className="w-full pl-12 sm:pl-14 pr-4 sm:pr-6 py-4 min-h-[52px] bg-gray-50 dark:bg-gray-900 rounded-2xl border-none font-bold focus:ring-4 focus:ring-blue-600/10 transition-all"
            />
          </div>

          {showSearch && search && (
            <div className="absolute top-full left-0 right-0 mt-2 sm:mt-4 bg-white dark:bg-gray-800 border border-gray-100 dark:border-gray-700 rounded-[2rem] shadow-2xl z-50 overflow-hidden max-h-[60vh] overflow-y-auto animate-in slide-in-from-top-2 duration-300">
              {filteredProducts.length === 0 ? (
                <div className="p-6 sm:p-10 text-center text-gray-400 italic font-bold uppercase text-[10px] tracking-widest break-words">Sin resultados para &quot;{search}&quot;</div>
              ) : (
                <div className="divide-y divide-gray-50 dark:divide-gray-800">
                  {filteredProducts.map(p => (
                    <button 
                      key={p.id} 
                      onClick={() => addToCart(p)} 
                      className="w-full p-4 sm:p-6 min-h-[56px] text-left hover:bg-blue-50 dark:hover:bg-blue-900/10 transition-colors flex justify-between items-center gap-3 group"
                    >
                      <div className="min-w-0">
                        <p className="font-black text-gray-900 dark:text-white uppercase italic break-words">{nombreConMedida(p)}</p>
                        <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mt-1 break-all">{p.codigo_barra || 'SIN CÓDIGO'}</p>
                      </div>
                      <p className="shrink-0 font-black text-blue-600 text-base sm:text-lg group-hover:scale-110 transition-transform">{formatCurrency(p.precio_compra)}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Lista de Compra */}
        <div className="bg-white dark:bg-gray-800 rounded-[2.5rem] shadow-sm border border-gray-100 dark:border-gray-700 overflow-hidden">
          {/* Desktop table */}
          <div className="hidden md:block lg:hidden 2xl:block overflow-x-auto">
            <table className="w-full text-left">
              <thead className="bg-gray-50 dark:bg-gray-900/50 text-[10px] font-black text-gray-400 uppercase tracking-[0.2em]">
                <tr>
                  <th className="px-4 2xl:px-8 py-5">Producto</th>
                  <th className="px-4 2xl:px-8 py-5 text-center">Cantidad</th>
                  <th className="px-4 2xl:px-8 py-5 text-right">Costo Unitario</th>
                  <th className="px-4 2xl:px-8 py-5 text-right">Subtotal</th>
                  <th className="px-2 2xl:px-4 py-5"><span className="sr-only">Quitar</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-gray-800">
                {cart.map(item => (
                  <tr key={item.id} className="hover:bg-gray-50/50 dark:hover:bg-gray-700/20 transition-colors">
                    <td className="px-4 2xl:px-8 py-4">
                      <p className="font-black text-gray-900 dark:text-white uppercase italic break-words">{nombreConMedida(item)}</p>
                      <p className="text-[9px] font-black text-gray-400 uppercase tracking-widest">{item.codigo_barra}</p>
                    </td>
                    <td className="px-4 2xl:px-8 py-4">
                      <div className="flex justify-center">
                        <input 
                          type="number" 
                          value={item.cantidad} 
                          onChange={e => { e.target.value = e.target.value.replace(/^0+(?=\d)/, ''); updateItem(item.id, Number(e.target.value), item.costo_unitario) }} 
                          className="w-20 p-3 bg-gray-50 dark:bg-gray-900 rounded-xl text-center font-black text-blue-600 border-none focus:ring-2 focus:ring-blue-600/20" 
                        />
                      </div>
                    </td>
                    <td className="px-4 2xl:px-8 py-4">
                      <div className="flex justify-end">
                        <input 
                          type="number" 
                          value={item.costo_unitario} 
                          onChange={e => { e.target.value = e.target.value.replace(/^0+(?=\d)/, ''); updateItem(item.id, item.cantidad, Number(e.target.value)) }} 
                          className="w-28 2xl:w-32 p-3 bg-gray-50 dark:bg-gray-900 rounded-xl text-right font-black text-gray-900 dark:text-white border-none focus:ring-2 focus:ring-blue-600/20" 
                        />
                      </div>
                    </td>
                    <td className="px-4 2xl:px-8 py-4 text-right font-black text-blue-600 text-lg whitespace-nowrap">
                      {formatCurrency(item.subtotal)}
                    </td>
                    <td className="px-2 2xl:px-4 py-4 text-center">
                      <button onClick={() => setCart(cart.filter(i => i.id !== item.id))} aria-label="Quitar producto" className="w-11 h-11 inline-flex items-center justify-center text-red-400 hover:text-red-600 transition-colors">✕</button>
                    </td>
                  </tr>
                ))}
                {cart.length === 0 && (
                  <tr><td colSpan={5} className="p-12 text-center text-gray-300 font-black uppercase tracking-[0.3em] italic opacity-40">Lista de compra vacía</td></tr>
                )}
              </tbody>
            </table>
          </div>
          {/* Mobile cards */}
          <div className="md:hidden lg:block 2xl:hidden p-3 sm:p-4 space-y-3 sm:space-y-4">
            {cart.length === 0 ? (
              <div className="p-6 sm:p-8 text-center text-gray-300 font-black uppercase tracking-[0.3em] italic opacity-40">Lista de compra vacía</div>
            ) : cart.map(item => (
              <div key={item.id} className="bg-gray-50 dark:bg-gray-900/50 rounded-2xl p-3 sm:p-4 border border-gray-200 dark:border-gray-700 space-y-3">
                <div className="flex justify-between items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-black text-gray-900 dark:text-white uppercase italic text-sm break-words">{nombreConMedida(item)}</p>
                    <p className="text-[9px] font-black text-gray-400 uppercase tracking-widest break-words">{item.codigo_barra}</p>
                  </div>
                  <button onClick={() => setCart(cart.filter(i => i.id !== item.id))} aria-label="Quitar producto" className="w-11 h-11 -mt-1 -mr-1 flex items-center justify-center text-red-400 hover:text-red-600 shrink-0">✕</button>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="min-w-0">
                    <label className="text-[8px] font-black text-gray-400 uppercase tracking-widest block mb-1">Cant.</label>
                    <input 
                      type="number" 
                      value={item.cantidad} 
                      onChange={e => { e.target.value = e.target.value.replace(/^0+(?=\d)/, ''); updateItem(item.id, Number(e.target.value), item.costo_unitario) }} 
                      className="w-full min-w-0 p-2 min-h-[48px] bg-white dark:bg-gray-800 rounded-xl text-center font-black text-blue-600 border-none text-base focus:ring-2 focus:ring-blue-600/20" 
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="text-[8px] font-black text-gray-400 uppercase tracking-widest block mb-1">Costo U.</label>
                    <input 
                      type="number" 
                      value={item.costo_unitario} 
                      onChange={e => { e.target.value = e.target.value.replace(/^0+(?=\d)/, ''); updateItem(item.id, item.cantidad, Number(e.target.value)) }} 
                      className="w-full min-w-0 p-2 min-h-[48px] bg-white dark:bg-gray-800 rounded-xl text-right font-black text-gray-900 dark:text-white border-none text-base focus:ring-2 focus:ring-blue-600/20" 
                    />
                  </div>
                  <div className="col-span-2 flex justify-between items-center gap-3 pt-2 border-t border-gray-200 dark:border-gray-700">
                    <label className="text-[8px] font-black text-gray-400 uppercase tracking-widest block">Subtotal</label>
                    <p className="min-w-0 break-words text-right font-black text-blue-600 text-lg">{formatCurrency(item.subtotal)}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="w-full lg:w-96 lg:shrink-0 space-y-6 h-fit lg:sticky lg:top-24">
        <div className="bg-white dark:bg-gray-800 p-4 sm:p-6 lg:p-8 rounded-[3rem] shadow-2xl border border-gray-100 dark:border-gray-700">
          <h2 className="text-xs font-black text-gray-400 uppercase tracking-widest mb-4 lg:mb-8 text-center">Resumen de Recepción</h2>
          <div className="space-y-4 lg:space-y-8">
            <div className="flex justify-between items-center text-gray-400 font-black uppercase text-[10px] tracking-widest">
              <span>Ítems totales</span>
              <span className="text-gray-900 dark:text-white text-sm">{cart.length}</span>
            </div>
            <div className="bg-blue-50 dark:bg-blue-900/10 p-4 sm:p-6 rounded-[2.5rem] text-center border-2 border-blue-100 dark:border-blue-900/30">
              <p className="text-blue-600 font-black uppercase text-[9px] tracking-[0.3em] mb-2">Total Inversión</p>
              <p className="font-black text-3xl sm:text-4xl text-gray-900 dark:text-white tracking-tighter break-words">{formatCurrency(totalCompra)}</p>
            </div>
            <button 
              disabled={loading || cart.length === 0 || !selectedProviderId}
              onClick={handleGuardarCompra}
              className={`w-full py-4 sm:py-5 min-h-[56px] rounded-[2rem] font-black text-sm tracking-widest transition-all active:scale-95 shadow-2xl uppercase ${loading || cart.length === 0 || !selectedProviderId ? 'bg-gray-100 text-gray-300' : 'bg-gray-900 text-white hover:bg-black'}`}
            >
              {loading ? 'Sincronizando...' : 'Finalizar Recepción'}
            </button>
          </div>
        </div>
      </div>

      {/* MODAL: Nuevo Proveedor Rápido */}
      {isNewProvOpen && (
        <div className="fixed inset-0 z-[110] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-md">
          <div className="bg-white dark:bg-gray-800 w-full max-w-md rounded-t-[2rem] sm:rounded-[3rem] p-5 sm:p-8 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-8 shadow-2xl animate-in slide-in-from-bottom sm:zoom-in-95 overflow-y-auto overscroll-contain max-h-[92dvh] sm:max-h-[90dvh]">
            <h2 className="text-2xl sm:text-3xl font-black text-gray-900 dark:text-white mb-2 italic break-words">Nuevo Proveedor</h2>
            <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-6">Registro rápido</p>
            <div className="space-y-4 sm:space-y-5">
              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Empresa</label>
                <input value={newProvData.nombre} onChange={e => setNewProvData({...newProvData, nombre: e.target.value})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none min-h-[52px] font-bold uppercase italic" />
              </div>
              <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-4">
                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">RUT</label>
                  <input value={newProvData.rut} onChange={e => setNewProvData({...newProvData, rut: e.target.value})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none min-h-[52px] font-bold" />
                </div>
                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Teléfono</label>
                  <input value={newProvData.telefono} onChange={e => setNewProvData({...newProvData, telefono: e.target.value.replace(/\D/g, '').slice(0, 9)})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none min-h-[52px] font-bold" />
                </div>
              </div>
              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Correo</label>
                <input value={newProvData.correo} onChange={e => setNewProvData({...newProvData, correo: e.target.value})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none min-h-[52px] font-bold" />
              </div>
              <div className="flex gap-3 sm:gap-4 pt-4 sm:pt-6">
                <button onClick={() => setIsNewProvOpen(false)} className="flex-1 min-h-[52px] py-4 text-gray-400 font-black text-[10px] uppercase tracking-widest">Cerrar</button>
                <button onClick={handleCreateProvider} className="flex-[2] min-h-[52px] py-4 bg-gray-900 text-white rounded-[1.5rem] font-black text-[10px] uppercase tracking-widest shadow-2xl">Guardar Proveedor</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Nuevo Producto Rápido */}
      {isNewProdOpen && (
        <div className="fixed inset-0 z-[110] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-md">
          <div className="bg-white dark:bg-gray-800 w-full max-w-md rounded-t-[2rem] sm:rounded-[3rem] p-5 sm:p-8 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-8 shadow-2xl animate-in slide-in-from-bottom sm:zoom-in-95 overflow-y-auto overscroll-contain max-h-[92dvh] sm:max-h-[90dvh]">
            <h2 className="text-2xl sm:text-3xl font-black text-gray-900 dark:text-white mb-2 italic break-words">Crear Producto</h2>
            <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-6">Catálogo de Inventario</p>
            <div className="space-y-4 sm:space-y-5">
              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Descripción</label>
                <input value={newProdData.nombre} onChange={e => setNewProdData({...newProdData, nombre: e.target.value})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none min-h-[52px] font-bold uppercase italic" />
              </div>
              <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-4">
                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Contenido</label>
                  <input type="number" step="any" min="0" placeholder="Ej: 1.5" value={newProdData.contenido} onChange={e => setNewProdData({...newProdData, contenido: e.target.value})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none min-h-[52px] font-bold" />
                </div>
                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Unidad</label>
                  <select value={newProdData.unidad} onChange={e => setNewProdData({...newProdData, unidad: e.target.value})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none min-h-[52px] font-bold text-base">
                    <option value="">Sin medida</option>
                    {UNIDADES.map(u => <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-4">
                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Código</label>
                  <input value={newProdData.codigo} onChange={e => setNewProdData({...newProdData, codigo: e.target.value})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none min-h-[52px] font-bold" />
                </div>
                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Categoría</label>
                  <select value={newProdData.categoria} onChange={e => setNewProdData({...newProdData, categoria: e.target.value})} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none min-h-[52px] font-bold uppercase text-base">
                    <option value="">Seleccionar...</option>
                    {categorias.map(c => <option key={c.id} value={c.nombre}>{c.nombre.toUpperCase()}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-4">
                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Costo ($)</label>
                  <input type="number" value={newProdData.costo} onChange={e => { e.target.value = e.target.value.replace(/^0+(?=\d)/, ''); setNewProdData({...newProdData, costo: Number(e.target.value)}) }} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none min-h-[52px] font-black text-blue-600" />
                </div>
                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2 px-2">Precio de venta ($)</label>
                  <input type="number" value={newProdData.venta} onChange={e => { e.target.value = e.target.value.replace(/^0+(?=\d)/, ''); setNewProdData({...newProdData, venta: Number(e.target.value)}) }} className="w-full min-w-0 p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none min-h-[52px] font-black text-emerald-600" />
                </div>
              </div>
              <div>
                <label className="flex items-center gap-3 min-h-[44px] text-sm font-bold text-gray-800 dark:text-gray-200 cursor-pointer">
                  <input type="checkbox" className="w-6 h-6 min-h-0 min-w-0 shrink-0" checked={newProdData.ivaIncluido} onChange={e => setNewProdData({...newProdData, ivaIncluido: e.target.checked})} />
                  <span className="min-w-0">El precio que escribí ya incluye IVA</span>
                </label>
                <p className="mt-1 px-2 text-xs font-bold text-gray-600 dark:text-gray-300 break-words">Se venderá a: ${precioFinal(newProdData.venta, newProdData.ivaIncluido).toLocaleString('es-CL')}</p>
              </div>
              <div className="flex gap-3 sm:gap-4 pt-4 sm:pt-6">
                <button onClick={() => setIsNewProdOpen(false)} className="flex-1 min-h-[52px] py-4 text-gray-400 font-black text-[10px] uppercase tracking-widest">Cerrar</button>
                <button onClick={handleCreateProduct} className="flex-[2] min-h-[52px] py-4 bg-blue-600 text-white rounded-[1.5rem] font-black text-[10px] uppercase tracking-widest shadow-2xl">Crear y Añadir</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

