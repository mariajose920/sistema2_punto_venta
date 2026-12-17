"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { conMedida } from '@/lib/medidas';

type Producto = { id: string; nombre: string; stock_actual: number; contenido: number | null; unidad_medida: string | null };
type Merma = { id: string; producto_nombre: string; cantidad: number; motivo: string; nota: string | null; costo_unitario: number; created_at: string };

const campo = 'block w-full min-w-0 mt-1 p-3 min-h-[48px] rounded-xl border border-gray-300 bg-white text-base text-gray-900';

export default function MermasPage() {
  const { role, isMounted } = useAuth();
  const [productos, setProductos] = useState<Producto[]>([]);
  const [mermas, setMermas] = useState<Merma[]>([]);
  const [productoId, setProductoId] = useState('');
  const [cantidad, setCantidad] = useState('');
  const [motivo, setMotivo] = useState('vencido');
  const [nota, setNota] = useState('');
  const [guardando, setGuardando] = useState(false);
  // Se mantiene si hay que reintentar, para no descontar dos veces.
  const idOperacion = useRef<string | null>(null);

  const cargar = useCallback(async () => {
    const [p, m] = await Promise.all([
      (supabase.from('Producto') as any).select('id, nombre, stock_actual, contenido, unidad_medida').order('nombre'),
      (supabase as any).from('Merma').select('*').order('created_at', { ascending: false }).limit(50),
    ]);
    setProductos(conMedida(p.data as Producto[]));
    setMermas(m.data || []);
  }, []);

  useEffect(() => {
    if (role === 'admin') void cargar();
  }, [role, cargar]);

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    setGuardando(true);
    idOperacion.current ??= crypto.randomUUID();
    const { error } = await (supabase as any).rpc('registrar_merma', {
      p_id: idOperacion.current,
      p_producto: productoId,
      p_cantidad: Number(cantidad),
      p_motivo: motivo,
      p_nota: nota.trim() || null,
    });
    setGuardando(false);
    if (error) {
      alert('No se pudo registrar la merma: ' + error.message);
      return;
    }
    idOperacion.current = null;
    setProductoId('');
    setCantidad('');
    setNota('');
    void cargar();
  };

  if (!isMounted) return null;
  if (role !== 'admin') return <p className="p-8 text-center font-bold text-gray-600">Solo la administradora puede ver las mermas.</p>;

  return (
    <div className="space-y-4 sm:space-y-6 max-w-3xl min-w-0">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Mermas</h1>
        <p className="text-sm text-gray-600">Productos vencidos, rotos o perdidos. Se descuentan del stock.</p>
      </div>

      <form onSubmit={guardar} className="bg-white rounded-2xl p-4 border border-gray-200 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="sm:col-span-2 min-w-0 text-sm font-semibold text-gray-700">
          Producto
          <select required value={productoId} onChange={e => { setProductoId(e.target.value); idOperacion.current = null; }} className={campo}>
            <option value="">Elegir producto...</option>
            {productos.map(p => <option key={p.id} value={p.id}>{p.nombre} (stock {p.stock_actual})</option>)}
          </select>
        </label>
        <label className="min-w-0 text-sm font-semibold text-gray-700">
          Cantidad
          <input required type="number" inputMode="numeric" min="1" step="1" value={cantidad} onChange={e => { setCantidad(e.target.value); idOperacion.current = null; }} className={campo} />
        </label>
        <label className="min-w-0 text-sm font-semibold text-gray-700">
          Motivo
          <select value={motivo} onChange={e => setMotivo(e.target.value)} className={campo}>
            <option value="vencido">Vencido</option>
            <option value="roto">Roto</option>
            <option value="otro">Otro</option>
          </select>
        </label>
        <label className="sm:col-span-2 min-w-0 text-sm font-semibold text-gray-700">
          Nota (opcional)
          <input value={nota} onChange={e => setNota(e.target.value)} className={campo} />
        </label>
        <button disabled={guardando} className="sm:col-span-2 min-h-[48px] py-3 rounded-xl bg-blue-600 text-white font-bold disabled:opacity-50">
          {guardando ? 'Guardando...' : 'Registrar merma'}
        </button>
      </form>

      <ul className="bg-white rounded-2xl border border-gray-200 divide-y divide-gray-100 overflow-hidden">
        {mermas.length === 0 && <li className="p-4 text-sm text-gray-500">Todavía no hay mermas.</li>}
        {mermas.map(m => (
          <li key={m.id} className="p-3 sm:p-4 flex justify-between items-start gap-3 text-sm">
            <span className="min-w-0 flex-1 break-words text-gray-900">
              <span className="font-semibold">{m.cantidad}x {m.producto_nombre}</span>
              <span className="block text-gray-500">{m.motivo}{m.nota ? ` · ${m.nota}` : ''} · {new Date(m.created_at).toLocaleString('es-CL')}</span>
            </span>
            <span className="shrink-0 whitespace-nowrap font-semibold text-red-700">-${(m.cantidad * m.costo_unitario).toLocaleString('es-CL')}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
