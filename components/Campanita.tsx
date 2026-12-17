"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";

type Aviso = { id: string; titulo: string; cuerpo: string; url: string; created_at: string; tipo: string };

const CLAVE_PUBLICA = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

function aBytes(base64: string) {
  const relleno = "=".repeat((4 - (base64.length % 4)) % 4);
  const crudo = atob((base64 + relleno).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(crudo, (c) => c.charCodeAt(0));
}

function hace(fecha: string) {
  const min = Math.max(0, Math.round((Date.now() - new Date(fecha).getTime()) / 60000));
  if (min < 1) return "ahora";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? "ayer" : `hace ${d} días`;
}

/**
 * Campanita de avisos.
 * - "personal": dentro del sistema (administradoras y cajeras).
 * - "cliente": en el catálogo público (ofertas y productos nuevos).
 * Al tocarla se abre el panel de avisos; ahí se activan o desactivan los avisos del celular.
 * Activada, la campana se dibuja "sonando", con líneas a los lados.
 */
export default function Campanita({ variante }: { variante: "personal" | "cliente" }) {
  const router = useRouter();
  const [montado, setMontado] = useState(false);
  const [soportado, setSoportado] = useState(true);
  const [esIOS, setEsIOS] = useState(false);
  const [instalada, setInstalada] = useState(false);
  const [permiso, setPermiso] = useState<NotificationPermission>("default");
  const [activa, setActiva] = useState(false);
  const [trabajando, setTrabajando] = useState(false);
  const [sonando, setSonando] = useState(false);
  const [abierto, setAbierto] = useState(false);
  const [avisos, setAvisos] = useState<Aviso[]>([]);
  const [vistoHasta, setVistoHasta] = useState<number>(0);
  const [mensaje, setMensaje] = useState("");
  const usuarioRef = useRef<string | null>(null);

  const claveVisto = "avisos-visto-cliente";

  const tokenSesion = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    usuarioRef.current = data.session?.user?.id ?? null;
    return data.session?.access_token ?? null;
  }, []);

  const enviarSuscripcion = useCallback(
    async (sub: PushSubscription) => {
      const token = variante === "personal" ? await tokenSesion() : null;
      await fetch("/api/push/suscribir", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ subscription: sub.toJSON() }),
      });
    },
    [variante, tokenSesion]
  );

  // Estado inicial: ¿este celular admite avisos? ¿ya están activados?
  useEffect(() => {
    setMontado(true);
    const ua = navigator.userAgent;
    const ios = /iPad|iPhone|iPod/.test(ua) || (ua.includes("Mac") && navigator.maxTouchPoints > 1);
    setEsIOS(ios);
    setInstalada(window.matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true);
    const ok = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    setSoportado(ok);
    if (!ok) return;
    setPermiso(Notification.permission);
    if (Notification.permission === "granted") {
      navigator.serviceWorker.ready
        .then((reg) => reg.pushManager.getSubscription())
        .then((sub) => {
          if (sub) {
            setActiva(true);
            void enviarSuscripcion(sub); // renueva a quién pertenece este celular
          }
        })
        .catch(() => {});
    }
    if (variante === "cliente") setVistoHasta(Number(localStorage.getItem(claveVisto) || 0));
  }, [variante, enviarSuscripcion]);

  const cargar = useCallback(async () => {
    let consulta = (supabase as any)
      .from("Aviso")
      .select("id, titulo, cuerpo, url, created_at, tipo")
      .order("created_at", { ascending: false })
      .limit(30);
    if (variante === "cliente") consulta = consulta.eq("audiencia", "cliente");
    const { data } = await consulta;
    setAvisos((data as Aviso[]) ?? []);
    if (variante === "personal") {
      await tokenSesion();
      if (usuarioRef.current) {
        const { data: lectura } = await (supabase as any)
          .from("AvisoLectura")
          .select("visto_hasta")
          .eq("usuario_id", usuarioRef.current)
          .maybeSingle();
        setVistoHasta(lectura?.visto_hasta ? new Date(lectura.visto_hasta).getTime() : 0);
      }
    }
  }, [variante, tokenSesion]);

  // Revisa avisos al entrar y cada minuto mientras la pantalla está visible.
  useEffect(() => {
    if (!montado) return;
    void cargar();
    const cada = setInterval(() => {
      if (document.visibilityState === "visible") void cargar();
    }, 60000);
    const alVolver = () => { if (document.visibilityState === "visible") void cargar(); };
    document.addEventListener("visibilitychange", alVolver);
    return () => { clearInterval(cada); document.removeEventListener("visibilitychange", alVolver); };
  }, [montado, cargar]);

  // Escape cierra el panel
  useEffect(() => {
    if (!abierto) return;
    const tecla = (e: KeyboardEvent) => { if (e.key === "Escape") setAbierto(false); };
    window.addEventListener("keydown", tecla);
    return () => window.removeEventListener("keydown", tecla);
  }, [abierto]);

  const noLeidos = avisos.filter((a) => new Date(a.created_at).getTime() > vistoHasta).length;

  const marcarLeidos = async () => {
    const ahora = Date.now();
    setVistoHasta(ahora);
    if (variante === "cliente") {
      localStorage.setItem(claveVisto, String(ahora));
    } else if (usuarioRef.current) {
      await (supabase as any)
        .from("AvisoLectura")
        .upsert({ usuario_id: usuarioRef.current, visto_hasta: new Date(ahora).toISOString() }, { onConflict: "usuario_id" });
    }
  };

  const alternarPanel = () => {
    const abrir = !abierto;
    setAbierto(abrir);
    setMensaje("");
    if (abrir) {
      void cargar();
      void marcarLeidos();
    }
  };

  const activar = async () => {
    setMensaje("");
    if (!CLAVE_PUBLICA) { setMensaje("Los avisos todavía no están listos en el servidor."); return; }
    setTrabajando(true);
    try {
      const resultado = await Notification.requestPermission();
      setPermiso(resultado);
      if (resultado !== "granted") {
        setMensaje("No diste permiso. Puedes activarlo después en los ajustes del navegador.");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ||
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: aBytes(CLAVE_PUBLICA) }));
      await enviarSuscripcion(sub);
      setActiva(true);
      setSonando(true);
      setTimeout(() => setSonando(false), 3200);
    } catch {
      setMensaje("No se pudieron activar los avisos. Intenta de nuevo.");
    } finally {
      setTrabajando(false);
    }
  };

  const desactivar = async () => {
    setMensaje("");
    setTrabajando(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await fetch("/api/push/suscribir", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setActiva(false);
    } catch {
      setMensaje("No se pudieron desactivar los avisos. Intenta de nuevo.");
    } finally {
      setTrabajando(false);
    }
  };

  const abrirAviso = (a: Aviso) => {
    setAbierto(false);
    if (variante === "personal") router.push(a.url || "/");
  };

  const necesitaInstalar = esIOS && !instalada;
  const color = activa ? "text-blue-600" : "text-gray-400 hover:text-blue-600";

  return (
    <>
      <button
        type="button"
        onClick={alternarPanel}
        aria-label={noLeidos > 0 ? `Notificaciones: ${noLeidos} sin leer` : "Notificaciones"}
        aria-expanded={abierto}
        className={`relative w-11 h-11 shrink-0 flex items-center justify-center transition-colors touch-manipulation ${color}`}
      >
        <svg viewBox="-3 0 30 24" className="w-7 h-7" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <g className={sonando ? "campanita-balanceo" : undefined}>
            <path d="M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0118 9.75V9A6 6 0 006 9v.75a8.967 8.967 0 01-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0" />
          </g>
          {activa && (
            <g className={sonando ? "campanita-onda" : undefined}>
              <path d="M1.6 7.2c-.8 1-1.2 2.1-1.2 3.3" />
              <path d="M-.9 5.6c-1.2 1.5-1.8 3.2-1.8 5" />
              <path d="M22.4 7.2c.8 1 1.2 2.1 1.2 3.3" />
              <path d="M24.9 5.6c1.2 1.5 1.8 3.2 1.8 5" />
            </g>
          )}
        </svg>
        {noLeidos > 0 && (
          <span className="absolute top-0.5 right-0 min-w-[1.125rem] h-[1.125rem] px-1 rounded-full bg-red-500 text-white text-[10px] font-black leading-[1.125rem] text-center">
            {noLeidos > 9 ? "9+" : noLeidos}
          </span>
        )}
      </button>

      {abierto && montado &&
        createPortal(
          <>
            <button type="button" aria-label="Cerrar avisos" className="fixed inset-0 z-[1100] cursor-default bg-black/10" onClick={() => setAbierto(false)} />
            <div
              role="dialog"
              aria-label="Avisos"
              className="fixed z-[1101] left-3 right-3 top-[calc(4.25rem+env(safe-area-inset-top,0px))] sm:left-auto sm:right-6 sm:w-96 max-h-[min(75dvh,36rem)] flex flex-col rounded-2xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-2xl overflow-hidden"
            >
              <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-gray-100 dark:border-gray-700">
                <h2 className="text-lg font-black text-gray-900 dark:text-white">Avisos</h2>
                <button type="button" onClick={() => setAbierto(false)} aria-label="Cerrar" className="w-11 h-11 flex items-center justify-center text-gray-500 hover:text-gray-800 text-xl">✕</button>
              </div>

              <div className="px-4 py-3 border-b border-gray-100 dark:border-gray-700 space-y-2">
                {!soportado ? (
                  <p className="text-sm text-gray-600 dark:text-gray-300">Este navegador no permite recibir avisos en el dispositivo. Igual puedes verlos aquí.</p>
                ) : necesitaInstalar ? (
                  <p className="text-sm text-gray-600 dark:text-gray-300">En iPhone, primero instala la app: toca Compartir y luego «Añadir a pantalla de inicio». Después ábrela desde allí y activa los avisos.</p>
                ) : permiso === "denied" ? (
                  <p className="text-sm text-gray-600 dark:text-gray-300">Los avisos están bloqueados en este navegador. Para recibirlos, permite las notificaciones de este sitio en los ajustes.</p>
                ) : (
                  <>
                    <p className="text-sm text-gray-600 dark:text-gray-300">
                      {variante === "cliente"
                        ? "Te avisamos de ofertas y productos nuevos, pocas veces."
                        : "Te avisamos solo de lo importante, pocas veces al día."}
                    </p>
                    <button
                      type="button"
                      onClick={activa ? desactivar : activar}
                      disabled={trabajando}
                      className={`w-full min-h-[48px] px-4 rounded-xl text-sm font-black transition-colors disabled:opacity-60 ${activa ? "bg-gray-100 text-gray-700 hover:bg-gray-200" : "bg-blue-600 text-white hover:bg-blue-700"}`}
                    >
                      {trabajando ? "Un momento…" : activa ? "Desactivar avisos en este dispositivo" : "Activar avisos en este dispositivo"}
                    </button>
                  </>
                )}
                {activa && !trabajando && <p className="text-xs font-bold text-emerald-700">✓ Avisos activados en este dispositivo.</p>}
                {mensaje && <p role="alert" className="text-xs font-bold text-red-600 break-words">{mensaje}</p>}
              </div>

              <ul className="flex-1 overflow-y-auto overscroll-contain divide-y divide-gray-100 dark:divide-gray-700">
                {avisos.length === 0 ? (
                  <li className="px-4 py-8 text-center text-sm text-gray-500">Todavía no hay avisos.</li>
                ) : (
                  avisos.map((a) => (
                    <li key={a.id}>
                      <button
                        type="button"
                        onClick={() => abrirAviso(a)}
                        className="w-full text-left px-4 py-3 min-h-[56px] hover:bg-gray-50 dark:hover:bg-gray-700/40 flex flex-col gap-0.5"
                      >
                        <span className="text-sm font-black text-gray-900 dark:text-white break-words">{a.titulo}</span>
                        <span className="text-sm text-gray-600 dark:text-gray-300 break-words">{a.cuerpo}</span>
                        <span className="text-xs text-gray-400">{hace(a.created_at)}</span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            </div>
          </>,
          document.body
        )}
    </>
  );
}
