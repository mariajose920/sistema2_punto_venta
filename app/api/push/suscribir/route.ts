import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const error = (message: string, status = 400) => NextResponse.json({ ok: false, message }, { status });

function clienteServidor() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

// Guarda o actualiza el celular que quiere recibir avisos.
// - Personal (cuenta): con la sesión iniciada. - Cliente del catálogo: sin sesión.
export async function POST(request: NextRequest) {
  const admin = clienteServidor();
  if (!admin) return error('Falta configurar el servidor.', 500);

  let body: any;
  try { body = await request.json(); } catch { return error('Datos no válidos.'); }
  const sub = body?.subscription;
  const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : '';
  const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh : '';
  const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth : '';
  if (!endpoint.startsWith('https://') || endpoint.length > 1000 || !p256dh || !auth) return error('Suscripción no válida.');

  let tipo: 'staff' | 'cliente' = 'cliente';
  let usuarioId: string | null = null;
  const token = request.headers.get('authorization')?.replace('Bearer ', '');
  if (token) {
    const { data } = await admin.auth.getUser(token);
    if (data.user) {
      const { data: perfil } = await admin.from('Usuario').select('activo').eq('id', data.user.id).single();
      if (perfil?.activo) { tipo = 'staff'; usuarioId = data.user.id; }
    }
  }

  const { error: dbError } = await admin
    .from('PushSuscripcion')
    .upsert({ endpoint, p256dh, auth, tipo, usuario_id: usuarioId }, { onConflict: 'endpoint' });
  if (dbError) return error('No se pudo guardar.', 500);
  return NextResponse.json({ ok: true, tipo });
}

// Deja de mandar avisos a ese celular.
export async function DELETE(request: NextRequest) {
  const admin = clienteServidor();
  if (!admin) return error('Falta configurar el servidor.', 500);
  let body: any;
  try { body = await request.json(); } catch { return error('Datos no válidos.'); }
  const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : '';
  if (!endpoint) return error('Falta el celular a quitar.');
  await admin.from('PushSuscripcion').delete().eq('endpoint', endpoint);
  return NextResponse.json({ ok: true });
}
