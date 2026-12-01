// Acceso rápido: atajos del teléfono (mantener presionado el ícono, mosaico, widget), burbuja flotante de Android y ventana flotante en laptop.
import { App } from '@capacitor/app';
import { Capacitor, registerPlugin } from '@capacitor/core';

export type Rapido = 'preguntar' | 'mini';
/** Plugin nativo propio (sólo existe en la app de Android). */
const Burbuja = registerPlugin<{ mostrar(): Promise<{ ok: boolean; motivo: string }>; ocultar(): Promise<void> }>('Burbuja');

let pendiente: string | null = null;
/** Pregunta que llegó en la misma frase que la palabra de activación ("Mirador, ¿cuánto vendí?"). Se entrega una sola vez. */
export function tomarConsulta(): string | null { const q = pendiente; pendiente = null; return q; }
const deUrl = (u: string | null | undefined): Rapido | null => { const m = /^mirador:\/\/preguntar\?q=([^&#]+)/.exec(u ?? ''); if (m) { try { pendiente = decodeURIComponent(m[1]); } catch { pendiente = null; } } return deUrl0(u); };
const deUrl0 = (u: string | null | undefined): Rapido | null => (/^mirador:\/\/preguntar/.test(u ?? '') ? 'preguntar' : /^mirador:\/\/mini/.test(u ?? '') ? 'mini' : null);
const deHash = (): Rapido | null => (location.hash === '#/mini' ? 'mini' : location.hash === '#/preguntar' ? 'preguntar' : null);

/** Cómo se abrió la app: normal, o por un acceso rápido. */
export async function lanzamiento(): Promise<Rapido | null> {
  if (Capacitor.isNativePlatform()) { try { const l = await App.getLaunchUrl(); return deUrl(l?.url) ?? deHash(); } catch { return deHash(); } }
  return deHash();
}
/** Avisa cuando la app ya abierta recibe un acceso rápido. */
export function alRecibirRapido(cb: (r: Rapido) => void): () => void {
  const h = () => { const r = deHash(); if (r) cb(r); }; window.addEventListener('hashchange', h);
  let off = () => {};
  if (Capacitor.isNativePlatform()) App.addListener('appUrlOpen', (e) => { const r = deUrl(e.url); if (r) cb(r); }).then((l) => { off = () => { l.remove(); }; }).catch(() => {});
  return () => { window.removeEventListener('hashchange', h); off(); };
}

export const esAndroid = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

export async function activarBurbuja(): Promise<string> {
  try { const r = await Burbuja.mostrar(); return r.ok ? 'Listo. Si Android abre una pantalla de ajustes, elige "Todas las conversaciones pueden mostrarse como burbujas" (o "Seleccionadas" y marca Mirador); luego pulsa 🫧 otra vez.' : r.motivo || 'No se pudo activar la burbuja.'; }
  catch (e) { return (e as Error).message || 'No se pudo activar la burbuja.'; }
}
export async function quitarBurbuja(): Promise<void> { try { await Burbuja.ocultar(); } catch { /* ya no estaba */ } }

/** Ventana pequeña siempre visible (Chrome/Edge de escritorio); si el navegador no la ofrece, una ventana emergente. */
export async function abrirFlotante(): Promise<string> {
  const url = location.origin + location.pathname + '#/mini';
  const dpip = (window as any).documentPictureInPicture;
  try {
    if (dpip) {
      const w = await dpip.requestWindow({ width: 380, height: 580 });
      w.document.body.style.cssText = 'margin:0;background:#0B1F33';
      const f = w.document.createElement('iframe'); f.src = url; f.allow = 'microphone'; f.style.cssText = 'border:0;width:100%;height:100vh'; w.document.body.append(f);
      return 'Ventana flotante abierta: se queda encima de tus otras ventanas.';
    }
  } catch { /* se intenta la ventana emergente */ }
  const w = window.open(url, 'mirador-mini', 'popup,width=380,height=580');
  return w ? 'Ventana abierta. Puedes acomodarla donde quieras.' : 'Tu navegador bloqueó la ventana. Permite las ventanas emergentes de este sitio.';
}

// Palabra de activación: servicio nativo que espera oír "Mirador" con la pantalla apagada o la app cerrada.
interface EstadoEscucha { activo: boolean; sobre: boolean; bateria: boolean }
const Escucha = registerPlugin<{ activar(): Promise<EstadoEscucha>; desactivar(): Promise<EstadoEscucha>; estado(): Promise<EstadoEscucha>; pedirSobre(): Promise<void>; pedirBateria(): Promise<void> }>('Escucha');
export async function escuchaActiva(): Promise<boolean> { try { return (await Escucha.estado()).activo; } catch { return false; } }
export async function activarEscucha(): Promise<string> {
  try {
    const r = await Escucha.activar();
    if (!r.sobre) { await Escucha.pedirSobre(); return 'Activada. Falta un permiso: en la pantalla que se abrió, permite a Mirador "Mostrarse sobre otras apps"; así se abre solo al oírte. Luego regresa y di "Mirador".'; }
    if (!r.bateria) { await Escucha.pedirBateria(); return 'Activada. Para que Android no la apague, acepta "Sin restricciones de batería" para Mirador. Luego di "Mirador" con la app cerrada.'; }
    return 'Activada. Cierra la app y di "Mirador": se abrirá y te escuchará.';
  } catch (e) { return (e as Error).message || 'No se pudo activar la palabra de activación.'; }
}
export async function desactivarEscucha(): Promise<void> { try { await Escucha.desactivar(); } catch { /* ya estaba apagada */ } }
