import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { PERMISOS, esAdminPrincipal, type Permisos } from '@/lib/permisos';

export const dynamic = 'force-dynamic';

const error = (message: string, status = 400) => NextResponse.json({ ok: false, message }, { status });

// Usa la clave de servicio (solo en el servidor) y exige una administradora activa.
async function autorizar(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return { fallo: error('Falta configurar SUPABASE_SERVICE_ROLE_KEY en el servidor.', 500) };

  const token = request.headers.get('authorization')?.replace('Bearer ', '');
  if (!token) return { fallo: error('Debe iniciar sesión.', 401) };

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data } = await admin.auth.getUser(token);
  if (!data.user) return { fallo: error('Sesión no válida.', 401) };

  const { data: perfil } = await admin.from('Usuario').select('rol, activo').eq('id', data.user.id).single();
  if (perfil?.rol !== 'admin' || !perfil.activo) return { fallo: error('Solo la administradora puede gestionar cuentas.', 403) };

  return { admin, yo: data.user.id };
}

// Siempre debe quedar al menos una administradora activa.
const MENSAJE_ULTIMA = 'Debe quedar al menos una administradora activa. Primero deje a otra persona como administradora.';
async function quedaOtraAdmin(admin: any, id: string) {
  const { count } = await admin.from('Usuario').select('id', { count: 'exact', head: true })
    .eq('rol', 'admin').eq('activo', true).neq('id', id);
  return (count ?? 0) > 0;
}
const MENSAJE_PRINCIPAL = 'Esta es la cuenta de administradora principal: no se le puede cambiar el tipo, bloquear ni eliminar.';
async function esPrincipal(admin: any, id: string) {
  const { data } = await admin.from('Usuario').select('email').eq('id', id).single();
  return esAdminPrincipal(data?.email);
}
async function esAdminActiva(admin: any, id: string) {
  const { data } = await admin.from('Usuario').select('rol, activo').eq('id', id).single();
  return data?.rol === 'admin' && data?.activo === true;
}

function limpiarPermisos(entrada: unknown): Permisos {
  const origen = (entrada ?? {}) as Record<string, unknown>;
  return Object.fromEntries(PERMISOS.map(p => [p.key, origen[p.key] === true]));
}

function leerPerfil(body: any) {
  return {
    email: String(body.email ?? '').trim().toLowerCase(),
    password: String(body.password ?? ''),
    perfil: {
      nombre: String(body.nombre ?? '').trim(),
      apellido: String(body.apellido ?? '').trim(),
      rol: body.rol === 'admin' ? 'admin' : 'cajera',
      activo: body.activo !== false,
      permisos: limpiarPermisos(body.permisos),
    },
  };
}

export async function POST(request: NextRequest) {
  const { admin, fallo } = await autorizar(request);
  if (!admin) return fallo;

  const { email, password, perfil } = leerPerfil(await request.json().catch(() => ({})));
  if (!email || password.length < 8) return error('Escriba un correo y una contraseña de al menos 8 caracteres.');

  const { data, error: authError } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (authError || !data.user) return error(authError?.message || 'No se pudo crear la cuenta.');

  const { error: dbError } = await admin.from('Usuario').upsert({ id: data.user.id, email, ...perfil });
  if (dbError) {
    await admin.auth.admin.deleteUser(data.user.id);
    return error(dbError.message);
  }
  return NextResponse.json({ ok: true });
}

export async function PATCH(request: NextRequest) {
  const { admin, yo, fallo } = await autorizar(request);
  if (!admin) return fallo;

  const body = await request.json().catch(() => ({}));
  const id = String(body.id ?? '');
  const { email, password, perfil } = leerPerfil(body);
  if (!id || !email) return error('Faltan datos de la cuenta.');
  if (password && password.length < 8) return error('La contraseña debe tener al menos 8 caracteres.');
  if (id === yo && (perfil.rol !== 'admin' || !perfil.activo)) return error('No puede quitarse a sí misma el acceso de administradora.');

  if ((perfil.rol !== 'admin' || !perfil.activo) && (await esPrincipal(admin, id))) return error(MENSAJE_PRINCIPAL, 409);
  if ((perfil.rol !== 'admin' || !perfil.activo) && (await esAdminActiva(admin, id)) && !(await quedaOtraAdmin(admin, id))) {
    return error(MENSAJE_ULTIMA, 409);
  }

  const { error: authError } = await admin.auth.admin.updateUserById(id, {
    email,
    email_confirm: true,
    ...(password ? { password } : {}),
  });
  if (authError) return error(authError.message);

  const { error: dbError } = await admin.from('Usuario').update({ email, ...perfil }).eq('id', id);
  if (dbError) return error(dbError.message);
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest) {
  const { admin, yo, fallo } = await autorizar(request);
  if (!admin) return fallo;

  const id = request.nextUrl.searchParams.get('id');
  if (!id || id === yo) return error('No se puede eliminar esta cuenta.');

  if (await esPrincipal(admin, id)) return error(MENSAJE_PRINCIPAL, 409);
  if ((await esAdminActiva(admin, id)) && !(await quedaOtraAdmin(admin, id))) return error(MENSAJE_ULTIMA, 409);

  // Si tiene ventas u otros registros, la base lo impide: en ese caso se suspende.
  const { error: dbError } = await admin.from('Usuario').delete().eq('id', id);
  if (dbError) return error('Esta cuenta tiene registros. Use "Suspender" en vez de eliminar.', 409);

  const { error: authError } = await admin.auth.admin.deleteUser(id);
  if (authError) return error(authError.message);
  return NextResponse.json({ ok: true });
}
