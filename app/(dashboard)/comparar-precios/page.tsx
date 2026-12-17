"use client";

import { conMedida } from '@/lib/medidas';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { usePermisos } from '@/hooks/usePermisos';
import { formatCurrency } from '@/lib/utils';

type Tienda = 'lider' | 'jumbo';
const TIENDAS: { id: Tienda; nombre: string }[] = [
  { id: 'lider', nombre: 'Líder' },
  { id: 'jumbo', nombre: 'Jumbo' },
];

interface ProductoMio { id: string; nombre: string; categoria: string | null; precio_venta_publico: number; stock_actual: number }
interface Confirmado {
  id: string; producto_id: string; tienda: Tienda; nombre_externo: string; url: string | null;
  imagen_url: string | null; precio_normal: number; precio_oferta: number | null; actualizado_en: string;
}
interface Candidato {
  nombre: string; marca: string | null; url: string | null; imagen: string | null;
  precio_oferta: number; precio_normal: number; disponible: boolean | null;
}
interface Busqueda {
  texto: string;
  corridas?: Record<Tienda, string>;
  estado: 'iniciando' | 'buscando' | 'listo' | 'error';
  mensaje?: string;
  resultado?: Record<Tienda, { estado: 'buscando' | 'listo' | 'error'; productos: Candidato[] }>;
}

// Tamaño en ml o g, para avisar si un candidato mide lo mismo que el producto.
function tamano(texto: string): string | null {
  const m = texto.toLowerCase().replace(',', '.').match(/(\d+(?:\.\d+)?)\s*(kg|grs?|g|litros?|lts?|l|ml|cc)\b/);
  if (!m) return null;
  const valor = parseFloat(m[1]);
  const unidad = m[2];
  if (unidad === 'kg') return `${Math.round(valor * 1000)}g`;
  if (/^(g|gr|grs)$/.test(unidad)) return `${Math.round(valor)}g`;
  if (/^(l|lt|lts|litro|litros)$/.test(unidad)) return `${Math.round(valor * 1000)}ml`;
  return `${Math.round(valor)}ml`;
}

async function llamarApi(metodo: 'POST' | 'GET', query = '', cuerpo?: unknown) {
  const { data } = await supabase.auth.getSession();
  const respuesta = await fetch(`/api/comparar-precios${query}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const json = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok || !json.ok) throw new Error(json.message || 'No se pudo completar la búsqueda.');
  return json;
}

export default function CompararPreciosPage() {
  const { user } = useAuth();
  const { puede, listo } = usePermisos();
  const autorizado = puede('comparar_precios');
  const [productos, setProductos] = useState<ProductoMio[]>([]);
  const [confirmados, setConfirmados] = useState<Confirmado[]>([]);
  const [cargando, setCargando] = useState(true);
  const [aviso, setAviso] = useState<string | null>(null);
  const [filtro, setFiltro] = useState('');
  const [soloPendientes, setSoloPendientes] = useState(false);
  const [seleccionado, setSeleccionado] = useState<ProductoMio | null>(null);
  const [texto, setTexto] = useState('');
  const [busqueda, setBusqueda] = useState<Busqueda | null>(null);
  const [guardando, setGuardando] = useState<string | null>(null);
  const cancelar = useRef(0);
  const panel = useRef<HTMLDivElement>(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    const [p, c] = await Promise.all([
      (supabase.from('Producto') as any).select('id, nombre, categoria, precio_venta_publico, stock_actual, contenido, unidad_medida').order('nombre'),
      (supabase.from('ComparacionPrecio') as any).select('*'),
    ]);
    if (p.error) setAviso('No se pudieron cargar los productos.');
    else if (c.error) setAviso('Falta crear la tabla de comparación en la base (ver instrucciones).');
    setProductos(conMedida(p.data));
    setConfirmados(c.data || []);
    setCargando(false);
  }, []);

  useEffect(() => {
    if (listo && autorizado) void cargar();
  }, [listo, autorizado, cargar]);

  const porProducto = useMemo(() => {
    const mapa = new Map<string, Confirmado[]>();
    confirmados.forEach(c => mapa.set(c.producto_id, [...(mapa.get(c.producto_id) || []), c]));
    return mapa;
  }, [confirmados]);

  const visibles = useMemo(() => {
    const t = filtro.trim().toLowerCase();
    return productos.filter(p =>
      (!t || p.nombre.toLowerCase().includes(t)) && (!soloPendientes || !porProducto.has(p.id))
    );
  }, [productos, filtro, soloPendientes, porProducto]);

  const elegir = (p: ProductoMio) => {
    cancelar.current++;
    setSeleccionado(p);
    setTexto(p.nombre);
    setBusqueda(null);
    setAviso(null);
    setTimeout(() => panel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  const buscar = async () => {
    if (!seleccionado) return;
    const turno = ++cancelar.current;
    setBusqueda({ texto, estado: 'iniciando' });
    try {
      const { corridas } = await llamarApi('POST', '', { busqueda: texto });
      let intentos = 0;
      while (turno === cancelar.current) {
        await new Promise(r => setTimeout(r, 3000));
        if (turno !== cancelar.current) return;
        const { resultado } = await llamarApi('GET', `?lider=${corridas.lider}&jumbo=${corridas.jumbo}`);
        const terminado = Object.values(resultado as Record<string, { estado: string }>).every(r => r.estado !== 'buscando');
        setBusqueda({ texto, corridas, estado: terminado ? 'listo' : 'buscando', resultado });
        if (terminado) return;
        if (++intentos > 40) throw new Error('La búsqueda tardó demasiado. Intenta de nuevo.');
      }
    } catch (err: any) {
      if (turno === cancelar.current) setBusqueda({ texto, estado: 'error', mensaje: err?.message });
    }
  };

  const confirmar = async (tienda: Tienda, c: Candidato) => {
    if (!seleccionado) return;
    setGuardando(`${tienda}:${c.nombre}`);
    const fila = {
      producto_id: seleccionado.id, tienda, nombre_externo: c.nombre, url: c.url, imagen_url: c.imagen,
      precio_normal: c.precio_normal, precio_oferta: c.precio_oferta < c.precio_normal ? c.precio_oferta : null,
      actualizado_en: new Date().toISOString(), confirmado_por: user?.id ?? null,
    };
    const { error } = await (supabase.from('ComparacionPrecio') as any).upsert(fila, { onConflict: 'producto_id,tienda' });
    setGuardando(null);
    if (error) { setAviso('No se pudo guardar: ' + error.message); return; }
    await cargar();
  };

  const quitar = async (c: Confirmado) => {
    if (!window.confirm(`¿Quitar la comparación con ${c.tienda === 'lider' ? 'Líder' : 'Jumbo'}?`)) return;
    const { error } = await (supabase.from('ComparacionPrecio') as any).delete().eq('id', c.id);
    if (error) setAviso('No se pudo quitar: ' + error.message);
    else await cargar();
  };

  if (!listo) return null;
  if (!autorizado) {
    return <p className="p-8 text-center font-semibold text-gray-600">No tienes permiso para comparar precios.</p>;
  }

  const misConfirmados = seleccionado ? porProducto.get(seleccionado.id) || [] : [];
  const miTamano = seleccionado ? tamano(texto || seleccionado.nombre) : null;

  return (
    <div className="space-y-4 min-w-0">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Comparar precios</h1>
        <p className="text-sm text-gray-500">
          Elige un producto, busca en Líder y Jumbo y confirma cuál es el mismo. Se guarda el precio normal, sin oferta.
        </p>
      </div>

      {aviso && <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm p-3">{aviso}</p>}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[22rem_minmax(0,1fr)] items-start">
        {/* Lista de mis productos */}
        <section className="min-w-0 bg-white rounded-xl border border-gray-200 p-3 space-y-3 xl:sticky xl:top-24">
          <input
            value={filtro}
            onChange={e => setFiltro(e.target.value)}
            placeholder="Buscar mi producto…"
            className="w-full min-w-0 px-3 py-2 min-h-[48px] bg-gray-50 border border-gray-200 rounded-lg text-base"
          />
          <label className="flex items-center gap-3 min-h-[44px] text-sm text-gray-600 cursor-pointer">
            <input type="checkbox" checked={soloPendientes} onChange={e => setSoloPendientes(e.target.checked)} className="w-5 h-5 shrink-0 min-h-0 min-w-0" />
            Mostrar solo los que faltan por comparar
          </label>
          <p className="text-xs text-gray-500">
            {productos.length} productos · {porProducto.size} con comparación
          </p>
          <ul className="max-h-[50dvh] xl:max-h-[60vh] overflow-y-auto custom-scrollbar divide-y divide-gray-100">
            {cargando ? (
              <li className="p-4 text-sm text-gray-500">Cargando…</li>
            ) : visibles.length === 0 ? (
              <li className="p-4 text-sm text-gray-500">No hay productos.</li>
            ) : visibles.map(p => {
              const conf = porProducto.get(p.id) || [];
              return (
                <li key={p.id}>
                  <button
                    onClick={() => elegir(p)}
                    className={`w-full min-h-[48px] text-left px-2 py-2.5 rounded-lg transition-colors ${seleccionado?.id === p.id ? 'bg-blue-50' : 'hover:bg-gray-50'}`}
                  >
                    <span className="block text-sm font-semibold text-gray-900 break-words">{p.nombre}</span>
                    <span className="block text-xs text-gray-500 break-words">
                      Tú {formatCurrency(p.precio_venta_publico || 0)}
                      {conf.map(c => ` · ${c.tienda === 'lider' ? 'Líder' : 'Jumbo'} ${formatCurrency(c.precio_normal)}`).join('')}
                      {conf.length === 0 && ' · sin comparar'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        {/* Panel del producto elegido */}
        <section ref={panel} className="min-w-0 space-y-4 scroll-mt-24">
          {!seleccionado ? (
            <div className="bg-white rounded-xl border border-dashed border-gray-300 p-6 sm:p-8 text-center text-gray-500">
              Elige un producto de la lista para empezar.
            </div>
          ) : (
            <>
              <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-lg font-bold text-gray-900 break-words">{seleccionado.nombre}</h2>
                  <p className="text-lg font-bold text-blue-600">Tú: {formatCurrency(seleccionado.precio_venta_publico || 0)}</p>
                </div>

                {misConfirmados.length > 0 && (
                  <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {misConfirmados.map(c => {
                      const diferencia = c.precio_normal - (seleccionado.precio_venta_publico || 0);
                      return (
                        <li key={c.id} className="min-w-0 rounded-lg bg-gray-50 border border-gray-200 p-3 text-sm">
                          <p className="font-semibold text-gray-900">{c.tienda === 'lider' ? 'Líder' : 'Jumbo'}: {formatCurrency(c.precio_normal)}</p>
                          <p className="text-gray-600 break-words">{c.nombre_externo}</p>
                          <p className={`font-semibold ${diferencia < 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                            {diferencia < 0 ? `Más barato que tú por ${formatCurrency(-diferencia)}` : diferencia === 0 ? 'Mismo precio' : `Más caro que tú por ${formatCurrency(diferencia)}`}
                          </p>
                          <p className="text-xs text-gray-500">Revisado el {new Date(c.actualizado_en).toLocaleDateString('es-CL')}</p>
                          <button onClick={() => quitar(c)} className="mt-1 min-h-[44px] px-2 -ml-2 text-sm font-semibold text-red-600 underline">Quitar</button>
                        </li>
                      );
                    })}
                  </ul>
                )}

                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    value={texto}
                    onChange={e => setTexto(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') void buscar(); }}
                    placeholder="Ej: gatorade naranja 1 litro"
                    className="min-w-0 w-full flex-1 px-3 py-2 min-h-[48px] bg-gray-50 border border-gray-200 rounded-lg text-base"
                  />
                  <button
                    onClick={buscar}
                    disabled={busqueda?.estado === 'iniciando' || busqueda?.estado === 'buscando' || texto.trim().length < 3}
                    className="w-full sm:w-auto sm:shrink-0 min-h-[48px] px-4 py-2 bg-blue-600 text-white rounded-lg font-semibold text-sm hover:bg-blue-700 disabled:opacity-50"
                  >
                    Buscar en Líder y Jumbo
                  </button>
                </div>
                <p className="text-xs text-gray-500">
                  Escribe la marca y el tamaño ("1 litro", "250 ml", "116 g") para encontrar el mismo producto. Cada búsqueda gasta un poco de crédito (menos de 2 centavos de dólar).
                </p>
              </div>

              {busqueda && (busqueda.estado === 'iniciando' || busqueda.estado === 'buscando') && (
                <p role="status" className="bg-white rounded-xl border border-gray-200 p-4 text-sm text-gray-600">
                  Buscando "{busqueda.texto}" en Líder y Jumbo… puede tardar hasta un minuto.
                </p>
              )}
              {busqueda?.estado === 'error' && (
                <p role="alert" className="rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm p-3">{busqueda.mensaje || 'No se pudo buscar.'}</p>
              )}

              {busqueda?.resultado && (
                <div className="grid grid-cols-1 gap-4 2xl:grid-cols-2">
                  {TIENDAS.map(t => {
                    const r = busqueda.resultado![t.id];
                    const ordenados = [...(r?.productos || [])].sort((a, b) =>
                      Number(!!miTamano && tamano(b.nombre) === miTamano) - Number(!!miTamano && tamano(a.nombre) === miTamano)
                    );
                    return (
                      <div key={t.id} className="min-w-0 bg-white rounded-xl border border-gray-200 p-3 sm:p-4">
                        <h3 className="font-bold text-gray-900 mb-2">{t.nombre}</h3>
                        {r?.estado === 'error' ? (
                          <p className="text-sm text-red-600">No se pudo leer {t.nombre} en este momento.</p>
                        ) : ordenados.length === 0 ? (
                          <p className="text-sm text-gray-500">No se encontraron productos.</p>
                        ) : (
                          <ul className="divide-y divide-gray-100">
                            {ordenados.map(c => {
                              const mismo = !!miTamano && tamano(c.nombre) === miTamano;
                              const elegido = misConfirmados.some(m => m.tienda === t.id && m.nombre_externo === c.nombre);
                              const enOferta = c.precio_oferta < c.precio_normal;
                              return (
                                <li key={c.nombre + c.precio_normal} className="py-3 flex flex-wrap items-start gap-3">
                                  <div className="w-12 h-12 shrink-0 rounded-lg bg-gray-50 overflow-hidden flex items-center justify-center">
                                    {c.imagen ? <img src={c.imagen} alt="" className="w-full h-full object-contain" /> : '📦'}
                                  </div>
                                  <div className="min-w-0 flex-1 basis-40">
                                    <p className="text-sm font-semibold text-gray-900 break-words">{c.nombre}</p>
                                    <p className="text-xs text-gray-500">
                                      {c.marca || 'Sin marca'}
                                      {mismo && <span className="ml-2 rounded-full bg-emerald-50 text-emerald-700 px-2 py-0.5 font-semibold">Mismo tamaño</span>}
                                    </p>
                                    <p className="text-sm text-gray-900">
                                      <span className="font-bold">{formatCurrency(c.precio_normal)}</span>
                                      {enOferta && <span className="ml-2 text-xs text-amber-700">oferta hoy {formatCurrency(c.precio_oferta)}</span>}
                                    </p>
                                    {c.url && <a href={c.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center min-h-[44px] text-sm text-blue-600 underline">Ver en {t.nombre}</a>}
                                  </div>
                                  <button
                                    onClick={() => confirmar(t.id, c)}
                                    disabled={guardando !== null}
                                    className={`w-full sm:w-auto shrink-0 min-h-[48px] px-4 py-2 rounded-lg text-sm font-semibold ${elegido ? 'bg-emerald-50 text-emerald-700' : 'bg-blue-50 text-blue-700 hover:bg-blue-100'} disabled:opacity-50`}
                                  >
                                    {elegido ? 'Elegido ✓' : 'Es este'}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
