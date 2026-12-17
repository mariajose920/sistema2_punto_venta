"use client";

import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';

export default function LogoutButton() {
  const router = useRouter();

  const handleLogout = async () => {
    await supabase.auth.signOut();
    router.push('/login');
  };

  return (
    <button
      onClick={handleLogout}
      type="button"
      className="w-full min-h-11 flex items-center gap-3 px-4 py-2.5 rounded-xl text-gray-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 transition-all text-sm font-bold group"
    >
      <span className="shrink-0 group-hover:rotate-12 transition-transform">🚪</span>
      Cerrar Sesión
    </button>
  );
}
