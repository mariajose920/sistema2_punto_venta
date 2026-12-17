"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname } from "next/navigation";

const DISMISS_KEY = "pwa-install-dismissed-at";
const DISMISS_DAYS = 14;

function estaInstalada(): boolean {
  if (typeof window === "undefined") return false;
  const standaloneIOS = (navigator as any).standalone === true;
  const standaloneCSS =
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches;
  return standaloneIOS || standaloneCSS;
}

function esIOS(): boolean {
  const ua = navigator.userAgent;
  const clasico = /iPad|iPhone|iPod/.test(ua) && !(window as any).MSStream;
  // iPadOS 13+ se identifica como Mac pero tiene pantalla táctil
  const iPadOS = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  return clasico || iPadOS;
}

function IconoCompartir({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 3v12m0-12L8 7m4-4l4 4M6 11H5a2 2 0 00-2 2v6a2 2 0 002 2h14a2 2 0 002-2v-6a2 2 0 00-2-2h-1" />
    </svg>
  );
}

export default function PWAInstaller() {
  const pathname = usePathname();
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [showManualModal, setShowManualModal] = useState(false);
  // Empieza oculto para no parpadear hasta leer si la usuaria ya lo cerró
  const [bannerHidden, setBannerHidden] = useState(true);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .then((registration) => {
          registration.addEventListener("updatefound", () => {
            const newWorker = registration.installing;
            if (newWorker) {
              newWorker.addEventListener("statechange", () => {
                if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
                  if (typeof window !== "undefined" && "Notification" in window) {
                    Notification.requestPermission().then((permission) => {
                      if (permission === "granted") {
                        new Notification("Balague Group actualizado", {
                          body: "Una nueva versión está disponible. Recarga la página.",
                        });
                      }
                    });
                  }
                }
              });
            }
          });
        })
        .catch(() => {});
    }

    setIsInstalled(estaInstalada());
    setIsIOS(esIOS());

    // ¿La usuaria cerró el aviso hace poco?
    try {
      const guardado = Number(localStorage.getItem(DISMISS_KEY) || 0);
      const vencido = !guardado || Date.now() - guardado > DISMISS_DAYS * 24 * 60 * 60 * 1000;
      setBannerHidden(!vencido);
    } catch {
      setBannerHidden(false);
    }

    const handler = (e: any) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    const onInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
      setShowManualModal(false);
    };

    window.addEventListener("beforeinstallprompt", handler);
    window.addEventListener("appinstalled", onInstalled);

    const mq = window.matchMedia("(display-mode: standalone)");
    const onModeChange = () => setIsInstalled(estaInstalada());
    mq.addEventListener?.("change", onModeChange);

    return () => {
      window.removeEventListener("beforeinstallprompt", handler);
      window.removeEventListener("appinstalled", onInstalled);
      mq.removeEventListener?.("change", onModeChange);
    };
  }, []);

  // Cerrar el modal con la tecla Escape
  useEffect(() => {
    if (!showManualModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowManualModal(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showManualModal]);

  const recordarCierre = useCallback(() => {
    setBannerHidden(true);
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {}
  }, []);

  const handleInstall = async () => {
    if (!deferredPrompt) {
      setShowManualModal(true);
      return;
    }
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === "accepted") {
      setIsInstalled(true);
    } else {
      recordarCierre();
    }
    setDeferredPrompt(null);
  };

  // En el login no se muestra: en pantallas bajas taparía el botón de entrar.
  if (isInstalled || pathname === "/login") return null;

  const iosSteps = [
    { num: 1, text: "Toca el botón Compartir, el cuadrado con una flecha hacia arriba. Está en la barra de Safari (abajo en iPhone, arriba en iPad)." },
    { num: 2, text: 'Desliza hacia abajo y toca "Añadir a pantalla de inicio".' },
    { num: 3, text: 'Toca "Añadir" en la esquina superior derecha.' },
  ];

  const androidSteps = [
    { num: 1, text: "Toca los 3 puntos (⋮) en la esquina de Chrome." },
    { num: 2, text: 'Selecciona "Instalar aplicación" o "Añadir a pantalla de inicio".' },
    { num: 3, text: 'Confirma con "Instalar".' },
  ];

  const steps = isIOS ? iosSteps : androidSteps;
  const title = isIOS ? "Instalar en iPhone o iPad" : "Instalar aplicación";

  // Aviso grande: Android con evento de instalación, o iPhone/iPad (instrucciones)
  const mostrarAviso = !bannerHidden && (!!deferredPrompt || isIOS);

  // En móvil/tablet (< lg) hay barra inferior: los flotantes se colocan por encima de ella
  // En pantallas públicas (login y catálogo) no hay barra inferior y a la derecha están los botones de "Ver lista"/"Enviar Lista": va abajo a la izquierda.
  const publica = (pathname ?? "").startsWith("/catalogo");
  const bottomMovil = publica
    ? "bottom-[max(1rem,env(safe-area-inset-bottom))]"
    : "bottom-[calc(6.5rem+env(safe-area-inset-bottom,0px))] lg:bottom-6";
  const ladoBoton = publica ? "left-[max(0.75rem,env(safe-area-inset-left))]" : "right-[max(0.75rem,env(safe-area-inset-right))]";

  return (
    <>
      <button
        type="button"
        onClick={handleInstall}
        className={`fixed ${bottomMovil} ${ladoBoton} z-[35] w-12 h-12 bg-blue-600 hover:bg-blue-700 text-white rounded-full shadow-2xl shadow-blue-600/40 flex items-center justify-center transition-all active:scale-95 touch-manipulation`}
        aria-label="Instalar app"
        title="Instalar Balague Group"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
        </svg>
      </button>

      {mostrarAviso && (
        <div
          className={`fixed z-[35] left-[max(0.75rem,env(safe-area-inset-left))] right-[max(0.75rem,env(safe-area-inset-right))] ${publica ? "bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] md:left-6 md:right-auto" : "bottom-[calc(10rem+env(safe-area-inset-bottom,0px))] lg:bottom-24 md:left-auto md:right-6"} md:w-96 animate-in slide-in-from-bottom-4 duration-500`}
          role="region"
          aria-label="Instalar la app"
        >
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl border border-gray-200 dark:border-gray-700 p-3 sm:p-4 flex items-center gap-2 sm:gap-3">
            <div className="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center text-white font-black shrink-0">B</div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold text-gray-900 dark:text-white leading-tight break-words">Instala Balague Group</p>
              <p className="text-xs text-gray-500 dark:text-gray-400 font-medium leading-snug break-words">App en tu pantalla de inicio</p>
            </div>
            <button
              type="button"
              onClick={handleInstall}
              className="shrink-0 min-h-11 px-3 sm:px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-black rounded-xl uppercase tracking-wider transition-all active:scale-95 touch-manipulation"
            >
              {deferredPrompt ? "Instalar" : "Cómo"}
            </button>
            <button
              type="button"
              onClick={recordarCierre}
              className="shrink-0 w-11 h-11 flex items-center justify-center text-gray-400 hover:text-gray-600 transition-colors touch-manipulation"
              aria-label="Cerrar aviso"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {showManualModal && (
        <div
          className="fixed inset-0 z-[9999] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm"
          onClick={() => setShowManualModal(false)}
          role="dialog"
          aria-modal="true"
          aria-label={title}
        >
          <div
            className="bg-white dark:bg-gray-800 w-full sm:max-w-sm sm:mx-4 rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-6 shadow-2xl max-h-[85dvh] overflow-y-auto overscroll-contain animate-in slide-in-from-bottom-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 mb-5">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center text-white font-black shrink-0">B</div>
                <h3 className="text-lg font-black text-gray-900 dark:text-white leading-tight break-words min-w-0">{title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                className="shrink-0 w-11 h-11 flex items-center justify-center text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 touch-manipulation"
                aria-label="Cerrar"
              >
                ✕
              </button>
            </div>
            <div className="space-y-3">
              {steps.map((s) => (
                <div key={s.num} className="flex items-start gap-3">
                  <span className="w-7 h-7 bg-blue-100 dark:bg-blue-900/30 text-blue-600 rounded-full flex items-center justify-center text-xs font-black shrink-0">{s.num}</span>
                  <p className="text-sm text-gray-600 dark:text-gray-300 leading-snug min-w-0 break-words">{s.text}</p>
                </div>
              ))}
            </div>
            {isIOS && (
              <p className="mt-4 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400 leading-snug">
                <IconoCompartir className="w-5 h-5 shrink-0 text-blue-600" />
                <span className="min-w-0 break-words">Este es el botón Compartir. Funciona desde Safari; en otros navegadores ábrela con Safari.</span>
              </p>
            )}
            <button
              type="button"
              onClick={() => setShowManualModal(false)}
              className="mt-5 w-full min-h-12 py-3 bg-gray-900 text-white font-black rounded-xl text-xs uppercase tracking-widest touch-manipulation"
            >
              Entendido
            </button>
          </div>
        </div>
      )}
    </>
  );
}
