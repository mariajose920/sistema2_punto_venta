"use client";

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';

type CachedRoleEntry = {
  uid: string;
  role: string;
};

const CACHED_ROLE_KEY = 'pos_cached_role_entry';

const getCachedRoleEntry = () => {
  if (typeof window === 'undefined') return null;

  try {
    const raw = localStorage.getItem(CACHED_ROLE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as CachedRoleEntry;
  } catch {
    return null;
  }
};

const saveCachedRoleEntry = (uid: string, role: string) => {
  if (typeof window === 'undefined') return;
  localStorage.setItem(CACHED_ROLE_KEY, JSON.stringify({ uid, role }));
};

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [selectedRole, setSelectedRole] = useState<'admin' | 'cajera'>('cajera');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const { user, role, loading: authLoading } = useAuth();

  useEffect(() => {
    if (user && role) {
      router.push(role === 'admin' ? '/admin' : '/cajera');
    }
  }, [user, role, router]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const params = new URLSearchParams(window.location.search);
    if (params.get('error') === 'no_role') {
      setTimeout(() => {
        setError('⚠️ Acceso restringido: Tu cuenta es válida, pero no tienes un perfil operativo asignado. Contacta al administrador para que te asigne un rol.');
      }, 0);
    }
  }, []);

  // Si comprobar la sesión tarda más de 5 segundos, se avisa; el formulario ya está disponible.
  const [sesionLenta, setSesionLenta] = useState(false);
  useEffect(() => {
    if (!authLoading) return;
    const aviso = setTimeout(() => setSesionLenta(true), 5000);
    return () => clearTimeout(aviso);
  }, [authLoading]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const loginStart = performance.now();
    const attemptId = `log-${Math.random().toString(36).substring(2, 9)}`;

    if (process.env.NODE_ENV !== 'production') {
      console.log(`[PERF][LOGIN] Inicia intento ${attemptId}`);
    }

    let loginSuccess = false;

    try {
      const cleanEmail = email.trim().toLowerCase();
      const cleanPassword = password.trim();

      const authStart = performance.now();
      
      const authPromise = supabase.auth.signInWithPassword({
        email: cleanEmail,
        password: cleanPassword,
      });

      const timeoutPromise = new Promise<{ data: any; error: any }>((_, reject) =>
        setTimeout(() => reject(new Error('TIMEOUT_ERROR')), 8000)
      );

      const { data: authData, error: authError } = await Promise.race([authPromise, timeoutPromise]);
      
      const authElapsed = performance.now() - authStart;
      
      if (process.env.NODE_ENV !== 'production') {
        console.log(`[PERF][AUTH] signInWithPassword completado. Intento: ${attemptId}`, {
          ms: Number(authElapsed.toFixed(2)),
          hasError: Boolean(authError),
          errorMessage: authError?.message ?? null,
          userId: authData?.user?.id ?? null,
        });
      }

      if (authError) {
        const isNetwork =
          authError.message === 'Failed to fetch' ||
          authError.message === 'NetworkError' ||
          authError.message?.toLowerCase().includes('network') ||
          authError.message?.toLowerCase().includes('fetch') ||
          authError.message?.toLowerCase().includes('could not connect');

        if (isNetwork) {
          throw new Error('NETWORK_ERROR');
        }

        throw new Error('CREDENTIAL_ERROR');
      }

      if (!authData?.user?.id) {
        throw new Error('USER_DATA_ERROR');
      }

      let actualRole = authData.user.user_metadata?.rol;

      if (!actualRole) {
        console.log(`\n\n=== DIAGNÓSTICO DE LOGIN START ===`);
        console.log(`[AUTH] User ID: ${authData.user.id}`);
        console.log(`[AUTH] Email: ${authData.user.email}`);
        
        // 1. Consulta por ID sin .single()
        let { data: idData, error: idError, status: idStatus, statusText: idStatusText } = await (supabase.from('Usuario') as any)
          .select('*')
          .eq('id', authData.user.id);
          
        console.log(`[QUERY_ID] Status: ${idStatus} ${idStatusText}`);
        console.log(`[QUERY_ID] Error:`, idError);
        console.log(`[QUERY_ID] Filas encontradas: ${idData ? idData.length : 0}`);
        console.log(`[QUERY_ID] Data devuelta:`, idData);

        let userProfile = idData && idData.length > 0 ? idData[0] : null;

        // 2. Si falla por ID, buscamos por Email sin .single()
        if (!userProfile && authData.user.email) {
          console.log(`[INFO] Intentando rescate por EMAIL...`);
          const { data: emailData, error: emailError, status: emailStatus, statusText: emailStatusText } = await (supabase.from('Usuario') as any)
            .select('*')
            .eq('email', authData.user.email);
            
          console.log(`[QUERY_EMAIL] Status: ${emailStatus} ${emailStatusText}`);
          console.log(`[QUERY_EMAIL] Error:`, emailError);
          console.log(`[QUERY_EMAIL] Filas encontradas: ${emailData ? emailData.length : 0}`);
          console.log(`[QUERY_EMAIL] Data devuelta:`, emailData);
          
          if (emailData && emailData.length > 0) {
            userProfile = emailData[0];
          }
        }
          
        if (userProfile && userProfile.rol) {
          actualRole = userProfile.rol;
          console.log(`[EXITO] Rol final obtenido: ${actualRole}`);
        } else {
          console.warn(`[FALLO] No se encontró perfil válido ni por ID ni por Email.`);
        }
        console.log(`=== DIAGNÓSTICO DE LOGIN END ===\n\n`);
      }

      if (actualRole && actualRole !== selectedRole) {
        await supabase.auth.signOut();
        throw new Error('ROLE_MISMATCH');
      }

      loginSuccess = true;
    } catch (err: any) {
      const errMsg = err?.message ?? 'unknown';
      
      if (process.env.NODE_ENV !== 'production') {
        console.log(`[PERF][LOGIN] Error en intento ${attemptId}`, {
          ms: Number((performance.now() - loginStart).toFixed(2)),
          message: errMsg,
        });
      }

      if (errMsg === 'TIMEOUT_ERROR') {
        setError('El inicio de sesión está tardando demasiado (Timeout). Revisa tu conexión a internet e intenta de nuevo.');
      } else if (errMsg === 'NETWORK_ERROR') {
        setError('No se pudo conectar con el servidor de autenticación. Verifica tu conexión a internet.');
      } else if (errMsg === 'CREDENTIAL_ERROR') {
        setError('Acceso denegado: Credenciales inválidas. Revisa tu correo y contraseña.');
      } else if (errMsg === 'USER_DATA_ERROR') {
        setError('Error: No se pudo recuperar el usuario autenticado. Intente nuevamente.');
      } else if (errMsg === 'ROLE_MISMATCH') {
        setError(`Acceso denegado: Tu cuenta no tiene permisos de ${selectedRole === 'admin' ? 'Administrador' : 'Cajero'}. Verifica el rol seleccionado.`);
      } else {
        setError('Error crítico en el proceso de autenticación. Intente nuevamente.');
      }
    } finally {
      if (!loginSuccess) {
        setLoading(false);
      }
    }
  };

  if (user && role) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-gray-50 dark:bg-gray-950">
        <div className="animate-spin rounded-full h-12 w-12 border-4 border-blue-600 border-t-transparent"></div>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100 dark:from-gray-950 dark:to-gray-900 px-3 sm:px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:pt-8 sm:pb-8">
      <div className="w-full max-w-md min-w-0">
        <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl p-5 min-[360px]:p-6 sm:p-8">
          <div className="text-center mb-6 sm:mb-8">
            <div className="w-16 h-16 sm:w-20 sm:h-20 bg-gradient-to-br from-blue-600 to-blue-700 rounded-2xl flex items-center justify-center text-white font-black text-2xl sm:text-3xl mx-auto mb-4 shadow-lg">
              B
            </div>
            <h1 className="text-2xl sm:text-3xl font-black text-gray-900 dark:text-white">
              Balague <span className="text-blue-600">Group</span>
            </h1>
            <p className="text-sm sm:text-base text-gray-500 dark:text-gray-400 mt-2">
              Sistema de Punto de Venta
            </p>
          </div>

          {authLoading && (
            <p role="status" className="mb-4 text-center text-xs font-semibold text-gray-500 dark:text-gray-400">
              {sesionLenta
                ? 'La conexión está lenta. Puedes ingresar con tu correo y contraseña.'
                : 'Comprobando si ya tienes una sesión abierta…'}
            </p>
          )}

          {error && (
            <div className="bg-red-50 dark:bg-red-900/20 border-l-4 border-red-500 p-3 sm:p-4 mb-6 rounded" role="alert">
              <p className="text-sm text-red-700 dark:text-red-400 leading-relaxed break-words">{error}</p>
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-4 sm:space-y-6">
            <div>
              <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2 sm:mb-3">
                Selecciona tu Rol
              </label>
              <div className="grid grid-cols-2 gap-2 sm:gap-3">
                <button
                  type="button"
                  onClick={() => setSelectedRole('cajera')}
                  disabled={loading}
                  className={`min-h-[48px] py-2 sm:py-2.5 px-2 sm:px-4 rounded-xl font-semibold sm:font-bold border-2 transition-all duration-200 flex items-center justify-center gap-1.5 sm:gap-2 text-sm min-w-0 overflow-hidden ${
                    selectedRole === 'cajera'
                      ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400 dark:border-blue-500'
                      : 'border-gray-200 bg-white text-gray-500 hover:border-gray-300 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400'
                  }`}
                >
                  <span className="shrink-0">🛒</span>
                  <span className="truncate">Cajero</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedRole('admin')}
                  disabled={loading}
                  className={`min-h-[48px] py-2 sm:py-2.5 px-2 sm:px-4 rounded-xl font-semibold sm:font-bold border-2 transition-all duration-200 flex items-center justify-center gap-1.5 sm:gap-2 text-sm min-w-0 overflow-hidden ${
                    selectedRole === 'admin'
                      ? 'border-purple-600 bg-purple-50 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400 dark:border-purple-500'
                      : 'border-gray-200 bg-white text-gray-500 hover:border-gray-300 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400'
                  }`}
                >
                  <span className="shrink-0">⚙️</span>
                  <span className="truncate">Admin</span>
                </button>
              </div>
            </div>

            <div>
              <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2" htmlFor="email">
                Correo Electrónico
              </label>
              <input
                id="email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 sm:px-4 py-2.5 sm:py-3 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent bg-gray-50 dark:bg-gray-700 dark:text-white text-sm sm:text-base transition-all"
                placeholder="admin@empresa.com"
                required
                disabled={loading}
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2" htmlFor="password">
                Contraseña
              </label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 sm:px-4 py-2.5 sm:py-3 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent bg-gray-50 dark:bg-gray-700 dark:text-white text-sm sm:text-base transition-all"
                placeholder="••••••••"
                required
                disabled={loading}
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className={`w-full min-h-[48px] py-2.5 sm:py-3 px-4 rounded-lg text-white font-bold transition-all duration-200 shadow-md text-base
                ${loading
                  ? 'bg-blue-400 cursor-not-allowed'
                  : 'bg-blue-600 hover:bg-blue-700 hover:shadow-lg active:scale-95'
                }`}
            >
              {loading ? (
                <span className="flex items-center justify-center gap-2">
                  <svg className="animate-spin h-4 w-4 sm:h-5 sm:w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                  Ingresando...
                </span>
              ) : (
                'Entrar al Sistema'
              )}
            </button>
          </form>

          <div className="mt-6 sm:mt-8">
            <div className="relative mb-6 sm:mb-8">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-gray-200 dark:border-gray-700"></div>
              </div>
              <div className="relative flex justify-center">
                <span className="px-3 sm:px-4 bg-white dark:bg-gray-800 text-xs sm:text-sm text-gray-500 dark:text-gray-400 font-medium">Para Clientes</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => router.push('/catalogo')}
              disabled={loading}
              className="w-full min-h-[48px] flex items-center justify-center gap-1.5 sm:gap-2 py-2.5 sm:py-3 px-3 sm:px-4 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-400 font-bold hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-all duration-200 border border-emerald-200 dark:border-emerald-800 shadow-sm text-sm sm:text-base active:scale-95 disabled:opacity-50 min-w-0"
            >
              <span className="text-base sm:text-xl shrink-0">🛍️</span>
              <span className="truncate">Ver Catálogo Público</span>
            </button>
            <p className="mt-2 text-xs text-gray-500 dark:text-gray-400 text-center">Sin requerir inicio de sesión</p>
          </div>
        </div>

        <div className="hidden sm:block text-center mt-6 text-xs text-gray-500 dark:text-gray-400">
          <p>© 2024 Balague Group. Todos los derechos reservados.</p>
        </div>
      </div>
    </div>
  );
}
