import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import * as webpush from 'web-push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const error = (message: string, status = 400) => NextResponse.json({ ok: false, message }, { status });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Lo llama la base de datos cuando se crea un aviso. Solo manda avisos que existen y que
// todavía no se enviaron, así que repetir la llamada no manda nada dos veces.
export async function POST(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const publica = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privada = process.env.VAPID_PRIVATE_KEY;
  if (!url || !serviceKey || !publica || !privada) return error('Falta configurar los avisos en el servidor.', 500);

  let avisoId = '';
  try { avisoId = String((await request.json())?.aviso_id ?? ''); } catch { return error('Datos no válidos.'); }
  if (!UUID.test(avisoId)) return error('Aviso no válido.');

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  // Se "reclama" el aviso: solo el primero que llega lo manda.
  const { data: aviso } = await admin
    .from('Aviso')
    .update({ enviado_at: new Date().toISOString() })
    .eq('id', avisoId)
    .is('enviado_at', null)
    .select('id, audiencia, usuario_id, permisos_alguno, origen_id, titulo, cuerpo, url, tipo')
    .maybeSingle();
  if (!aviso) return NextResponse.json({ ok: true, enviados: 0 });

  const { data: subs } = await admin.from('PushSuscripcion').select('endpoint, p256dh, auth, tipo, usuario_id');
  let destinos = subs ?? [];

  if (aviso.audiencia === 'cliente') {
    destinos = destinos.filter(s => s.tipo === 'cliente');
  } else {
    const { data: usuarios } = await admin.from('Usuario').select('id, rol, activo, permisos');
    const mapa = new Map((usuarios ?? []).map((u: any) => [u.id, u]));
    destinos = destinos.filter(s => {
      if (s.tipo !== 'staff' || !s.usuario_id || s.usuario_id === aviso.origen_id) return false;
      const u: any = mapa.get(s.usuario_id);
      if (!u || !u.activo) return false;
      const esAdmin = u.rol === 'admin';
      if (aviso.audiencia === 'usuario') return s.usuario_id === aviso.usuario_id;
      if (aviso.audiencia === 'admin') return esAdmin;
      // staff: administradoras siempre; cajeras solo con alguno de los permisos pedidos
      if (esAdmin || !aviso.permisos_alguno?.length) return true;
      return aviso.permisos_alguno.some((p: string) => u.permisos?.[p] === true);
    });
  }

  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'https://sistema2-punto-venta.vercel.app', publica, privada);
  const carga = JSON.stringify({ titulo: aviso.titulo, cuerpo: aviso.cuerpo, url: aviso.url, tag: aviso.tipo, id: aviso.id });

  let enviados = 0;
  const caducados: string[] = [];
  await Promise.all(destinos.map(async s => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, carga, { TTL: 60 * 60 * 12 });
      enviados++;
    } catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) caducados.push(s.endpoint);
    }
  }));
  if (caducados.length) await admin.from('PushSuscripcion').delete().in('endpoint', caducados);

  return NextResponse.json({ ok: true, enviados });
}
