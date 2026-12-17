"use client";

import { useState, useEffect } from 'react';
import { logPerf } from '@/lib/perf';
import { supabase } from '@/lib/supabase';
import Campanita from '@/components/Campanita';

type CatalogProduct = {
  comparaciones?: { tienda: string; precio: number; ahorro: number }[];
  id: string;
  nombre: string;
  categoria: string | null;
  precio_venta_publico: number | null;
  stock_actual: number | null;
  imagen_url: string | null;
};

interface CartItem {
  producto: CatalogProduct;
  cantidad: number;
}

export default function CatalogoPublico() {
  const [productos, setProductos] = useState<CatalogProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [busqueda, setBusqueda] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [showCart, setShowCart] = useState(false);
  
  // Checkout form
  const [nombre, setNombre] = useState('');
  const [rut, setRut] = useState('');
  const [telefono, setTelefono] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [errors, setErrors] = useState<{ nombre?: string; rut?: string; celular?: string }>({});
  const [isDatosOpen, setIsDatosOpen] = useState(false);

  useEffect(() => {
    fetchProductos();
  }, []);

  const fetchProductos = async () => {
    setLoading(true);
    const start = performance.now();

    try {
      const response = await fetch('/api/catalogo', {
        cache: 'no-store',
      });
      const json = await response.json();
      const duration = performance.now() - start;

      logPerf('[Cliente] fetch catálogo', duration, {
        source: 'api/catalogo',
        count: Array.isArray(json.products) ? json.products.length : 0,
      });

      setProductos(Array.isArray(json.products) ? json.products : []);
    } catch (error) {
      console.error('Error fetching productos:', error);
      setProductos([]);
    } finally {
      setLoading(false);
    }
  };

  // Buscador: sin tildes ni mayúsculas; primero lo que más se parece a lo escrito.
  const limpiar = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const productosVisibles = (() => {
    const palabras = limpiar(busqueda).split(/\s+/).filter(Boolean);
    if (palabras.length === 0) return productos;
    const consulta = palabras.join(' ');
    return productos
      .map(p => {
        const nombre = limpiar(p.nombre);
        const cat = limpiar(p.categoria ?? '');
        if (!palabras.every(w => nombre.includes(w) || cat.includes(w))) return null;
        let puntos = 1;
        if (nombre === consulta) puntos = 100;
        else if (nombre.startsWith(consulta)) puntos = 80;
        else if (nombre.split(/\s+/).some(w => w.startsWith(palabras[0]))) puntos = 50;
        else if (nombre.includes(consulta)) puntos = 30;
        else if (palabras.every(w => nombre.includes(w))) puntos = 10;
        return { p, puntos };
      })
      .filter((x): x is { p: CatalogProduct; puntos: number } => x !== null)
      .sort((a, b) => b.puntos - a.puntos || a.p.nombre.localeCompare(b.p.nombre, 'es'))
      .map(x => x.p);
  })();

  const getStockStatus = (stock: number | null) => {
    const normalizedStock = stock ?? 0;
    if (normalizedStock <= 0) return { label: 'Agotado', color: 'text-red-700 bg-red-50 border border-red-200' };
    if (normalizedStock <= 5) return { label: 'Poco stock', color: 'text-amber-700 bg-amber-50 border border-amber-200' };
    return { label: 'Disponible', color: 'text-emerald-700 bg-emerald-50 border border-emerald-200' };
  };

  const addToCart = (producto: CatalogProduct) => {
    const stockActual = producto.stock_actual ?? 0;
    if (stockActual <= 0) return;

    setCart(prev => {
      const existing = prev.find(item => item.producto.id === producto.id);
      if (existing) {
        if (existing.cantidad >= stockActual) return prev;
        return prev.map(item =>
          item.producto.id === producto.id
            ? { ...item, cantidad: item.cantidad + 1 }
            : item
        );
      }
      return [...prev, { producto, cantidad: 1 }];
    });
    // NO se abre el carrito automáticamente: el usuario agrega y abre cuando quiera
  };

  const removeFromCart = (productoId: string) => {
    setCart(prev => prev.filter(item => item.producto.id !== productoId));
  };

  const updateQuantity = (productoId: string, delta: number) => {
    setCart(prev => prev.map(item => {
      if (item.producto.id === productoId) {
        const newQ = item.cantidad + delta;
        const stockActual = item.producto.stock_actual ?? 0;
        if (newQ > 0 && newQ <= stockActual) {
          return { ...item, cantidad: newQ };
        }
      }
      return item;
    }));
  };

  const totalCart = cart.reduce((sum, item) => sum + ((item.producto.precio_venta_publico ?? 0) * item.cantidad), 0);

  // ── Utilidades de RUT (idénticas a clientes/page.tsx) ──────────────────────
  const cleanRUT = (rut: string) => (rut || '').replace(/[^0-9kK]/g, '').toUpperCase();

  const validateRUT = (rut: string) => {
    const clean = cleanRUT(rut);
    if (clean.length < 2) return false;
    const body = clean.slice(0, -1);
    const dv = clean.slice(-1);
    let sum = 0;
    let mul = 2;
    for (let i = body.length - 1; i >= 0; i--) {
      sum += parseInt(body.charAt(i)) * mul;
      mul = mul === 7 ? 2 : mul + 1;
    }
    const res = 11 - (sum % 11);
    const calculatedDV = res === 11 ? '0' : res === 10 ? 'K' : res.toString();
    return calculatedDV === dv;
  };

  const formatRUTVisual = (rut: string) => {
    const clean = cleanRUT(rut);
    if (clean.length < 2) return clean;
    const body = clean.slice(0, -1);
    const dv = clean.slice(-1);
    let formatted = '';
    for (let i = body.length - 1, j = 1; i >= 0; i--, j++) {
      formatted = body.charAt(i) + formatted;
      if (j % 3 === 0 && i !== 0) formatted = '.' + formatted;
    }
    return `${formatted}-${dv}`;
  };
  // ────────────────────────────────────────────────────────────────────────────

  const validateForm = () => {
    const newErrors: { nombre?: string; rut?: string; celular?: string } = {};

    const nombreFinal = nombre.trim();
    if (!nombreFinal) {
      newErrors.nombre = 'El nombre es obligatorio.';
    }

    const rutFinal = cleanRUT(rut);
    if (!rutFinal || !validateRUT(rut)) {
      newErrors.rut = 'El RUT es inválido.';
    }

    const celularFinal = telefono.trim();
    if (!celularFinal) {
      newErrors.celular = 'El número de celular debe tener 9 dígitos.';
    } else if (!/^\d+$/.test(celularFinal)) {
      newErrors.celular = 'El número de celular solo debe contener números.';
    } else if (celularFinal.length !== 9) {
      newErrors.celular = 'El número de celular debe tener 9 dígitos.';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cart.length === 0) return;

    if (!validateForm()) {
      setIsDatosOpen(true);
      return;
    }

    // Normalizar datos antes de persistir
    const nombreFinal = nombre.trim().toUpperCase();
    const rutFinal    = formatRUTVisual(rut);

    setSubmitting(true);

    try {
      // 1. Insertar Pedido
      const { data: pedidoData, error: pedidoError } = await (supabase as any)
        .from('Pedido')
        .insert({
          nombre_cliente:   nombreFinal,
          rut_cliente:      rutFinal,
          telefono_cliente: telefono.trim(),
          estado: 'pendiente'
        })
        .select()
        .single();

      if (pedidoError) {
        console.error('[Pedido INSERT] Error detallado:', {
          message: pedidoError.message,
          details: pedidoError.details,
          hint:    pedidoError.hint,
          code:    pedidoError.code,
          raw:     pedidoError,
        });
        throw new Error(`Error al guardar el pedido: ${pedidoError.message}${pedidoError.hint ? ` — ${pedidoError.hint}` : ''}`);
      }

      // 2. Insertar DetallePedido
      const detalles = cart.map(item => {
        const precioUnitario = item.producto.precio_venta_publico ?? 0;
        return {
          pedido_id:      pedidoData.id,
          producto_id:    item.producto.id,
          cantidad:       item.cantidad,
          precio_unitario: precioUnitario,
          subtotal:       precioUnitario * item.cantidad,
        };
      });

      const { error: detalleError } = await (supabase as any)
        .from('DetallePedido')
        .insert(detalles);

      if (detalleError) {
        console.error('[DetallePedido INSERT] Error detallado:', {
          message: detalleError.message,
          details: detalleError.details,
          hint:    detalleError.hint,
          code:    detalleError.code,
          raw:     detalleError,
        });
        throw new Error(`Error al guardar el detalle del pedido: ${detalleError.message}${detalleError.hint ? ` — ${detalleError.hint}` : ''}`);
      }

      setSuccess(true);
      setCart([]);
      setNombre('');
      setRut('');
      setTelefono('');

    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : JSON.stringify(err);
      console.error('[handleSubmit] Fallo completo:', err);
      alert(`Hubo un error al enviar tu pedido:\n\n${message}`);
    } finally {
      setSubmitting(false);
    }
  };

  if (success) {
    return (
      <div className="min-h-dvh bg-gray-50 flex items-center justify-center px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="max-w-md w-full bg-white border border-gray-200 rounded-2xl p-5 sm:p-8 text-center space-y-5 sm:space-y-6 shadow-xl">
          <div className="w-20 h-20 bg-emerald-50 border border-emerald-200 rounded-full flex items-center justify-center mx-auto text-emerald-700 text-4xl">
            ✓
          </div>
          <h2 className="text-3xl font-black text-gray-900">¡Lista Enviada!</h2>
          <p className="text-gray-600 text-base sm:text-lg">
            Tu lista de compra tentativa ha sido enviada a la tienda.
          </p>
          <div className="bg-blue-50 border border-blue-200 text-blue-900 p-4 rounded-xl text-sm sm:text-base text-left leading-relaxed">
            <strong>Recuerda:</strong> Esto no es una reserva y no garantiza stock. Los productos no han sido descontados. El pago y la compra final se realizarán cuando retires en tienda.
          </div>
          <button 
            onClick={() => setSuccess(false)}
            className="w-full min-h-[48px] bg-blue-600 text-white font-bold py-3 rounded-xl hover:bg-blue-700 transition-colors border border-blue-500 text-base sm:text-lg"
          >
            Volver al Catálogo
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-gray-50 flex flex-col md:flex-row text-gray-800">
      {/* Catálogo */}
      <div className={`flex-1 min-w-0 px-4 sm:px-6 md:px-8 pt-[max(1rem,env(safe-area-inset-top))] sm:pt-6 md:pt-8 pb-[calc(7rem+env(safe-area-inset-bottom))] md:pb-8 ${showCart ? 'hidden md:block' : 'block'}`}>
        <div className="max-w-6xl mx-auto">
          <header className="mb-5 md:mb-8">
            <div className="flex items-center justify-between gap-3">
              <h1 className="min-w-0 text-3xl md:text-4xl font-black text-gray-900 tracking-tight">Catálogo</h1>

              <div className="shrink-0 flex items-center gap-1 sm:gap-2">
              <Campanita variante="cliente" />
              {/* Botón de lista — visible siempre en el header (desktop y mobile) */}
              <button
                aria-label="Mi Lista"
                className="shrink-0 bg-blue-600 text-white px-4 md:px-5 min-h-[44px] py-2.5 rounded-xl font-bold flex items-center gap-2 border border-blue-500 shadow-lg text-base md:text-lg relative"
                onClick={() => setShowCart(true)}
              >
                <span>🛒</span>
                <span>Mi Lista</span>
                {cart.reduce((a, b) => a + b.cantidad, 0) > 0 && (
                  <span className="absolute -top-2 -right-2 bg-red-500 text-white text-[10px] font-black min-w-5 h-5 px-1 rounded-full flex items-center justify-center">
                    {cart.reduce((a, b) => a + b.cantidad, 0)}
                  </span>
                )}
              </button>
              </div>
            </div>
            <p className="mt-2 text-gray-500 text-sm sm:text-base md:text-lg">Selecciona los productos que planeas comprar en tienda.</p>
          </header>

          {/* Mensaje de advertencia obligatorio */}
          <div className="bg-blue-50 border border-blue-200 text-blue-900 p-4 md:p-5 rounded-xl mb-4 md:mb-6 flex gap-3 md:gap-4 text-sm md:text-base">
            <span className="text-xl md:text-2xl mt-0.5 shrink-0">ℹ️</span>
            <div className="min-w-0 leading-relaxed">
              <strong className="text-gray-900">Importante:</strong> Esta es una lista de compra tentativa para agilizar tu atención en tienda.
              <strong className="text-gray-900"> NO constituye una reserva</strong>, no garantiza stock y los productos no se guardan. La compra solo se concreta al momento de la entrega y pago en la tienda física.
            </div>
          </div>

          <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 p-3 md:p-4 rounded-xl mb-4 flex gap-3 text-sm md:text-base">
            <span className="text-xl shrink-0">🏷️</span>
            <p className="min-w-0 leading-relaxed">Los precios de otros supermercados son <strong>precios de referencia</strong>. Intentamos tenerlos siempre actualizados.</p>
          </div>

          <div className="mb-6">
            <label htmlFor="buscador" className="sr-only">Buscar producto</label>
            <input
              id="buscador"
              type="search"
              value={busqueda}
              onChange={e => setBusqueda(e.target.value)}
              placeholder="🔍 Buscar producto… (ej: leche, arroz, galletas)"
              className="w-full appearance-none text-ellipsis px-4 py-3.5 md:p-5 bg-white border border-gray-300 rounded-2xl text-base md:text-lg font-semibold text-gray-900 shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {loading ? (
            <div className="flex justify-center py-20 text-blue-600">Cargando catálogo...</div>
          ) : productosVisibles.length === 0 ? (
            <div className="text-center py-16 px-2 text-gray-500 font-semibold break-words">No encontramos productos con "{busqueda}". Prueba con otra palabra.</div>
          ) : (
            <div className={`grid grid-cols-2 gap-3 sm:gap-4 md:gap-5 ${showCart ? 'xl:grid-cols-3' : 'md:grid-cols-3 xl:grid-cols-4'}`}>
              {productosVisibles.map(producto => {
                const stockActual = producto.stock_actual ?? 0;
                const precioProducto = producto.precio_venta_publico ?? 0;
                const status = getStockStatus(producto.stock_actual);
                const isOutOfStock = stockActual <= 0;
                const inCart = cart.find(i => i.producto.id === producto.id);

                return (
                  <div key={producto.id} className="min-w-0 bg-white rounded-2xl p-3 sm:p-4 md:p-5 border border-gray-200 hover:border-gray-300 transition-all duration-300 flex flex-col">
                    <div className="aspect-square bg-gray-50 rounded-xl mb-3 md:mb-4 flex items-center justify-center text-4xl md:text-5xl overflow-hidden relative border border-gray-200">
                      {producto.imagen_url ? (
                        <img src={producto.imagen_url} alt={producto.nombre} loading="lazy" className="w-full h-full object-cover" />
                      ) : (
                        '📦'
                      )}
                      <div className={`absolute top-2 right-2 px-2 py-0.5 rounded-md text-[10px] md:text-[11px] font-black uppercase tracking-wider ${status.color}`}>
                        {status.label}
                      </div>
                      {/* Badge cantidad en carrito */}
                      {inCart && (
                        <div className="absolute bottom-2 left-2 bg-blue-600 text-white text-[10px] font-black px-2 py-0.5 rounded-md">
                          x{inCart.cantidad} en lista
                        </div>
                      )}
                    </div>
                    <div className="flex-1 flex flex-col">
                      <p className="text-xs text-gray-500 font-bold uppercase tracking-wider mb-1 truncate">{producto.categoria}</p>
                      <h3 className="font-bold text-gray-900 text-sm md:text-lg mb-2 leading-tight line-clamp-2 break-words">{producto.nombre}</h3>
                      <div className="mt-auto flex items-end justify-between min-w-0">
                        <span className="text-lg sm:text-xl md:text-2xl font-black text-blue-400 break-words min-w-0">
                          ${precioProducto.toLocaleString('es-CL')}
                        </span>
                      </div>
                      {(producto.comparaciones ?? []).length > 0 && (
                        <div className="mt-2 space-y-1">
                          {(producto.comparaciones ?? []).map(c => (
                            <p key={c.tienda} className="text-[11px] md:text-xs bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg px-1.5 sm:px-2 py-1 font-semibold leading-snug break-words">
                              En {c.tienda} está a ${c.precio.toLocaleString('es-CL')}: <strong>te ahorras ${c.ahorro.toLocaleString('es-CL')}</strong>
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                    {inCart && !isOutOfStock ? (
                      <div className="mt-3 sm:mt-4 w-full flex items-stretch justify-between rounded-xl border border-blue-600 bg-blue-700 text-white overflow-hidden shadow-sm">
                        <button
                          onClick={() => (inCart.cantidad <= 1 ? removeFromCart(producto.id) : updateQuantity(producto.id, -1))}
                          aria-label={`Quitar una unidad de ${producto.nombre}`}
                          className="flex-1 min-w-0 min-h-[44px] py-2.5 md:py-3 text-xl md:text-2xl font-black hover:bg-blue-600 active:scale-95 transition-all"
                        >
                          −
                        </button>
                        <span className="shrink-0 min-w-[1.25rem] px-0.5 flex items-center justify-center font-black text-base md:text-lg" aria-live="polite">{inCart.cantidad}</span>
                        <button
                          onClick={() => addToCart(producto)}
                          disabled={inCart.cantidad >= stockActual}
                          aria-label={`Agregar una unidad de ${producto.nombre}`}
                          className="flex-1 min-w-0 min-h-[44px] py-2.5 md:py-3 text-xl md:text-2xl font-black hover:bg-blue-600 active:scale-95 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          +
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => addToCart(producto)}
                        disabled={isOutOfStock}
                        className={`mt-3 sm:mt-4 w-full min-h-[44px] px-2 py-2.5 md:py-3 rounded-xl font-bold leading-tight transition-all text-sm md:text-base border ${
                          isOutOfStock
                            ? "bg-gray-50 border-gray-200 text-gray-500 cursor-not-allowed"
                            : "bg-gray-100 border-gray-200 text-gray-900 hover:bg-blue-600 hover:border-blue-500 active:scale-95 shadow-sm"
                        }`}
                      >
                        {isOutOfStock ? "Agotado" : "Agregar a la Lista"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Botón flotante mobile — visible solo en mobile cuando hay productos en el carrito y el carrito está cerrado */}
      {cart.length > 0 && !showCart && (
        <button
          onClick={() => setShowCart(true)}
          className="fixed bottom-[max(1.5rem,calc(env(safe-area-inset-bottom)+0.75rem))] right-[max(1rem,env(safe-area-inset-right))] max-w-[calc(100%-2rem)] md:hidden z-40 bg-blue-600 text-white px-5 min-h-[48px] py-3 rounded-2xl font-black text-sm shadow-2xl shadow-gray-300 flex items-center gap-3 border border-blue-500 active:scale-95 transition-transform"
        >
          <span className="text-xl">🛒</span>
          Ver lista ({cart.reduce((a, b) => a + b.cantidad, 0)} items)
        </button>
      )}

      {/* Sidebar Carrito */}
      {showCart && (
        <div className="fixed inset-0 z-50 h-dvh pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] bg-gray-50 overscroll-contain md:static md:z-auto md:sticky md:top-0 md:self-start md:w-96 md:shrink-0 md:px-0 md:bg-white md:border-l md:border-gray-200 flex flex-col overflow-y-auto">
          <div className="px-4 pb-4 pt-[max(1rem,env(safe-area-inset-top))] md:p-6 border-b border-gray-200 flex justify-between items-center gap-3 bg-white sticky top-0 z-10">
            <h2 className="min-w-0 text-2xl font-black text-gray-900">Tu Lista</h2>
            <button
              type="button"
              aria-label="Cerrar la lista (no se pierde)"
              title="Cerrar (tu lista se guarda)"
              className="shrink-0 flex items-center gap-2 min-h-[44px] px-4 rounded-xl border border-gray-300 bg-white text-gray-700 font-black hover:bg-gray-100 hover:text-red-600 transition-colors"
              onClick={() => setShowCart(false)}
            >
              <span className="text-xl leading-none">✕</span>
              <span className="text-sm">Cerrar</span>
            </button>
          </div>
          
          <div className="p-4 md:p-6 bg-gray-50 flex-1">
            {cart.length === 0 ? (
              <div className="py-16 flex flex-col items-center justify-center text-gray-500 space-y-4">
                <span className="text-6xl">🛒</span>
                <p className="text-lg">Tu lista está vacía</p>
              </div>
            ) : (
              <div className="space-y-4">
                {cart.map(item => (
                  <div key={item.producto.id} className="bg-white p-3 md:p-4 rounded-xl border border-gray-200 flex gap-3 md:gap-4">
                    <div className="flex-1 min-w-0">
                      <h4 className="font-bold text-sm md:text-base text-gray-900 line-clamp-2 break-words">{item.producto.nombre}</h4>
                      <div className="text-blue-400 font-bold mt-1 text-sm md:text-base">
                        ${(item.producto.precio_venta_publico ?? 0).toLocaleString('es-CL')}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 md:gap-x-4 mt-3 md:mt-4">
                        <div className="flex items-center bg-gray-50 rounded-lg border border-gray-200 overflow-hidden">
                          <button onClick={() => updateQuantity(item.producto.id, -1)} aria-label={`Quitar una unidad de ${item.producto.nombre}`} className="min-h-[44px] min-w-[44px] text-gray-600 hover:bg-gray-100 font-bold text-lg">−</button>
                          <span className="px-1 font-bold text-base w-9 md:w-10 text-center text-gray-900">{item.cantidad}</span>
                          <button onClick={() => updateQuantity(item.producto.id, 1)} aria-label={`Agregar una unidad de ${item.producto.nombre}`} className="min-h-[44px] min-w-[44px] text-gray-600 hover:bg-gray-100 font-bold text-lg">+</button>
                        </div>
                        <button onClick={() => removeFromCart(item.producto.id)} className="min-h-[44px] px-2 text-sm text-red-400 hover:text-red-300 hover:underline font-medium">
                          Eliminar
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          
          {cart.length > 0 && (
            <div className="px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:p-6 bg-white border-t border-gray-200 shadow-2xl md:[@media(min-height:760px)]:sticky md:[@media(min-height:760px)]:bottom-0">
              <div className="flex justify-between items-center gap-3 mb-3 md:mb-4">
                <span className="text-gray-600 font-bold text-sm md:text-lg">Total estimado</span>
                <span className="text-xl md:text-3xl font-black text-gray-900 break-words min-w-0 text-right">${totalCart.toLocaleString('es-CL')}</span>
              </div>

              {/* Botón de control de colapso en móvil (Oculto en desktop) */}
              <button
                type="button"
                onClick={() => setIsDatosOpen(!isDatosOpen)}
                aria-expanded={isDatosOpen}
                aria-controls="formulario-datos-cliente"
                className={`w-full flex items-center justify-between min-h-[44px] py-2.5 px-3 rounded-xl md:hidden font-black text-sm mb-2 transition-all active:scale-95 ${
                  isDatosOpen
                    ? 'bg-gray-50 border border-gray-200 text-gray-600'
                    : 'bg-blue-600 border border-blue-500 text-white shadow-lg shadow-gray-300'
                }`}
              >
                <span>👤 {isDatosOpen ? 'Ocultar tus datos' : 'Ingresar tus datos'}</span>
                <span className="text-xs transition-transform duration-200">
                  {isDatosOpen ? '▲' : '▼'}
                </span>
              </button>
              
              <form
                id="formulario-datos-cliente"
                onSubmit={handleSubmit}
                className={`space-y-3 md:space-y-4 md:block ${isDatosOpen ? 'block animate-fadeIn' : 'hidden'}`}
              >
                <div>
                  <input
                    type="text"
                    placeholder="Tu Nombre Completo"
                    required
                    value={nombre}
                    onChange={e => {
                      setNombre(e.target.value.toUpperCase());
                      if (errors.nombre) {
                        setErrors(prev => ({ ...prev, nombre: undefined }));
                      }
                    }}
                    autoComplete="name"
                    className={`w-full px-3 py-3 md:px-4 md:py-3.5 rounded-xl bg-gray-50 border text-gray-900 placeholder-slate-500 focus:ring-1 outline-none transition-all text-base uppercase ${
                      errors.nombre
                        ? 'border-red-500 focus:border-red-500 focus:ring-red-500'
                        : 'border-gray-200 focus:border-blue-500 focus:ring-blue-500'
                    }`}
                  />
                  {errors.nombre && (
                    <p className="text-red-400 text-sm font-bold mt-1 px-1">{errors.nombre}</p>
                  )}
                </div>

                <div>
                  <input
                    type="text"
                    placeholder="RUT (Ej: 12.345.678-9)"
                    required
                    value={rut}
                    onChange={e => {
                      setRut(e.target.value);
                      if (errors.rut) {
                        setErrors(prev => ({ ...prev, rut: undefined }));
                      }
                    }}
                    onBlur={e => setRut(formatRUTVisual(e.target.value))}
                    autoComplete="off"
                    className={`w-full px-3 py-3 md:px-4 md:py-3.5 rounded-xl bg-gray-50 border text-gray-900 placeholder-slate-500 focus:ring-1 outline-none transition-all text-base ${
                      errors.rut
                        ? 'border-red-500 focus:border-red-500 focus:ring-red-500'
                        : 'border-gray-200 focus:border-blue-500 focus:ring-blue-500'
                    }`}
                  />
                  {errors.rut && (
                    <p className="text-red-400 text-sm font-bold mt-1 px-1">{errors.rut}</p>
                  )}
                </div>

                <div>
                  <input
                    type="tel"
                    placeholder="Número de Teléfono"
                    required
                    value={telefono}
                    onChange={e => {
                      setTelefono(e.target.value.replace(/\D/g, '').slice(0, 9));
                      if (errors.celular) {
                        setErrors(prev => ({ ...prev, celular: undefined }));
                      }
                    }}
                    autoComplete="tel-national"
                    className={`w-full px-3 py-3 md:px-4 md:py-3.5 rounded-xl bg-gray-50 border text-gray-900 placeholder-slate-500 focus:ring-1 outline-none transition-all text-base ${
                      errors.celular
                        ? 'border-red-500 focus:border-red-500 focus:ring-red-500'
                        : 'border-gray-200 focus:border-blue-500 focus:ring-blue-500'
                    }`}
                  />
                  {errors.celular && (
                    <p className="text-red-400 text-sm font-bold mt-1 px-1">{errors.celular}</p>
                  )}
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className={`w-full min-h-[48px] py-3 md:py-4 rounded-xl font-black text-sm md:text-base uppercase tracking-wider transition-all mt-1 md:mt-2 border ${
                    submitting ? 'bg-gray-100 border-gray-200 text-gray-500 cursor-not-allowed' : 'bg-blue-600 border-blue-500 text-white hover:bg-blue-700'
                  }`}
                >
                  {submitting ? 'Enviando...' : 'Enviar Lista'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCart([]);
                    setShowCart(false);
                  }}
                  className="w-full min-h-[44px] py-2 text-red-400 text-sm md:text-base font-bold hover:text-red-300 hover:underline"
                >
                  Cancelar Pedido
                </button>
              </form>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
