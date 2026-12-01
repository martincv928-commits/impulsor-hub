// Voz: preguntar hablando y escuchar la respuesta. En la app Android usa los motores del teléfono (reconocimiento y síntesis de Google); en el navegador, los del navegador.
// No consume tokens de IA: sólo convierte voz a texto y texto a voz en el dispositivo.
import { Capacitor } from '@capacitor/core';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';
import { TextToSpeech } from '@capacitor-community/text-to-speech';

const LANG = 'es-MX';
const native = () => Capacitor.isNativePlatform();
const webRec = (): any => (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

export async function vozDisponible(): Promise<boolean> {
  if (native()) { try { return (await SpeechRecognition.available()).available; } catch { return false; } }
  return !!webRec();
}

/** Escucha una frase y devuelve el texto. Lanza Error con un mensaje claro si no se pudo. */
export async function escuchar(sinVentana = false): Promise<string> {
  if (native()) {
    let p = await SpeechRecognition.checkPermissions();
    if (p.speechRecognition !== 'granted') p = await SpeechRecognition.requestPermissions();
    if (p.speechRecognition !== 'granted') throw new Error('Para hablar, permite el micrófono a Mirador en los permisos del teléfono.');
    const r = await SpeechRecognition.start({ language: LANG, maxResults: 1, prompt: 'Habla ahora…', partialResults: false, popup: !sinVentana });
    const t = r.matches?.[0]?.trim();
    if (!t) throw new Error('No te escuché. Intenta de nuevo.');
    return t;
  }
  const Rec = webRec(); if (!Rec) throw new Error('Tu navegador no permite dictado por voz.');
  return new Promise((ok, fail) => {
    const r = new Rec(); r.lang = LANG; r.interimResults = false; r.maxAlternatives = 1;
    r.onresult = (e: any) => { const t = String(e.results?.[0]?.[0]?.transcript ?? '').trim(); t ? ok(t) : fail(new Error('No te escuché. Intenta de nuevo.')); };
    r.onerror = (e: any) => fail(new Error(e.error === 'not-allowed' ? 'Permite el micrófono para hablar.' : 'No te escuché. Intenta de nuevo.'));
    r.onend = () => fail(new Error('No te escuché. Intenta de nuevo.')); // si ya resolvió, este fail se ignora
    r.start();
  });
}

/** Texto apto para leerse en voz alta: sin marcas de formato y con un máximo (lo demás se lee en pantalla). */
export function paraVoz(texto: string, max = 700): string {
  let t = texto.replace(/[*_`#>|]/g, '').replace(/^\s*[-•]\s+/gm, '').replace(/\s*\n+\s*/g, '. ').replace(/\.\s*\./g, '.').trim();
  if (t.length > max) { const cut = t.lastIndexOf('. ', max); t = t.slice(0, cut > 200 ? cut + 1 : max) + ' El resto lo puedes ver en pantalla.'; }
  return t;
}

export async function hablar(texto: string): Promise<void> {
  const t = paraVoz(texto); if (!t) return;
  if (native()) { await TextToSpeech.stop().catch(() => {}); await TextToSpeech.speak({ text: t, lang: LANG, rate: 1.0, pitch: 1.0, volume: 1.0, category: 'ambient' }); return; }
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = LANG;
  await new Promise<void>((ok) => { u.onend = () => ok(); u.onerror = () => ok(); window.speechSynthesis.speak(u); });
}
export async function callar(): Promise<void> {
  if (native()) await TextToSpeech.stop().catch(() => {}); else if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}
