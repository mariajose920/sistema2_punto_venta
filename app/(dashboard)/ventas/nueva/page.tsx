"use client";

import { redondear10 } from '@/lib/precios';
import { conMedida } from '@/lib/medidas';
import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { usePermisos } from '@/hooks/usePermisos';
import { useRouter } from 'next/navigation';
import { normalizeText, formatCurrency, normalizeAmount, formatRUTVisual, getProductSearchScore, normalizeRUT } from '@/lib/utils';
import { saveCliente } from '@/lib/services/clientes';
import { measureAsync } from '@/lib/perf';
import { BoletaDocumento, printBoleta } from '@/lib/boletas';

type ProductoRow = {
  id: string;
  nombre: string;
  precio_venta_publico: number | null;
  stock_actual: number | null;
  codigo_barra?: string | null;
  categoria?: string | null;
  created_at?: string | null;
  stock_minimo?: number | null;
  precio_compra?: number | null;
} & Record<string, unknown>;

type ClienteRow = {
  id: string;
  nombre: string;
  rut?: string | null;
  saldo_favor: number | null;
  saldo_deudado?: number | null;
};

type PromocionRow = {
  id: string;
  nombre: string;
  tipo: string;
  valor: number | null;
  activa?: boolean;
  fecha_inicio?: string | null;
  fecha_fin?: string | null;
};

type VentaInsert = Record<string, unknown>;

type CalcData = {
  nombre: string;
  precioUnitario: number;
  cantidad: number;
};

type AjusteTipo = 'porcentaje' | 'monto' | 'precio_unitario' | 'precio_total';
type AjusteItem = { tipo: AjusteTipo; valor: number };
type DescVenta = { tipo: 'porcentaje' | 'monto'; valor: number } | null;

const MOTIVOS_DESCUENTO = ['Producto por vencer', 'Cliente frecuente', 'Oferta del día', 'Otro'];

// Descuento a mano de un producto. Devuelve cuánto se rebaja de la línea (nunca más que la línea).
function calcularAjusteItem(ajuste: AjusteItem | undefined, base: number, cantidad: number): number {
  if (!ajuste || base <= 0) return 0;
  const v = Math.max(0, ajuste.valor);
  let rebaja = 0;
  if (ajuste.tipo === 'porcentaje') rebaja = base * Math.min(v, 100) / 100;
  else if (ajuste.tipo === 'monto') rebaja = v;
  else if (ajuste.tipo === 'precio_unitario') rebaja = base - v * cantidad;
  else rebaja = base - v;
  return Math.min(base, Math.max(0, Math.round(rebaja)));
}

// Descuento a mano de toda la venta.
function calcularDescVenta(desc: DescVenta, subtotal: number): number {
  if (!desc || subtotal <= 0) return 0;
  const v = Math.max(0, desc.valor);
  const rebaja = desc.tipo === 'porcentaje' ? subtotal * Math.min(v, 100) / 100 : v;
  return Math.min(subtotal, Math.max(0, Math.round(rebaja)));
}

// Si cambia la cantidad, un descuento en % o por unidad sigue valiendo; uno en $ o en total ya no.
const conservarAjuste = (a?: AjusteItem) => (a && (a.tipo === 'porcentaje' || a.tipo === 'precio_unitario') ? a : undefined);

type VentaDraft = {
  cart: CartItem[];
  descVenta?: DescVenta;
  motivoDesc?: string;
  paymentMethod: 'efectivo' | 'transferencia' | 'tarjeta' | 'fiado';
  selectedClientId: string;
  search: string;
  calcData: CalcData;
};

type CompletedSale = BoletaDocumento & {
  venta: BoletaDocumento['venta'] & { requiere_boleta?: boolean };
};

const DRAFT_KEY = 'pos:nueva-venta:borrador';

function safeParseJson<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

const saveDraft = (draft: VentaDraft) => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch (err) {
    console.warn('No se pudo guardar borrador:', err);
  }
};

const clearDraft = () => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(DRAFT_KEY);
  } catch (err) {
    console.warn('No se pudo limpiar borrador:', err);
  }
};

interface CartItem extends ProductoRow {
  cantidad: number;
  descuento: number;
  subtotal: number;
  isVariable?: boolean;
  ajuste?: AjusteItem;
  descuentoManual?: number;
}

export default function NuevaVentaPage() {
  const { user, role } = useAuth();
  const { puede } = usePermisos();
  const router = useRouter();
  
  // Estados de datos
  const [productos, setProductos] = useState<ProductoRow[]>([]);
  const [clientes, setClientes] = useState<ClienteRow[]>([]);
  const [promociones, setPromociones] = useState<PromocionRow[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);

  // Descuentos hechos a mano en esta venta (no cambian el precio del producto)
  const [descVenta, setDescVenta] = useState<DescVenta>(null);
  const [motivoDesc, setMotivoDesc] = useState('');
  const [dlg, setDlg] = useState<{ alcance: 'producto' | 'venta'; itemId?: string } | null>(null);
  const [dlgTipo, setDlgTipo] = useState<AjusteTipo>('porcentaje');
  const [dlgValor, setDlgValor] = useState('');
  const [dlgMotivo, setDlgMotivo] = useState(MOTIVOS_DESCUENTO[0]);
  const [dlgTexto, setDlgTexto] = useState('');
  const puedeDescuento = role === 'admin' || puede('dar_descuentos');
  
  // Estados de búsqueda y UI
  const [search, setSearch] = useState('');
  const [showProductSearch, setShowProductSearch] = useState(false);
  const [clientSearch, setClientSearch] = useState('');
  const [showClientSearch, setShowClientSearch] = useState(false);
  const [loading, setLoading] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'efectivo' | 'transferencia' | 'tarjeta' | 'fiado'>('efectivo');
  const [selectedClientId, setSelectedClientId] = useState<string>('');
  const [completedSale, setCompletedSale] = useState<CompletedSale | null>(null);
  
  // Estado para la Calculadora de Precio Variable
  const [isCalcOpen, setIsCalcOpen] = useState(false);
  const [calcData, setCalcData] = useState<CalcData>({
    nombre: 'Producto por Peso/Medida',
    precioUnitario: 0,
    cantidad: 1,
  });
  const [draftRestored, setDraftRestored] = useState(false);
  const [isDraftLoaded, setIsDraftLoaded] = useState(false);

  // Estado para Nuevo Cliente
  const [isClientModalOpen, setIsClientModalOpen] = useState(false);
  const [newClient, setNewClient] = useState({
    nombre: '',
    rut: '',
    telefono: ''
  });

  const searchRef = useRef<HTMLInputElement>(null);
  const [avisoStock, setAvisoStock] = useState<{ nombre: string; cantidad: number; stock: number }[] | null>(null);
  // Identificador de la venta en curso, para no duplicarla al reintentar.
  const ventaIdRef = useRef<string | null>(null);

  useEffect(() => {
    ventaIdRef.current = null;
  }, [cart, paymentMethod, selectedClientId]);

  // Vuelve a leer el stock real de la base (la pantalla se cargó antes de las últimas ventas)
  const recargarStock = useCallback(async () => {
    const { data, error } = await (supabase.from('Producto') as any)
      .select('id, nombre, precio_venta_publico, stock_actual, codigo_barra, contenido, unidad_medida')
      .order('nombre');
    if (!error && data) setProductos(conMedida(data as ProductoRow[]));
  }, []);

  // Al volver a esta pestaña o app, el stock se actualiza solo
  useEffect(() => {
    const alVolver = () => { if (document.visibilityState === 'visible') void recargarStock(); };
    document.addEventListener('visibilitychange', alVolver);
    return () => document.removeEventListener('visibilitychange', alVolver);
  }, [recargarStock]);

  // El stock que muestra cada producto del carrito siempre es el de la lista actualizada
  useEffect(() => {
    if (productos.length === 0) return;
    const stockPorId = new Map(productos.map(p => [p.id, p.stock_actual]));
    setCart(prev => {
      let cambio = false;
      const nuevo = prev.map(item => {
        if (item.isVariable || !stockPorId.has(item.id)) return item;
        const stock = stockPorId.get(item.id) ?? 0;
        if (item.stock_actual === stock) return item;
        cambio = true;
        return { ...item, stock_actual: stock };
      });
      return cambio ? nuevo : prev;
    });
  }, [productos]);

  // Cargar datos iniciales
  useEffect(() => {
    const fetchData = async () => {
      try {
        const today = new Date().toISOString().split('T')[0];
        const startFetch = performance.now();

        const [pRes, cRes, promoRes] = await Promise.all([
          measureAsync(
            '[Venta] cargar productos',
            async () =>
              (supabase.from('Producto') as any)
                .select('id, nombre, precio_venta_publico, stock_actual, codigo_barra, contenido, unidad_medida')
                .order('nombre')
          ),
          measureAsync(
            '[Venta] cargar clientes',
            async () =>
              (supabase.from('Cliente') as any)
                .select('id, nombre, rut, saldo_favor')
                .order('nombre')
          ),
          measureAsync(
            '[Venta] cargar promociones',
            async () =>
              (supabase.from('Promocion') as any)
                .select('id, nombre, tipo, valor, activa, fecha_inicio, fecha_fin')
                .eq('activa', true)
                .lte('fecha_inicio', today)
                .gte('fecha_fin', today)
          ),
        ]);

        console.log('[PERF_VENTA] carga inicial completa', {
          ms: Number((performance.now() - startFetch).toFixed(2)),
          productos: pRes.data?.length ?? 0,
          clientes: cRes.data?.length ?? 0,
          promociones: promoRes.data?.length ?? 0,
        });

        setProductos(conMedida((pRes.data || []) as ProductoRow[]));
        setClientes((cRes.data || []) as ClienteRow[]);
        setPromociones((promoRes.data || []) as PromocionRow[]);
      } catch (err: unknown) {
        console.error('Error fetching data:', err);
      }
    };
    fetchData();
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    try {
      const storedDraft = safeParseJson<VentaDraft>(window.localStorage.getItem(DRAFT_KEY));
      if (storedDraft) {
        if (Array.isArray(storedDraft.cart)) {
          setCart(storedDraft.cart as CartItem[]);
        }
        setDescVenta(storedDraft.descVenta ?? null);
        setMotivoDesc(storedDraft.motivoDesc || '');
        setPaymentMethod(storedDraft.paymentMethod || 'efectivo');
        setSelectedClientId(storedDraft.selectedClientId || '');
        setSearch(storedDraft.search || '');
        setCalcData(storedDraft.calcData || {
          nombre: 'Producto por Peso/Medida',
          precioUnitario: 0,
          cantidad: 1,
        });
        setShowProductSearch(Boolean(storedDraft.search));
        setDraftRestored(true);
      }
    } catch (err) {
      console.warn('Error al restaurar borrador:', err);
    } finally {
      setIsDraftLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!isDraftLoaded) return; // Evitar sobrescribir con datos vacíos en el primer render
    saveDraft({
      cart,
      descVenta,
      motivoDesc,
      paymentMethod,
      selectedClientId,
      search,
      calcData,
    });
  }, [cart, descVenta, motivoDesc, paymentMethod, selectedClientId, search, calcData, isDraftLoaded]);

  // Sin productos no hay descuento al total
  useEffect(() => {
    if (cart.length === 0 && descVenta) setDescVenta(null);
  }, [cart.length, descVenta]);

  const applyPromotions = useCallback((items: CartItem[]) => {
    return items.map(item => {
      if (item.isVariable) return item; 
      
      let totalDescuento = 0;
      promociones.forEach(promo => {
        if (promo.tipo === '2x1') {
          const pares = Math.floor(item.cantidad / 2);
          totalDescuento += pares * (item.precio_venta_publico || 0);
        } else if (promo.tipo === 'porcentaje') {
          totalDescuento += ((item.precio_venta_publico || 0) * item.cantidad) * ((promo.valor || 0) / 100);
        } else if (promo.tipo === 'fijo') {
          totalDescuento += (promo.valor || 0);
        }
      });

      const base = Math.max(0, ((item.precio_venta_publico || 0) * item.cantidad) - totalDescuento);
      const manual = calcularAjusteItem(item.ajuste, base, item.cantidad);
      return { ...item, descuento: totalDescuento + manual, descuentoManual: manual, subtotal: Math.max(0, base - manual) };
    });
  }, [promociones]);

  const updateCartWithPromos = useCallback((newCart: CartItem[]) => {
    const updated = applyPromotions(newCart);
    setCart(updated);
  }, [applyPromotions]);

  // Al empezar a buscar un producto, se actualiza el stock por si cambió desde otro lugar
  useEffect(() => {
    if (showProductSearch) void recargarStock();
  }, [showProductSearch, recargarStock]);

  const addToCart = (product: ProductoRow) => {
    const existing = cart.find(item => item.id === product.id && !item.isVariable);
    let newCart: CartItem[];

    if (existing) {
      newCart = cart.map(item => 
        item.id === product.id ? { ...item, cantidad: item.cantidad + 1, ajuste: conservarAjuste(item.ajuste) } : item
      );
    } else {
      newCart = [...cart, { 
        ...product, 
        cantidad: 1, 
        descuento: 0, 
        subtotal: product.precio_venta_publico || 0 
      } as CartItem];
    }

    updateCartWithPromos(newCart);
    setSearch('');
    setShowProductSearch(false);
  };

  const [calcSearch, setCalcSearch] = useState('');
  const [showCalcSearch, setShowCalcSearch] = useState(false);

  const addVariableItem = () => {
    const precioUnitarioInt = normalizeAmount(calcData.precioUnitario);
    const cantidadInt = normalizeAmount(calcData.cantidad);
    const totalCalc = redondear10(precioUnitarioInt * cantidadInt);
    if (totalCalc <= 0) {
      alert('El total debe ser mayor a 0');
      return;
    }

    const newItem: CartItem = {
      id: `VAR_${Date.now()}`,
      codigo_barra: 'VARIABLE',
      nombre: normalizeText(calcData.nombre),
      precio_venta_publico: precioUnitarioInt,
      stock_actual: 999999, 
      cantidad: cantidadInt,
      descuento: 0,
      subtotal: totalCalc,
      isVariable: true,
      created_at: new Date().toISOString(),
      categoria: 'variable',
      stock_minimo: 0,
      precio_compra: 0,
      precio_venta_promocion: null,
      id_proveedor: null,
      fuente_datos: 'manual',
      imagen_url: null
    };

    updateCartWithPromos([...cart, newItem]);
    setIsCalcOpen(false);
    setCalcData({ nombre: 'producto por peso/medida', precioUnitario: 0, cantidad: 1 });
    setCalcSearch('');
  };

  const updateQuantity = (id: string, qty: number) => {
    const qtyNorm = normalizeAmount(qty);
    const newCart = cart.map(item => 
      item.id === id ? { ...item, cantidad: Math.max(1, qtyNorm), ajuste: conservarAjuste(item.ajuste) } : item
    );
    updateCartWithPromos(newCart);
  };

  const removeFromCart = (id: string) => {
    updateCartWithPromos(cart.filter(item => item.id !== id));
  };

  // Limpiar cliente si no es Fiado (Requerimiento de ocultar y no ser obligatorio)
  useEffect(() => {
    if (!isDraftLoaded) return; // Esperar a que el borrador sea cargado
    if (paymentMethod !== 'fiado') {
      setTimeout(() => {
        setSelectedClientId('');
      }, 0);
    }
  }, [paymentMethod, isDraftLoaded]);

  useEffect(() => {
    if (!draftRestored) return;
    const timer = window.setTimeout(() => setDraftRestored(false), 3500);
    return () => window.clearTimeout(timer);
  }, [draftRestored]);

  const subtotalItems = cart.reduce((acc, curr) => acc + normalizeAmount(curr.subtotal), 0);
  const descItemsTotal = cart.reduce((acc, curr) => acc + (curr.descuentoManual || 0), 0);
  const descVentaMonto = calcularDescVenta(descVenta, subtotalItems);
  const subtotalVenta = redondear10(subtotalItems - descVentaMonto);
  // Lo que se muestra como «descuento al total» (para que las cifras sumen con el redondeo de $10)
  const descVentaMostrar = descVentaMonto > 0 ? Math.max(0, redondear10(subtotalItems) - subtotalVenta) : 0;
  const selectedClient = useMemo(() => clientes.find(c => c.id === selectedClientId), [clientes, selectedClientId]);
  
  // Cálculo de Recargo (1,5% para tarjeta) - normalizado a entero
  const recargoTarjeta = redondear10(paymentMethod === 'tarjeta' ? subtotalVenta * 0.015 : 0);
  
  // Cálculo de Wallet / Saldo a Favor - normalizado
  const saldoFavorAplicado = normalizeAmount(selectedClient ? Math.min(selectedClient.saldo_favor || 0, subtotalVenta + recargoTarjeta) : 0);
  const totalVentaReal = normalizeAmount(subtotalVenta + recargoTarjeta);
  const aPagarAhora = normalizeAmount(totalVentaReal - saldoFavorAplicado);

  const filteredProducts = useMemo(() => {
    const term = search.trim();
    if (!term) return [];
    
    const scored = productos.map(p => ({
      product: p,
      score: getProductSearchScore(p, term)
    }));

    return scored
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .map(item => item.product);
  }, [search, productos]);

  // ─── Descuentos a mano ───
  const abrirDescuento = (alcance: 'producto' | 'venta', itemId?: string) => {
    const actual: { tipo: AjusteTipo; valor: number } | undefined = alcance === 'producto'
      ? cart.find(i => i.id === itemId)?.ajuste
      : descVenta ? { tipo: descVenta.tipo, valor: descVenta.valor } : undefined;
    setDlg({ alcance, itemId });
    setDlgTipo(actual?.tipo ?? 'porcentaje');
    setDlgValor(actual ? String(actual.valor) : '');
    const chip = MOTIVOS_DESCUENTO.find(m => m !== 'Otro' && motivoDesc.startsWith(m));
    if (chip) {
      setDlgMotivo(chip);
      setDlgTexto(motivoDesc.slice(chip.length).replace(/^ — /, ''));
    } else if (motivoDesc) {
      setDlgMotivo('Otro');
      setDlgTexto(motivoDesc);
    } else {
      setDlgMotivo(MOTIVOS_DESCUENTO[0]);
      setDlgTexto('');
    }
  };

  const dlgItem = dlg?.alcance === 'producto' ? cart.find(i => i.id === dlg.itemId) : undefined;
  const dlgValorNum = Math.max(0, Math.round(Number(dlgValor.replace(/\D/g, '')) || 0));
  // Cuánto vale la línea antes del descuento a mano (con las promociones ya aplicadas)
  const dlgBase = dlg?.alcance === 'venta'
    ? subtotalItems
    : dlgItem ? Math.max(0, (dlgItem.precio_venta_publico || 0) * dlgItem.cantidad - (dlgItem.descuento - (dlgItem.descuentoManual || 0))) : 0;
  const dlgRebaja = dlg?.alcance === 'venta'
    ? calcularDescVenta({ tipo: dlgTipo === 'porcentaje' ? 'porcentaje' : 'monto', valor: dlgValorNum }, dlgBase)
    : calcularAjusteItem({ tipo: dlgTipo, valor: dlgValorNum }, dlgBase, dlgItem?.cantidad || 1);
  const dlgPorcentaje = dlgBase > 0 ? (dlgRebaja / dlgBase) * 100 : 0;
  const dlgPideTexto = dlgMotivo === 'Otro' || dlgPorcentaje > 30;
  const dlgMotivoFinal = dlgMotivo === 'Otro' ? dlgTexto.trim() : dlgTexto.trim() ? `${dlgMotivo} — ${dlgTexto.trim()}` : dlgMotivo;
  const dlgValido = dlgValorNum > 0 && dlgRebaja > 0 && !(dlgTipo === 'porcentaje' && dlgValorNum > 100) && (!dlgPideTexto || dlgTexto.trim().length >= 3);

  const aplicarDescuento = () => {
    if (!dlg || !dlgValido) return;
    if (dlg.alcance === 'producto') {
      updateCartWithPromos(cart.map(i => i.id === dlg.itemId ? { ...i, ajuste: { tipo: dlgTipo, valor: dlgValorNum } } : i));
    } else {
      setDescVenta({ tipo: dlgTipo === 'porcentaje' ? 'porcentaje' : 'monto', valor: dlgValorNum });
    }
    setMotivoDesc(dlgMotivoFinal);
    setDlg(null);
  };

  const quitarDescuento = () => {
    if (!dlg) return;
    if (dlg.alcance === 'producto') {
      updateCartWithPromos(cart.map(i => i.id === dlg.itemId ? { ...i, ajuste: undefined } : i));
    } else {
      setDescVenta(null);
    }
    setDlg(null);
  };

  const handleFinalizarVenta = async (confirmadoSinStock = false) => {
    if (cart.length === 0) return;
    const hayDescuento = descItemsTotal + descVentaMonto > 0;
    if (hayDescuento && !puedeDescuento) {
      alert('No tienes permiso para dar descuentos.');
      return;
    }
    if (hayDescuento && !motivoDesc.trim()) {
      alert('Indica el motivo del descuento.');
      return;
    }
    if (paymentMethod === 'fiado' && !puede('fiar')) {
      alert('No tienes permiso para vender fiado.');
      return;
    }
    if (paymentMethod === 'fiado' && !selectedClientId) {
      alert('Seleccione un cliente para realizar la venta al fiado.');
      return;
    }

    if (!user) {
      alert('Error: Sesión no válida.');
      return;
    }

    try {
      setLoading(true);

      // Se consulta el stock del momento, porque el de la pantalla puede estar atrasado.
      const ids = cart.filter(item => !item.isVariable).map(item => item.id);
      const stockActual = new Map<string, number>();
      if (ids.length > 0) {
        const { data: filas, error: stockError } = await (supabase as any)
          .from('Producto').select('id, stock_actual').in('id', ids);
        if (stockError) throw stockError;
        for (const f of filas || []) stockActual.set(f.id, f.stock_actual || 0);
      }
      const itemsSinStock = cart
        .filter(item => !item.isVariable && item.cantidad > (stockActual.get(item.id) ?? 0))
        .map(item => ({ nombre: item.nombre, cantidad: item.cantidad, stock: stockActual.get(item.id) ?? 0 }));

      if (itemsSinStock.length > 0 && !confirmadoSinStock) {
        setAvisoStock(itemsSinStock);
        return;
      }

      const advertenciaStock = itemsSinStock.length > 0
        ? `⚠️ Venta con sobregiro de stock en: ${itemsSinStock.map(i => i.nombre).join(', ')}. `
        : "";

      // El descuento al total se reparte entre los productos, para que el detalle sume lo cobrado.
      const subtotalesEnteros = cart.map(item => normalizeAmount(item.subtotal));
      const repartos = cart.map(() => 0);
      if (descVentaMonto > 0 && subtotalItems > 0) {
        cart.forEach((_, i) => { repartos[i] = Math.min(subtotalesEnteros[i], Math.floor(descVentaMonto * subtotalesEnteros[i] / subtotalItems)); });
        let faltante = descVentaMonto - repartos.reduce((a, b) => a + b, 0);
        for (let i = repartos.length - 1; i >= 0 && faltante > 0; i--) {
          const cabe = Math.min(faltante, subtotalesEnteros[i] - repartos[i]);
          repartos[i] += cabe;
          faltante -= cabe;
        }
      }
      const itemsEnviar = cart.map((item, i) => ({
        id_producto: item.isVariable ? null : item.id,
        nombre: item.nombre,
        cantidad: normalizeAmount(item.cantidad),
        precio: normalizeAmount(item.precio_venta_publico),
        descuento: normalizeAmount(item.descuento) + repartos[i],
        descuento_manual: (item.descuentoManual || 0) + repartos[i],
        subtotal: subtotalesEnteros[i] - repartos[i],
      }));

      // Mensaje que queda en la venta cuando se vendió a un precio distinto del normal
      const lineasDescuento = cart
        .filter(item => (item.descuentoManual || 0) > 0)
        .map(item => `${item.nombre} ×${item.cantidad}: ${formatCurrency(normalizeAmount(item.subtotal))} en vez de ${formatCurrency(normalizeAmount(item.subtotal) + (item.descuentoManual || 0))}`);
      const notaDescuento = hayDescuento
        ? `🏷️ Vendido con descuento (${motivoDesc.trim()}). ` +
          (lineasDescuento.length ? lineasDescuento.join('; ') + '. ' : '') +
          (descVentaMonto > 0 ? `Descuento al total: -${formatCurrency(descVentaMonto)}. ` : '')
        : '';

      const observacionNorm = normalizeText(
        notaDescuento +
        advertenciaStock +
        (saldoFavorAplicado > 0 ? `Se aplicó saldo a favor de ${formatCurrency(saldoFavorAplicado)}. ` : "") +
        (recargoTarjeta > 0 ? `Recargo por tarjeta del 1,5% (${formatCurrency(recargoTarjeta)}).` : "")
      );

      // Todo se guarda en una sola operación: o queda completa o no queda nada.
      ventaIdRef.current ??= crypto.randomUUID();
      const { data: venta, error: vError } = await (supabase as any).rpc('registrar_venta', {
        p_id_venta: ventaIdRef.current,
        p_forma_pago: paymentMethod,
        p_id_cliente: selectedClientId || null,
        p_items: itemsEnviar,
        p_observacion: observacionNorm || null,
        ...(hayDescuento ? { p_motivo_descuento: motivoDesc.trim() } : {})
      });

      if (vError || !venta) throw vError || new Error('No se pudo guardar la venta');
      ventaIdRef.current = null;

      const ventaDocumento: CompletedSale = {
        venta: {
          id_venta: venta.id_venta,
          fecha_venta: venta.fecha_venta,
          total_venta: venta.total_venta,
          forma_pago: venta.forma_pago,
          subtotal: venta.subtotal,
          recargo: venta.recargo,
          iva: venta.iva,
          estado_boleta: venta.estado_boleta || 'pendiente',
          requiere_boleta: venta.requiere_boleta || false,
          cliente: selectedClient ? { nombre: selectedClient.nombre } : null,
          usuario: { nombre: user.email || 'Usuario' }
        },
        detalles: cart.map((item, i) => ({
          id_producto: item.isVariable ? null : item.id,
          cantidad: normalizeAmount(item.cantidad),
          precio_unitario_venta: normalizeAmount(item.precio_venta_publico),
          subtotal: itemsEnviar[i].subtotal,
          nombre: item.nombre,
          producto: { nombre: item.nombre }
        }))
      };

      setCompletedSale(ventaDocumento);
      void recargarStock();
      
      // Limpiar estados para la siguiente venta inmediata
      setCart([]);
      setDescVenta(null);
      setMotivoDesc('');
      setSelectedClientId('');
      setSearch('');
      setClientSearch('');
      setPaymentMethod('efectivo');
      setShowProductSearch(false);
      setShowClientSearch(false);
      setCalcData({ nombre: 'Producto por Peso/Medida', precioUnitario: 0, cantidad: 1 });
      clearDraft();
    } catch (err: any) {
      console.error('ERROR CRÍTICO EN VENTA:', err);
      
      // Extraer el mensaje más descriptivo posible del error de Supabase/PostgREST
      const message = err?.message || err?.details || err?.hint || (typeof err === 'string' ? err : 'Error desconocido en el proceso de venta');
      
      alert('⚠️ No se pudo completar la venta:\n\n' + message);
    } finally {
      setLoading(false);
    }
  };

  const handleResetCart = () => {
    setCart([]);
    setDescVenta(null);
    setMotivoDesc('');
    setSelectedClientId('');
    setSearch('');
    setClientSearch('');
    setPaymentMethod('efectivo');
    setShowProductSearch(false);
    setShowClientSearch(false);
    setIsCalcOpen(false);
    setCalcData({ nombre: 'Producto por Peso/Medida', precioUnitario: 0, cantidad: 1 });
    setCalcSearch('');
    setShowCalcSearch(false);
    clearDraft();
  };

  const handleCreateClient = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setLoading(true);
      
      const newClientData = await saveCliente(newClient);

      setClientes([...clientes, newClientData]);
      setSelectedClientId(newClientData.id);
      setIsClientModalOpen(false);
      setNewClient({ nombre: '', rut: '', telefono: '' });
      alert('Cliente creado y seleccionado');
    } catch (err: any) {
      alert('Error al crear cliente: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col lg:flex-row gap-4 lg:gap-8 min-h-[calc(100dvh-160px)] min-w-0 pb-20 lg:pb-0 animate-in fade-in duration-500">
      
      <div className="flex-1 min-w-0 flex flex-col gap-4 lg:gap-6">
        
        <div className="bg-white dark:bg-gray-800 p-4 sm:p-6 rounded-3xl shadow-sm border border-gray-100 dark:border-gray-700">
          <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
            <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Añadir Producto</label>
            <button 
              onClick={() => setIsCalcOpen(true)}
              className="min-h-[44px] text-[10px] font-black text-blue-600 uppercase tracking-widest bg-blue-50 dark:bg-blue-900/30 px-4 py-2 rounded-full hover:bg-blue-600 hover:text-white transition-all"
            >
              ➕ Precio Variable / Pesaje
            </button>
          </div>
          <div className="relative">
            <input 
              ref={searchRef}
              type="text" 
              placeholder="Escanea o busca..." 
              value={search}
              onChange={(e) => { setSearch(e.target.value); setShowProductSearch(e.target.value.length > 0); }}
              className="w-full min-w-0 p-4 sm:p-5 bg-gray-50 dark:bg-gray-900 rounded-2xl border-none focus:ring-4 focus:ring-blue-600/20 font-bold text-lg"
            />
            {draftRestored && (
              <p className="mt-3 text-xs text-emerald-600 dark:text-emerald-300">
                Borrador restaurado. Sigue trabajando donde lo dejaste.
              </p>
            )}
            {showProductSearch && (
              <div className="absolute top-full left-0 right-0 mt-3 bg-white dark:bg-gray-800 border border-gray-100 dark:border-gray-700 rounded-3xl sm:rounded-[2rem] shadow-2xl z-50 max-h-[45dvh] sm:max-h-[50dvh] overflow-auto animate-in slide-in-from-top-2">
                {filteredProducts.length === 0 ? (
                  <div className="p-8 sm:p-12 text-center">
                    <p className="text-gray-300 font-black text-3xl mb-2 grayscale opacity-30">🔍</p>
                    <p className="text-gray-400 font-bold italic break-words">No se encontraron productos para &quot;{search}&quot;</p>
                  </div>
                ) : (
                  filteredProducts.map(p => (
                    <button 
                      key={p.id} 
                      onClick={() => addToCart(p)} 
                      className="w-full p-4 sm:p-6 gap-3 text-left hover:bg-gray-50 dark:hover:bg-gray-900/50 flex justify-between items-center border-b border-gray-50 dark:border-gray-700 last:border-0 transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="font-black text-gray-900 dark:text-white text-base sm:text-lg uppercase italic break-words">{p.nombre}</p>
                        <p className="text-[10px] text-gray-400 font-black uppercase tracking-widest">Stock Disponible: {p.stock_actual}</p>
                      </div>
                      <div className="text-right shrink-0 max-w-[40%]">
                        <p className="font-black text-blue-600 text-xl sm:text-2xl tracking-tighter">{formatCurrency(p.precio_venta_publico || 0)}</p>
                        <p className="text-[9px] text-gray-400 font-bold break-all">Cód: {p.codigo_barra || 'S/N'}</p>
                      </div>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex-1 min-w-0 bg-white dark:bg-gray-800 rounded-3xl shadow-sm border border-gray-100 dark:border-gray-700 overflow-hidden flex flex-col">
          <div className="p-4 sm:p-6 border-b border-gray-50 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-900/20">
            <h2 className="font-black text-gray-900 dark:text-white uppercase text-sm tracking-widest">Carrito de Venta</h2>
          </div>
          <div className="flex-1 overflow-auto">
            {cart.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center p-8 sm:p-12 text-gray-400 opacity-40 italic font-bold">Carrito vacío.</div>
            ) : (
              <>
              {/* Celular: una tarjeta por producto */}
              <ul className="sm:hidden divide-y divide-gray-100 dark:divide-gray-700">
                {cart.map(item => (
                  <li key={item.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-gray-900 dark:text-white uppercase text-sm break-words">{item.nombre}</p>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1">
                          <p className="text-[11px] text-gray-500 font-bold tracking-tight">${(item.precio_venta_publico || 0).toLocaleString()} c/u</p>
                          {!item.isVariable && (
                            <span className={`text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md ${
                              (item.stock_actual || 0) < 1
                                ? 'text-red-500 bg-red-50 dark:bg-red-900/20'
                                : 'text-gray-500 bg-gray-50 dark:bg-gray-900'
                            }`}>
                              Stock: {item.stock_actual || 0}
                              {(item.stock_actual || 0) < 1 && (
                                <span className="ml-1">— sin stock registrado</span>
                              )}
                            </span>
                          )}
                        </div>
                        {puedeDescuento && !item.isVariable && (
                          <button type="button" onClick={() => abrirDescuento('producto', item.id)} className="mt-1 min-h-[44px] pr-2 text-left text-[11px] font-black text-blue-600 uppercase tracking-widest break-words">
                            {item.descuentoManual ? `🏷️ Descuento -$${item.descuentoManual.toLocaleString()} (cambiar)` : '🏷️ Descuento'}
                          </button>
                        )}
                      </div>
                      <button onClick={() => removeFromCart(item.id)} aria-label={`Quitar ${item.nombre}`} className="shrink-0 w-11 h-11 flex items-center justify-center text-gray-400 hover:text-red-500 text-2xl transition-all">✕</button>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <button onClick={() => updateQuantity(item.id, item.cantidad - 1)} aria-label="Quitar una unidad" className="w-11 h-11 rounded-xl bg-gray-100 dark:bg-gray-700 flex items-center justify-center font-black text-xl">-</button>
                        <span className="font-black text-lg min-w-[3ch] text-center">{item.cantidad % 1 === 0 ? item.cantidad : item.cantidad.toFixed(3)}</span>
                        <button onClick={() => updateQuantity(item.id, item.cantidad + 1)} aria-label="Agregar una unidad" className="w-11 h-11 rounded-xl bg-gray-100 dark:bg-gray-700 flex items-center justify-center font-black text-xl">+</button>
                      </div>
                      <p className="font-black text-gray-900 dark:text-white text-lg text-right break-words min-w-0">${item.subtotal.toLocaleString()}</p>
                    </div>
                  </li>
                ))}
              </ul>
              {/* Tablet y computador: tabla */}
              <div className="hidden sm:block overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 dark:bg-gray-900/30 text-[10px] font-black text-gray-400 uppercase tracking-widest sticky top-0 z-10">
                  <tr>
                    <th className="px-3 lg:px-8 py-5 text-left">Producto</th>
                    <th className="px-3 lg:px-8 py-5 text-center">Cantidad / Peso</th>
                    <th className="px-3 lg:px-8 py-5 text-right">Subtotal</th>
                    <th className="px-3 lg:px-8 py-5 text-center"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50 dark:divide-gray-700">
                  {cart.map(item => (
                    <tr key={item.id} className="hover:bg-gray-50/50 dark:hover:bg-gray-800/40 transition-colors">
                      <td className="px-3 lg:px-8 py-4 lg:py-6">
                        <p className="font-bold text-gray-900 dark:text-white uppercase text-xs break-words">{item.nombre}</p>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1">
                          <p className="text-[10px] text-gray-400 font-bold tracking-tight">${(item.precio_venta_publico || 0).toLocaleString()} c/u</p>
                          {!item.isVariable && (
                            <span className={`text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md ${
                              (item.stock_actual || 0) < 1
                                ? 'text-red-500 bg-red-50 dark:bg-red-900/20'
                                : 'text-gray-400 bg-gray-50 dark:bg-gray-900'
                            }`}>
                              Stock: {item.stock_actual || 0}
                              {(item.stock_actual || 0) < 1 && (
                                <span className="ml-1">— sin stock registrado</span>
                              )}
                            </span>
                          )}
                        </div>
                        {puedeDescuento && !item.isVariable && (
                          <button type="button" onClick={() => abrirDescuento('producto', item.id)} className="mt-1 min-h-[44px] pr-2 text-left text-[10px] font-black text-blue-600 uppercase tracking-widest break-words">
                            {item.descuentoManual ? `🏷️ Descuento -$${item.descuentoManual.toLocaleString()} (cambiar)` : '🏷️ Descuento'}
                          </button>
                        )}
                      </td>
                      <td className="px-3 lg:px-8 py-4 lg:py-6">
                        <div className="flex items-center justify-center gap-2 lg:gap-4">
                          <button onClick={() => updateQuantity(item.id, item.cantidad - 1)} aria-label="Quitar una unidad" className="w-10 h-10 rounded-lg bg-gray-100 dark:bg-gray-700 flex items-center justify-center font-black">-</button>
                          <span className="font-black text-base lg:text-xl min-w-[2ch] text-center">{item.cantidad % 1 === 0 ? item.cantidad : item.cantidad.toFixed(3)}</span>
                          <button onClick={() => updateQuantity(item.id, item.cantidad + 1)} aria-label="Agregar una unidad" className="w-10 h-10 rounded-lg bg-gray-100 dark:bg-gray-700 flex items-center justify-center font-black">+</button>
                        </div>
                      </td>
                      <td className="px-3 lg:px-8 py-4 lg:py-6 text-right font-black text-gray-900 dark:text-white text-base lg:text-xl">
                        ${item.subtotal.toLocaleString()}
                      </td>
                      <td className="px-3 lg:px-8 py-4 lg:py-6 text-center">
                        <button onClick={() => removeFromCart(item.id)} aria-label={`Quitar ${item.nombre}`} className="w-10 h-10 text-gray-300 hover:text-red-500 text-2xl transition-all">✕</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div id="panel-cobro" className="w-full lg:w-96 lg:shrink-0 min-w-0 flex flex-col gap-4 lg:gap-6 h-fit scroll-mt-4 lg:sticky lg:top-24">
        <div className="bg-white dark:bg-gray-800 p-4 sm:p-8 rounded-3xl sm:rounded-[2.5rem] shadow-2xl border border-gray-100 dark:border-gray-700 space-y-5 sm:space-y-8 lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto">
          <h2 className="font-black text-gray-900 dark:text-white uppercase tracking-widest text-xs">Finalizar Venta</h2>
          
          <div className="space-y-5 sm:space-y-6">
            {/* Selección de Cliente - Solo para Fiado */}
            {paymentMethod === 'fiado' && (
              <div className="space-y-2 animate-in slide-in-from-top-2 duration-300">
                <div className="flex flex-wrap justify-between items-center gap-x-2">
                  <label className="text-[10px] font-black text-gray-700 dark:text-gray-300 uppercase tracking-widest block">
                    Cliente <span className="text-red-700 tracking-normal">*Obligatorio</span>
                  </label>
                  <button 
                    onClick={() => setIsClientModalOpen(true)}
                    className="min-h-[44px] px-1 text-[11px] font-black text-blue-600 uppercase tracking-widest hover:underline"
                  >
                    + Nuevo Cliente
                  </button>
                </div>
                <div className="relative">
                  <input
                    type="text"
                    placeholder="Buscar por nombre o RUT..."
                    value={selectedClientId ? selectedClient?.nombre || clientSearch : clientSearch}
                    onChange={(e) => {
                      setClientSearch(e.target.value);
                      setShowClientSearch(true);
                      if (selectedClientId) setSelectedClientId('');
                    }}
                    onFocus={() => setShowClientSearch(true)}
                    className={`w-full p-4 rounded-2xl font-bold text-sm transition-colors ${
                      !selectedClientId ? 'ring-2 ring-red-500 bg-red-50 text-red-900 border-none focus:ring-4 focus:ring-red-500/20' :
                      selectedClient?.saldo_favor && selectedClient.saldo_favor > 0 
                        ? 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-400 border-none' 
                        : 'bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white border-none focus:ring-4 focus:ring-blue-600/20'
                    }`}
                  />
                  {showClientSearch && (
                    <div className="absolute top-full left-0 right-0 mt-2 bg-white dark:bg-gray-800 border border-gray-100 dark:border-gray-700 rounded-2xl shadow-2xl z-[110] max-h-[40dvh] overflow-auto">
                      {clientes.filter(c => {
                        if (!clientSearch) return true;
                        const term = normalizeText(clientSearch);
                        const termRut = normalizeRUT(clientSearch);
                        const nNorm = normalizeText(c.nombre);
                        const rNorm = normalizeRUT(c.rut);
                        return nNorm.includes(term) || (rNorm && rNorm.includes(termRut));
                      }).map(c => (
                        <button
                          key={c.id}
                          onClick={() => {
                            setSelectedClientId(c.id);
                            setClientSearch(c.nombre);
                            setShowClientSearch(false);
                          }}
                          className="w-full p-4 text-left hover:bg-blue-50 dark:hover:bg-blue-900/20 border-b last:border-0 border-gray-50 dark:border-gray-700 transition-colors"
                        >
                          <div className="flex flex-wrap justify-between items-center gap-2">
                            <span className="min-w-0 font-bold text-sm text-gray-900 dark:text-white break-words">
                              {c.nombre} {c.rut && <span className="text-gray-400 font-normal text-xs ml-1">({formatRUTVisual(c.rut)})</span>}
                            </span>
                            {(c.saldo_favor || 0) > 0 && <span className="text-xs font-black text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-900/30 px-2 py-1 rounded-lg">Saldo: ${ (c.saldo_favor || 0).toLocaleString() }</span>}
                          </div>
                        </button>
                      ))}
                      {clientes.filter(c => {
                        if (!clientSearch) return true;
                        const term = normalizeText(clientSearch);
                        const termRut = normalizeRUT(clientSearch);
                        const nNorm = normalizeText(c.nombre);
                        const rNorm = normalizeRUT(c.rut);
                        return nNorm.includes(term) || (rNorm && rNorm.includes(termRut));
                      }).length === 0 && (
                        <div className="p-6 text-gray-400 text-sm font-bold text-center italic">No se encontraron clientes</div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              {['efectivo', 'transferencia', 'tarjeta', 'fiado'].filter(m => m !== 'fiado' || puede('fiar')).map(m => (
                <button 
                  key={m} 
                  onClick={() => setPaymentMethod(m as any)} 
                  className={`min-h-[44px] px-1 py-3 rounded-xl text-[11px] font-black uppercase border-2 transition-all break-words ${
                    paymentMethod === m 
                      ? 'bg-blue-600 text-white border-blue-600 shadow-xl' 
                      : 'bg-gray-50 dark:bg-gray-900 text-gray-500 border-transparent'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>

            {/* Desglose de Totales */}
            <div className="bg-gray-50 dark:bg-gray-900/50 p-4 sm:p-6 rounded-3xl space-y-3">
              <div className="flex justify-between items-center gap-3 text-sm">
                <span className="min-w-0 font-bold text-gray-500 uppercase text-[10px]">Subtotal Productos</span>
                <span className="font-black text-gray-900 dark:text-white whitespace-nowrap">${(subtotalVenta + descVentaMostrar).toLocaleString()}</span>
              </div>

              {descItemsTotal > 0 && (
                <p className="text-[11px] font-bold text-emerald-700 break-words">Incluye descuentos en productos: -${descItemsTotal.toLocaleString()}</p>
              )}

              {descVentaMostrar > 0 && (
                <div className="flex justify-between items-center gap-3 text-sm text-emerald-600">
                  <span className="min-w-0 font-bold uppercase text-[10px]">Descuento al total</span>
                  <span className="font-black whitespace-nowrap">-${descVentaMostrar.toLocaleString()}</span>
                </div>
              )}

              {puedeDescuento && cart.length > 0 && (
                <button
                  type="button"
                  onClick={() => abrirDescuento('venta')}
                  className="w-full min-h-[44px] px-2 rounded-xl border-2 border-dashed border-blue-300 text-[11px] font-black text-blue-600 uppercase tracking-widest hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors break-words"
                >
                  {descVentaMonto > 0 ? '🏷️ Descuento al total (cambiar)' : '🏷️ Descuento al total'}
                </button>
              )}

              {recargoTarjeta > 0 && (
                <div className="flex justify-between items-center gap-3 text-sm text-blue-600">
                  <span className="min-w-0 font-bold uppercase text-[10px]">Recargo Tarjeta (1,5%)</span>
                  <span className="font-black whitespace-nowrap">+${recargoTarjeta.toLocaleString()}</span>
                </div>
              )}
              
              {saldoFavorAplicado > 0 && (
                <div className="flex justify-between items-center gap-3 text-sm text-emerald-600">
                  <span className="min-w-0 font-bold uppercase text-[10px]">Saldo a Favor Aplicado</span>
                  <span className="font-black whitespace-nowrap">-${saldoFavorAplicado.toLocaleString()}</span>
                </div>
              )}

              <div className="pt-3 border-t border-gray-200 dark:border-gray-700">
                <p className="text-blue-600 font-black uppercase text-[10px] tracking-widest mb-1 text-center">Total a Cobrar</p>
                <p className="font-black text-3xl lg:text-4xl text-gray-900 dark:text-white tracking-tighter text-center break-words">
                  ${aPagarAhora.toLocaleString()}
                </p>
                {saldoFavorAplicado > 0 && (
                  <p className="text-center text-xs font-bold text-gray-400 mt-2">
                    (Valor original: ${totalVentaReal.toLocaleString()})
                  </p>
                )}
              </div>
            </div>

            <button 
              disabled={loading || cart.length === 0} 
              onClick={() => handleFinalizarVenta()} 
              className={`w-full min-h-[56px] px-2 py-4 sm:py-5 rounded-3xl font-black text-lg sm:text-xl leading-tight shadow-2xl transition-all active:scale-95 ${
                loading || cart.length === 0 
                  ? 'bg-gray-100 text-gray-300 cursor-not-allowed' 
                  : 'bg-blue-600 text-white shadow-blue-200 dark:shadow-none hover:bg-blue-700'
              }`}
            >
              {loading ? 'PROCESANDO...' : aPagarAhora === 0 ? 'FINALIZAR (CON SALDO)' : 'COMPLETAR VENTA'}
            </button>
            <button
              type="button"
              onClick={handleResetCart}
              className="w-full min-h-[48px] px-2 py-3 rounded-3xl font-black text-sm text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 transition-all"
            >
              Restablecer carrito / Cancelar venta
            </button>
          </div>
        </div>
      </div>

      {/* Barra fija solo en celular: total siempre visible, encima de la barra de navegación */}
      {cart.length > 0 && !showProductSearch && !completedSale && !avisoStock && !isCalcOpen && !isClientModalOpen && (
        <div
          className="lg:hidden fixed left-0 right-0 z-20 px-3 pointer-events-none"
          style={{ bottom: 'calc(4.5rem + max(1rem, env(safe-area-inset-bottom)))' }}
        >
          <div className="pointer-events-auto mx-auto max-w-md flex items-center justify-between gap-3 bg-blue-600 text-white rounded-2xl shadow-2xl px-4 py-2">
            <div className="min-w-0">
              <p className="text-[10px] font-black uppercase tracking-widest opacity-80">Total a cobrar</p>
              <p className="font-black text-xl leading-tight break-words">${aPagarAhora.toLocaleString()}</p>
            </div>
            <button
              type="button"
              onClick={() => document.getElementById('panel-cobro')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              className="shrink-0 min-h-[44px] px-4 rounded-xl bg-white text-blue-700 font-black text-sm uppercase tracking-wide"
            >
              Cobrar ↓
            </button>
          </div>
        </div>
      )}

      {completedSale && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] bg-black/60 backdrop-blur-sm">
          <div className="bg-white dark:bg-gray-800 w-full max-w-md max-h-[85dvh] overflow-y-auto rounded-3xl sm:rounded-[2.5rem] p-6 sm:p-8 shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="space-y-2 mb-6">
              <h2 className="text-2xl font-black text-gray-900 dark:text-white tracking-tighter">Venta completada</h2>
              <p className="text-xs font-bold text-gray-500 uppercase tracking-widest break-words">
                Folio #{completedSale.venta.id_venta.slice(0, 8).toUpperCase()} - {formatCurrency(completedSale.venta.total_venta)}
              </p>
            </div>
            <div className="space-y-3">
              {completedSale.venta.forma_pago === 'fiado' ? (
                <p className="text-sm font-bold text-amber-600">
                  Venta fiada: el comprobante se descarga desde el Historial cuando esté pagada.
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => printBoleta(completedSale)}
                  className="w-full min-h-[48px] px-2 py-4 bg-blue-600 text-white rounded-2xl font-black text-sm uppercase tracking-widest hover:bg-blue-700 transition-all"
                >
                  Ver / descargar comprobante
                </button>
              )}
              <button
                type="button"
                onClick={() => setCompletedSale(null)}
                className="w-full min-h-[44px] py-3 text-gray-500 font-black text-[11px] uppercase tracking-widest"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {avisoStock && (
        <div role="alertdialog" aria-labelledby="aviso-stock" className="fixed inset-0 z-[200] flex items-center justify-center px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] bg-black/80">
          <div className="bg-white dark:bg-gray-800 w-full max-w-lg rounded-3xl sm:rounded-[2rem] p-5 sm:p-8 border-4 border-red-600 shadow-2xl text-center max-h-[85dvh] overflow-y-auto">
            <p className="text-5xl sm:text-6xl mb-3">⚠️</p>
            <h2 id="aviso-stock" className="text-2xl sm:text-3xl font-black text-red-600 uppercase break-words">Producto sin stock</h2>
            <ul className="my-5 space-y-2">
              {avisoStock.map(i => (
                <li key={i.nombre} className="text-base sm:text-lg font-bold text-gray-900 dark:text-white break-words">
                  {i.nombre}: quedan {i.stock} y estás vendiendo {i.cantidad}
                </li>
              ))}
            </ul>
            <p className="text-lg sm:text-xl font-black text-gray-900 dark:text-white mb-6">¿Seguro que quieres vender?</p>
            <div className="grid gap-3">
              <button
                type="button"
                autoFocus
                onClick={() => setAvisoStock(null)}
                className="w-full min-h-[56px] py-4 sm:py-5 bg-gray-900 text-white rounded-2xl font-black text-lg"
              >
                No, volver
              </button>
              <button
                type="button"
                onClick={() => { setAvisoStock(null); handleFinalizarVenta(true); }}
                className="w-full min-h-[52px] py-4 bg-red-600 text-white rounded-2xl font-black text-base"
              >
                Sí, vender igual
              </button>
            </div>
          </div>
        </div>
      )}

      {dlg && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] bg-black/60 backdrop-blur-sm">
          <div role="dialog" aria-label="Descuento" className="bg-white dark:bg-gray-800 w-full max-w-md rounded-3xl sm:rounded-[2.5rem] p-5 sm:p-8 shadow-2xl animate-in zoom-in-95 duration-200 overflow-y-auto max-h-[calc(100dvh-2rem)] space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-xl sm:text-2xl font-black text-gray-900 dark:text-white italic">🏷️ Descuento</h2>
                <p className="text-xs font-bold text-gray-500 break-words">{dlg.alcance === 'venta' ? 'A toda la venta' : dlgItem?.nombre}</p>
              </div>
              <button type="button" onClick={() => setDlg(null)} aria-label="Cerrar" className="shrink-0 w-11 h-11 -mt-2 -mr-2 flex items-center justify-center text-gray-400 hover:text-red-500 text-2xl">✕</button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {([
                ['porcentaje', '% menos'],
                ['monto', '$ menos'],
                ...(dlg.alcance === 'producto' ? [['precio_unitario', 'Precio por unidad'], ['precio_total', 'Precio total']] : []),
              ] as [AjusteTipo, string][]).map(([tipo, etiqueta]) => (
                <button
                  key={tipo}
                  type="button"
                  onClick={() => setDlgTipo(tipo)}
                  className={`min-h-[44px] px-2 rounded-xl text-[11px] font-black uppercase border-2 transition-all break-words ${dlgTipo === tipo ? 'bg-blue-600 text-white border-blue-600' : 'bg-gray-50 dark:bg-gray-900 text-gray-500 border-transparent'}`}
                >
                  {etiqueta}
                </button>
              ))}
            </div>

            <div>
              <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest block mb-2">
                {dlgTipo === 'porcentaje' ? 'Porcentaje (%)' : dlgTipo === 'monto' ? 'Monto a descontar ($)' : dlgTipo === 'precio_unitario' ? 'Nuevo precio de cada unidad ($)' : `Precio final de las ${dlgItem?.cantidad ?? ''} unidades ($)`}
              </label>
              <input
                type="text"
                inputMode="numeric"
                autoFocus
                value={dlgValor}
                onChange={(e) => setDlgValor(e.target.value.replace(/\D/g, '').slice(0, 9))}
                className="w-full p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl font-black text-lg border-none"
              />
            </div>

            {dlgRebaja > 0 && (
              <p className="text-sm font-bold text-emerald-700 break-words">
                Se descuentan ${dlgRebaja.toLocaleString()} ({Math.round(dlgPorcentaje)}%). Queda en ${(dlgBase - dlgRebaja).toLocaleString()} en vez de ${dlgBase.toLocaleString()}.
              </p>
            )}
            {dlgTipo === 'porcentaje' && dlgValorNum > 100 && (
              <p className="text-sm font-bold text-red-600">El porcentaje no puede pasar de 100.</p>
            )}

            <div>
              <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-2">Motivo</p>
              <div className="grid grid-cols-2 gap-2">
                {MOTIVOS_DESCUENTO.map(m => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDlgMotivo(m)}
                    className={`min-h-[44px] px-2 rounded-xl text-[11px] font-black border-2 transition-all break-words ${dlgMotivo === m ? 'bg-gray-900 text-white border-gray-900' : 'bg-gray-50 dark:bg-gray-900 text-gray-600 border-transparent'}`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              {dlgPideTexto && (
                <input
                  type="text"
                  value={dlgTexto}
                  onChange={(e) => setDlgTexto(e.target.value.slice(0, 80))}
                  placeholder={dlgMotivo === 'Otro' ? 'Escribe el motivo' : 'Este descuento es grande: escribe por qué'}
                  className="mt-2 w-full p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl font-bold text-sm border-none"
                />
              )}
            </div>

            <div className="grid gap-2">
              <button
                type="button"
                disabled={!dlgValido}
                onClick={aplicarDescuento}
                className={`w-full min-h-[52px] rounded-2xl font-black text-base ${dlgValido ? 'bg-blue-600 text-white hover:bg-blue-700' : 'bg-gray-100 text-gray-300 cursor-not-allowed'}`}
              >
                Aplicar descuento
              </button>
              {((dlg.alcance === 'producto' && dlgItem?.ajuste) || (dlg.alcance === 'venta' && descVenta)) && (
                <button type="button" onClick={quitarDescuento} className="w-full min-h-[48px] rounded-2xl font-black text-sm text-red-600 border border-red-200 hover:bg-red-50">
                  Quitar descuento
                </button>
              )}
              <button type="button" onClick={() => setDlg(null)} className="w-full min-h-[44px] py-2 text-gray-500 font-black text-[11px] uppercase tracking-widest">
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {isCalcOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] bg-black/60 backdrop-blur-sm">
          <div className="bg-white dark:bg-gray-800 w-full max-w-md rounded-3xl sm:rounded-[2.5rem] p-5 sm:p-10 shadow-2xl animate-in zoom-in-95 duration-200 overflow-y-auto max-h-[85dvh]">
            <h2 className="text-xl sm:text-2xl font-black text-gray-900 dark:text-white mb-4 sm:mb-6 italic">🧮 Calculadora Variable</h2>
            
            <div className="space-y-4 sm:space-y-6">
              <div className="relative">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Buscar Producto Existente</label>
                <input 
                  type="text"
                  placeholder="Escriba para buscar..."
                  value={calcSearch}
                  onChange={(e) => { setCalcSearch(e.target.value); setShowCalcSearch(e.target.value.length > 0); }}
                  className="w-full p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl font-bold border-none"
                />
                {showCalcSearch && (
                  <div className="absolute top-full left-0 right-0 mt-2 bg-white dark:bg-gray-800 border border-gray-100 dark:border-gray-700 rounded-2xl shadow-2xl z-[110] max-h-[30dvh] overflow-auto">
                    {productos.filter(p => (p.nombre || '').toLowerCase().includes(calcSearch.toLowerCase())).map(p => (
                      <button 
                        key={p.id} 
                        onClick={() => {
                          setCalcData({ nombre: (p.nombre || '').toLowerCase(), precioUnitario: p.precio_venta_publico || 0, cantidad: 1 });
                          setCalcSearch(p.nombre || '');
                          setShowCalcSearch(false);
                        }}
                        className="w-full p-4 text-left hover:bg-blue-50 dark:hover:bg-blue-900/20 border-b last:border-0 border-gray-50 dark:border-gray-700 font-bold text-sm break-words"
                      >
                        {p.nombre} (${(p.precio_venta_publico || 0).toLocaleString()})
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-4 border-t border-gray-100 dark:border-gray-700">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Nombre / Concepto Final</label>
                <input 
                  value={calcData.nombre} 
                  onChange={e => setCalcData({...calcData, nombre: e.target.value.toLowerCase()})} 
                  className="w-full p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl font-bold border-none" 
                />
              </div>

              <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-4">
                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Precio Unitario ($)</label>
                  <input type="number" step="1" min="0" value={calcData.precioUnitario} onChange={e => { const val = Math.floor(Number(e.target.value) || 0); setCalcData({...calcData, precioUnitario: Math.max(0, val)}) }} className="w-full p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl font-bold border-none" />
                </div>
                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Cantidad / Peso (Unidades)</label>
                  <input type="number" step="1" min="0" value={calcData.cantidad} onChange={e => { const val = Math.floor(Number(e.target.value) || 0); setCalcData({...calcData, cantidad: Math.max(1, val)}) }} className="w-full p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl font-bold border-none" />
                </div>
              </div>
              <div className="p-4 sm:p-6 bg-blue-50 dark:bg-blue-900/20 rounded-3xl text-center border-2 border-blue-100 dark:border-blue-900/30">
                <p className="text-blue-600 font-black uppercase text-[10px] tracking-widest mb-1">Total Calculado</p>
                <p className="font-black text-3xl sm:text-4xl text-gray-900 dark:text-white tracking-tighter break-words">
                  ${(calcData.precioUnitario * calcData.cantidad).toLocaleString(undefined, {maximumFractionDigits: 0})}
                </p>
              </div>

              <div className="flex gap-3 sm:gap-4 pt-2 sm:pt-4">
                <button onClick={() => setIsCalcOpen(false)} className="flex-1 min-h-[48px] font-bold text-gray-500 py-3">Cancelar</button>
                <button onClick={addVariableItem} className="flex-2 min-h-[48px] px-2 text-sm sm:text-base py-3 bg-blue-600 text-white font-black rounded-2xl shadow-xl shadow-blue-200 dark:shadow-none hover:bg-blue-700 transition-all">AÑADIR A VENTA</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Nuevo Cliente */}
      {isClientModalOpen && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] bg-black/60 backdrop-blur-sm">
          <div className="bg-white dark:bg-gray-800 w-full max-w-md max-h-[85dvh] overflow-y-auto rounded-3xl sm:rounded-[2.5rem] p-5 sm:p-10 shadow-2xl animate-in zoom-in-95 duration-200">
            <h2 className="text-xl sm:text-2xl font-black text-gray-900 dark:text-white mb-4 sm:mb-6 italic">👤 Nuevo Cliente</h2>
            <form onSubmit={handleCreateClient} className="space-y-4">
              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Nombre Completo</label>
                <input required value={newClient.nombre} onChange={e => setNewClient({...newClient, nombre: e.target.value})} className="w-full p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl font-bold border-none" />
              </div>
              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">RUT / ID</label>
                <input required value={newClient.rut} onChange={e => setNewClient({...newClient, rut: e.target.value})} onBlur={e => setNewClient({...newClient, rut: formatRUTVisual(e.target.value)})} className="w-full p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl font-bold border-none" />
              </div>
              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Teléfono</label>
                <input value={newClient.telefono} onChange={e => setNewClient({...newClient, telefono: e.target.value.replace(/\D/g, '').slice(0, 9)})} className="w-full p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl font-bold border-none" />
              </div>
              <div className="flex gap-3 sm:gap-4 pt-4 sm:pt-6">
                <button type="button" onClick={() => setIsClientModalOpen(false)} className="flex-1 min-h-[48px] font-bold text-gray-500 py-3">Cancelar</button>
                <button type="submit" disabled={loading} className="flex-2 min-h-[48px] px-2 text-sm sm:text-base py-3 bg-blue-600 text-white font-black rounded-2xl shadow-xl hover:bg-blue-700 transition-all">
                  {loading ? 'CREANDO...' : 'CREAR CLIENTE'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
