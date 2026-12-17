"use client";

import { precioFinal } from '@/lib/precios';
import { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import { useRouter } from 'next/navigation';

interface Componente {
  id: string;
  nombre: string;
  cantidad: number;
  precio_compra: number;
}

export default function CalculadoraCostos() {
  const [productos, setProductos] = useState<any[]>([]);
  const [componentes, setComponentes] = useState<Componente[]>([]);
  const [nuevoProducto, setNuevoProducto] = useState({
    nombre: '',
    categoria: 'General',
    precio_venta: 0,
    iva_incluido: true,
    codigo_barra: ''
  });
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  useEffect(() => {
    fetchProductos();
  }, []);

  const fetchProductos = async () => {
    const { data } = await supabase.from('Producto').select('*').order('nombre');
    if (data) setProductos(data);
  };

  const agregarComponente = (id: string) => {
    const prod = productos.find(p => p.id === id);
    if (!prod) return;

    if (componentes.find(c => c.id === id)) return;

    setComponentes([...componentes, { 
      id: prod.id, 
      nombre: prod.nombre, 
      cantidad: 1, 
      precio_compra: prod.precio_compra 
    }]);
  };

  const actualizarCantidad = (id: string, cant: number) => {
    setComponentes(componentes.map(c => c.id === id ? { ...c, cantidad: cant } : c));
  };

  const eliminarComponente = (id: string) => {
    setComponentes(componentes.filter(c => c.id !== id));
  };

  const costoTotal = componentes.reduce((acc, c) => acc + (c.precio_compra * c.cantidad), 0);
  const margen = precioFinal(nuevoProducto.precio_venta || 0, nuevoProducto.iva_incluido) - costoTotal;

  const guardarProducto = async () => {
    if (!nuevoProducto.nombre || nuevoProducto.precio_venta <= 0) {
      alert('Por favor ingresa nombre y precio de venta válido.');
      return;
    }

    setLoading(true);
    try {
      // 1. Crear el producto base
      const { data: prodData, error: prodError } = await (supabase as any).from('Producto').insert([{
        nombre: nuevoProducto.nombre,
        categoria: nuevoProducto.categoria,
        precio_compra: costoTotal,
        precio_venta_publico: precioFinal(nuevoProducto.precio_venta, nuevoProducto.iva_incluido),
        codigo_barra: nuevoProducto.codigo_barra || null,
        stock_actual: 0,
        stock_minimo: 5
      }]).select().single();

      if (prodError) throw prodError;

      // 2. Guardar la composición (Receta) si existe la tabla
      const composiciones = componentes.map(c => ({
        id_producto_padre: prodData.id,
        id_producto_componente: c.id,
        cantidad: c.cantidad
      }));

      const { error: compError } = await (supabase as any).from('ComposicionProducto').insert(composiciones);
      
      if (compError) {
        console.warn('No se pudo guardar la composición técnica, pero el producto fue creado.');
      }

      alert('¡Producto calculado y guardado con éxito!');
      router.push('/productos');
    } catch (err: any) {
      alert('Error: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 sm:space-y-8 min-w-0">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl sm:text-3xl font-black text-gray-900 dark:text-white break-words">Calculadora de Costos</h1>
        <p className="text-sm sm:text-base text-gray-500">Crea nuevos productos basados en el costo de ingredientes existentes.</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 sm:gap-8">
        
        {/* Selector de Ingredientes */}
        <div className="min-w-0 lg:col-span-2 space-y-6">
          <div className="bg-white dark:bg-gray-900 p-4 sm:p-6 rounded-2xl border border-gray-100 dark:border-gray-800 shadow-sm">
            <h2 className="text-lg font-bold mb-4">1. Seleccionar Componentes</h2>
            <select 
              className="w-full min-h-[48px] p-3 text-base rounded-xl border border-gray-200 dark:bg-gray-800 dark:text-white dark:border-gray-700 mb-4 sm:mb-6"
              onChange={(e) => agregarComponente(e.target.value)}
              value=""
            >
              <option value="" disabled>Seleccionar producto para añadir...</option>
              {productos.map(p => (
                <option key={p.id} value={p.id}>{p.nombre} (${p.precio_compra})</option>
              ))}
            </select>

            <div className="space-y-3">
              {componentes.map(c => (
                <div key={c.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 p-3 bg-gray-50 dark:bg-gray-800/50 rounded-xl">
                  <div className="flex-1 basis-36 min-w-0">
                    <p className="font-bold text-sm break-words">{c.nombre}</p>
                    <p className="text-xs text-gray-500 break-words">Costo unitario: ${c.precio_compra}</p>
                  </div>
                  <div className="flex items-center gap-2 sm:gap-4 shrink-0">
                    <input 
                      type="number" 
                      min="0.01" 
                      step="0.01"
                      value={c.cantidad}
                      onChange={(e) => { e.target.value = e.target.value.replace(/^0+(?=\d)/, ''); actualizarCantidad(c.id, parseFloat(e.target.value)) }}
                      inputMode="decimal"
                      className="w-20 min-h-[44px] p-2 text-base text-center rounded-lg border border-gray-200 dark:bg-gray-900 dark:text-white dark:border-gray-700"
                    />
                    <button onClick={() => eliminarComponente(c.id)} aria-label={`Quitar ${c.nombre}`} className="flex items-center justify-center min-w-[44px] min-h-[44px] text-red-500 hover:scale-110 transition-transform">🗑️</button>
                  </div>
                </div>
              ))}
              {componentes.length === 0 && (
                <p className="text-center py-8 text-gray-400 italic text-sm">No hay componentes seleccionados.</p>
              )}
            </div>
          </div>
        </div>

        {/* Resumen y Guardado */}
        <div className="min-w-0 space-y-5 sm:space-y-6">
          <div className="bg-blue-600 p-4 sm:p-6 rounded-2xl text-white shadow-xl shadow-blue-200 dark:shadow-none">
            <h2 className="text-lg font-bold mb-4">Resumen de Costos</h2>
            <div className="space-y-2">
              <div className="flex justify-between gap-3 text-blue-100">
                <span className="min-w-0">Costo de Producción:</span>
                <span className="font-bold text-white text-right break-all">${costoTotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between gap-3 text-blue-100">
                <span className="min-w-0">Precio de Venta:</span>
                <span className="font-bold text-white text-right break-all">${nuevoProducto.precio_venta.toFixed(2)}</span>
              </div>
              <div className="h-px bg-blue-500 my-4"></div>
              <div className="flex justify-between gap-3 text-lg sm:text-xl font-black">
                <span className="min-w-0">Margen:</span>
                <span className={`text-right break-all ${margen >= 0 ? 'text-green-300' : 'text-red-300'}`}>
                  ${margen.toFixed(2)}
                </span>
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-gray-900 p-4 sm:p-6 rounded-2xl border border-gray-100 dark:border-gray-800 shadow-sm space-y-4">
            <h2 className="text-lg font-bold">2. Datos del Producto</h2>
            <div>
              <label className="text-xs font-bold text-gray-400 uppercase">Nombre Final</label>
              <input 
                type="text" 
                placeholder="Ej: Pan con Huevo"
                className="w-full min-h-[48px] p-3 mt-1 text-base rounded-xl border border-gray-200 dark:bg-gray-800 dark:text-white dark:border-gray-700"
                value={nuevoProducto.nombre}
                onChange={(e) => setNuevoProducto({ ...nuevoProducto, nombre: e.target.value })}
              />
            </div>
            <div>
              <label className="text-xs font-bold text-gray-400 uppercase">Precio</label>
              <input 
                type="number" 
                inputMode="decimal"
                className="w-full min-h-[48px] p-3 mt-1 text-base rounded-xl border border-gray-200 dark:bg-gray-900 dark:border-gray-700 font-bold text-blue-600"
                value={nuevoProducto.precio_venta}
                onChange={(e) => { e.target.value = e.target.value.replace(/^0+(?=\d)/, ''); setNuevoProducto({ ...nuevoProducto, precio_venta: parseFloat(e.target.value) }) }}
              />
              <label className="mt-2 flex items-start gap-3 min-h-[44px] py-2 text-sm font-bold text-gray-800 dark:text-gray-200 cursor-pointer">
                <input type="checkbox" className="w-6 h-6 mt-[-2px] shrink-0" checked={nuevoProducto.iva_incluido} onChange={e => setNuevoProducto({ ...nuevoProducto, iva_incluido: e.target.checked })} />
                El precio que escribí ya incluye IVA
              </label>
              <p className="mt-1 text-sm font-bold text-gray-700 dark:text-gray-300 break-words">Se venderá a: ${precioFinal(nuevoProducto.precio_venta || 0, nuevoProducto.iva_incluido).toLocaleString('es-CL')} (IVA incluido)</p>
            </div>
            <button 
              onClick={guardarProducto}
              disabled={loading || componentes.length === 0}
              className="w-full min-h-[48px] py-4 bg-gray-900 dark:bg-blue-600 text-white rounded-xl font-bold hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-50"
            >
              {loading ? 'Guardando...' : 'Crear Producto Final'}
            </button>
          </div>
        </div>

      </div>
    </div>
  );
}
