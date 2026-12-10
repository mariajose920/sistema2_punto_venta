"use client";

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { PERMISOS_POR_DEFECTO, type Permiso, type Permisos } from '@/lib/permisos';

export function usePermisos() {
  const { user, role } = useAuth();
  const [cargado, setCargado] = useState<{ id: string; permisos: Permisos } | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    let activo = true;
    (supabase as any)
      .from('Usuario')
      .select('permisos')
      .eq('id', user.id)
      .single()
      .then(({ data }: { data: { permisos?: Permisos } | null }) => {
        if (activo) setCargado({ id: user.id, permisos: data?.permisos ?? PERMISOS_POR_DEFECTO });
      });
    return () => { activo = false; };
  }, [user?.id]);

  const listo = role === 'admin' || (!!user && cargado?.id === user.id);

  const puede = useCallback(
    (permiso: Permiso) => role === 'admin' || cargado?.permisos[permiso] === true,
    [role, cargado]
  );

  return { puede, listo };
}
