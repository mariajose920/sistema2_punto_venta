import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const ACTORES = {
  lider: { actor: 'hhonlineventures~lider-product-search', sitio: 'https://www.lider.cl' },
  jumbo: { actor: 'hhonlineventures~jumbo-product-search', sitio: 'https://www.jumbo.cl' },
} as const;
type Tienda = keyof typeof ACTORES;

// Tope de gasto por búsqueda, en dólares, para cuidar el crédito de Apify.
const TOPE_GASTO_USD = '0.05';
const RESULTADOS_POR_TIENDA = 6;

const error = (message: string, status = 400) => NextResponse.json({ ok: false, message }, { status });

// Solo una administradora activa puede buscar (cada búsqueda gasta crédito).
async function autorizar(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const apify = process.env.APIFY_TOKEN;
  if (!url || !serviceKey) return error('Falta configurar SUPABASE_SERVICE_ROLE_KEY en el servidor.', 500);
  if (!apify) return error('Falta configurar APIFY_TOKEN en el servidor.', 500);

  const token = request.headers.get('authorization')?.replace('Bearer ', '');
  if (!token) return error('Debe iniciar sesión.', 401);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data } = await admin.auth.getUser(token);
  if (!data.user) return error('Sesión no válida.', 401);

  const { data: perfil } = await admin.from('Usuario').select('rol, activo, permisos').eq('id', data.user.id).single();
  const puede = perfil?.activo && (perfil.rol === 'admin' || (perfil.permisos as any)?.comparar_precios === true);
  if (!puede) return error('No tienes permiso para comparar precios.', 403);
  return null;
}

async function apifyFetch(ruta: string, init?: RequestInit) {
  const respuesta = await fetch(`https://api.apify.com/v2${ruta}`, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.APIFY_TOKEN}`, 'Content-Type': 'application/json', ...init?.headers },
    cache: 'no-store',
  });
  if (!respuesta.ok) throw new Error(`Apify respondió ${respuesta.status}`);
  return respuesta.json();
}

const numero = (valor: unknown): number | null => {
  const n = Number(valor);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};

function normalizar(tienda: Tienda, fila: any) {
  if (!fila || fila.error || !fila.name) return null;
  const precio = numero(fila.price);
  if (!precio) return null;
  const url = typeof fila.url === 'string' ? (fila.url.startsWith('/') ? ACTORES[tienda].sitio + fila.url : fila.url) : null;
  return {
    nombre: String(fila.name),
    marca: fila.brand ? String(fila.brand) : null,
    url: url && /^https?:\/\//.test(url) ? url : null,
    imagen: typeof fila.image === 'string' && /^https?:\/\//.test(fila.image) ? fila.image : null,
    precio_oferta: precio,
    // Se guarda el precio normal (sin oferta): el de lista si existe.
    precio_normal: numero(fila.listPrice) ?? numero(fila.wasPrice) ?? precio,
    disponible: fila.inStock ?? (fila.availability ? /in_?stock/i.test(String(fila.availability)) : null),
  };
}

// Inicia la búsqueda en Líder y Jumbo (tarda; el resultado se pide después).
export async function POST(request: NextRequest) {
  const fallo = await autorizar(request);
  if (fallo) return fallo;

  const body = await request.json().catch(() => ({}));
  const texto = String(body.busqueda ?? '').trim().slice(0, 80);
  if (texto.length < 3) return error('Escriba al menos 3 letras para buscar.');

  try {
    const entrada = JSON.stringify({ searchTerms: [texto], maxItemsPerTerm: RESULTADOS_POR_TIENDA, maxItems: RESULTADOS_POR_TIENDA });
    const [lider, jumbo] = await Promise.all(
      (Object.keys(ACTORES) as Tienda[]).map(t =>
        apifyFetch(`/acts/${ACTORES[t].actor}/runs?maxTotalChargeUsd=${TOPE_GASTO_USD}`, { method: 'POST', body: entrada })
      )
    );
    return NextResponse.json({ ok: true, corridas: { lider: lider.data.id, jumbo: jumbo.data.id } });
  } catch (err: any) {
    return error(err?.message || 'No se pudo iniciar la búsqueda.', 502);
  }
}

// Consulta el avance y, cuando termina, entrega los resultados de cada tienda.
export async function GET(request: NextRequest) {
  const fallo = await autorizar(request);
  if (fallo) return fallo;

  const resultado: Record<string, { estado: 'buscando' | 'listo' | 'error'; productos: ReturnType<typeof normalizar>[] }> = {};
  try {
    for (const tienda of Object.keys(ACTORES) as Tienda[]) {
      const id = request.nextUrl.searchParams.get(tienda) ?? '';
      if (!/^[A-Za-z0-9]{10,30}$/.test(id)) return error('Búsqueda no válida.');

      const corrida = (await apifyFetch(`/actor-runs/${id}`)).data;
      if (['READY', 'RUNNING'].includes(corrida.status)) {
        resultado[tienda] = { estado: 'buscando', productos: [] };
      } else if (corrida.status === 'SUCCEEDED') {
        const filas = await apifyFetch(`/datasets/${corrida.defaultDatasetId}/items?clean=1&limit=${RESULTADOS_POR_TIENDA}`);
        resultado[tienda] = { estado: 'listo', productos: filas.map((f: any) => normalizar(tienda, f)).filter(Boolean) };
      } else {
        resultado[tienda] = { estado: 'error', productos: [] };
      }
    }
    return NextResponse.json({ ok: true, resultado });
  } catch (err: any) {
    return error(err?.message || 'No se pudo consultar la búsqueda.', 502);
  }
}
