import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { api, supabase } from './supabase';
import { callar, escuchar, hablar, vozDisponible } from './voz';
import { tomarConsulta, abrirFlotante, activarBurbuja, activarEscucha, desactivarEscucha, escuchaActiva, esAndroid, quitarBurbuja } from './quick';

interface Prev { title: string; columns: string[]; rows: string[][]; total: number; summary: string[]; notes: string[]; source: string }
interface Att { filename: string; mime: string; base64: string; preview?: Prev }
interface Msg { role: 'user' | 'assistant'; text: string; atts?: Att[]; error?: boolean }

/** En la app (Android) los enlaces blob no se descargan: se guarda el archivo y se abre el menú de compartir (guardar, Drive, WhatsApp…). En el navegador, descarga normal. */
async function download(a: Att) {
  const name = a.filename.replace(/[^A-Za-z0-9._-]/g, '_');
  if (Capacitor.isNativePlatform()) {
    const w = await Filesystem.writeFile({ path: name, data: a.base64, directory: Directory.Cache });
    await Share.share({ title: name, files: [w.uri], dialogTitle: 'Guardar o enviar el reporte' });
    return;
  }
  const bin = atob(a.base64); const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([u], { type: a.mime }));
  const l = document.createElement('a'); l.href = url; l.download = name; l.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export default function Chat({ tenantId, isAdmin, goConfig, mini = false, autoMic = 0 }: { tenantId: string; isAdmin: boolean; goConfig: () => void; mini?: boolean; autoMic?: number }) {
  const [msgs, setMsgs] = useState<Msg[]>([]); const [text, setText] = useState('');
  const [busy, setBusy] = useState(false); const [erpOk, setErpOk] = useState<boolean | null>(null);
  const [prev, setPrev] = useState<Att | null>(null); const [aviso, setAviso] = useState('');
  const [vozOk, setVozOk] = useState(false); const [oyendo, setOyendo] = useState(false); const [hablando, setHablando] = useState(false);
  const [vozAuto, setVozAuto] = useState(() => { try { return localStorage.getItem('mirador_voz') === '1'; } catch { return false; } });
  const [palabra, setPalabra] = useState(false);
  useEffect(() => { if (esAndroid()) escuchaActiva().then(setPalabra); }, []);
  const [libres, setLibres] = useState(false); const libresRef = useRef(false);
  const conv = useRef<string | null>(null); const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isAdmin) return;
    supabase.rpc('erp_source_public', { p_tenant: tenantId }).then(({ data, error }) => { if (!error) setErpOk(!!data?.[0] && data[0].status === 'ok'); });
  }, [tenantId, isAdmin]);
  useEffect(() => { vozDisponible().then(setVozOk); return () => { callar(); }; }, []);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }); }, [msgs, busy]);

  async function send(e: React.FormEvent | null, preset?: string, porVoz = false) {
    e?.preventDefault(); const t = (preset ?? text).trim(); if (!t || busy) return; callar();
    setText(''); setBusy(true); setMsgs((m) => [...m, { role: 'user', text: t }]);
    try {
      const r = await api<{ conversation_id: string; reply: string; attachments: Att[] }>({ action: 'chat', tenant_id: tenantId, conversation_id: conv.current, message: t });
      conv.current = r.conversation_id;
      setMsgs((m) => [...m, { role: 'assistant', text: r.reply, atts: r.attachments }]);
      if (porVoz || vozAuto) { setHablando(true); const p = hablar(r.reply).catch(() => {}).finally(() => setHablando(false)); if (libresRef.current) await p; }
    } catch (err) { setMsgs((m) => [...m, { role: 'assistant', text: (err as Error).message, error: true }]); }
    setBusy(false);
  }
  useEffect(() => { if (autoMic > 0 && vozOk && !libresRef.current) { libresRef.current = true; setLibres(true); ciclo(tomarConsulta() ?? ''); } }, [autoMic, vozOk]); // desde el atajo/mosaico/widget arranca en manos libres
  const note = (m: string) => { setAviso(m); setTimeout(() => setAviso(''), 8000); };
  async function dictar() {
    if (oyendo || busy) return; callar(); setHablando(false); setOyendo(true);
    try { const t = await escuchar(); setOyendo(false); await send(null, t, true); }
    catch (err) { setOyendo(false); const m = (err as Error).message; if (m && !/cancel/i.test(m)) setMsgs((x) => [...x, { role: 'assistant', text: m, error: true }]); }
  }
  // Manos libres: escucha → contesta en voz → vuelve a escuchar, hasta que lo apagues (o no te oiga dos veces seguidas).
  async function ciclo(primera = '') {
    let fallos = 0; let sinVentana = true;
    while (libresRef.current) {
      let t = '';
      if (primera) { t = primera; primera = ''; await send(null, t, true); continue; }
      try { setOyendo(true); t = await escuchar(sinVentana); fallos = 0; } catch (e) { fallos++; sinVentana = false; if (/permite/i.test((e as Error).message)) { apagarLibres(); note((e as Error).message); break; } } // si el modo sin ventana falla, usa la ventana de Google
      setOyendo(false);
      if (!libresRef.current) break;
      if (!t) { if (fallos >= 2) { apagarLibres(); note('Manos libres apagado: no te escuché. Vuelve a activarlo cuando quieras.'); } continue; }
      await send(null, t, true);
    }
  }
  function apagarLibres() { libresRef.current = false; setLibres(false); callar(); setHablando(false); setOyendo(false); }
  async function togglePalabra() { if (palabra) { await desactivarEscucha(); setPalabra(false); note('Palabra de activación apagada.'); } else { const m = await activarEscucha(); setPalabra(await escuchaActiva()); note(m); } }
  function toggleLibres() { if (libresRef.current) { apagarLibres(); return; } libresRef.current = true; setLibres(true); ciclo(); }
  useEffect(() => { const h = () => { if (document.hidden && libresRef.current) apagarLibres(); }; document.addEventListener('visibilitychange', h); return () => { document.removeEventListener('visibilitychange', h); libresRef.current = false; }; }, []);
  const toggleVoz = () => { const n = !vozAuto; setVozAuto(n); try { localStorage.setItem('mirador_voz', n ? '1' : '0'); } catch { /* sin almacenamiento */ } if (!n) { callar(); setHablando(false); } };
  const ideas = ['¿Cuánto vendimos este mes?', 'Cuentas por cobrar vencidas', 'Reporte de ventas del mes en Excel', 'Productos con poco inventario'];
  return (
    <div className="chat">
      <div className="msgs" aria-live="polite">
        {!msgs.length && (
          <div className="empty">
            <h2>¿Qué quieres saber de tu negocio?</h2>
            <p className="muted">Veo tu negocio desde tu ERP, tu API o tus archivos y te respondo con cifras reales, citando la fuente. Sólo leo; nunca modifico nada.</p>
            {isAdmin && erpOk === false && <button className="warn" onClick={goConfig}>Aún no conectas tus datos · Conectar ahora</button>}
            <div className="chips">{ideas.map((i) => <button key={i} onClick={(e) => send(e, i)}>{i}</button>)}</div>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={'msg ' + m.role + (m.error ? ' err' : '')}>{m.text}
            {m.atts?.map((a) => <span key={a.filename} className="attrow">{a.preview && <button className="att" onClick={() => setPrev(a)}>👁 Vista previa</button>}<button className="att" onClick={() => download(a).catch((e) => { if (!/cancel/i.test(String(e?.message ?? e))) alert('No se pudo guardar el archivo: ' + (e?.message ?? e)); })}>⬇ {a.filename}</button></span>)}
          </div>
        ))}
        {busy && <div className="msg assistant typing" aria-label="Consultando"><span /><span /><span /></div>}
        <div ref={end} />
      </div>
      {prev && <Vista a={prev} onClose={() => setPrev(null)} onDownload={() => download(prev).catch(() => {})} />}
      <div className="vozbar">
        {!mini && !esAndroid() && <button type="button" className="ghost small" onClick={() => abrirFlotante().then(note)}>🪟 Ventana flotante</button>}
        {!mini && esAndroid() && <button type="button" className={'ghost small' + (palabra ? ' on' : '')} onClick={togglePalabra} aria-pressed={palabra}>{palabra ? '👂 “Mirador”: ACTIVA' : '👂 Palabra “Mirador”'}</button>}
        {!mini && esAndroid() && <button type="button" className="ghost small" onClick={() => activarBurbuja().then(note)}>🫧 Burbuja</button>}
        {!mini && esAndroid() && <button type="button" className="ghost small" onClick={() => quitarBurbuja().then(() => note('Burbuja quitada.'))}>✕</button>}
      </div>
      {aviso && <p className="note" role="status" style={{ margin: '0 .8rem' }}>{aviso}</p>}
      {vozOk && <div className="vozbar"><button type="button" className="ghost small" onClick={toggleVoz} aria-pressed={vozAuto}>{vozAuto ? '🔊 Respuestas en voz: sí' : '🔈 Respuestas en voz: no'}</button>{hablando && <button type="button" className="ghost small" onClick={() => { callar(); setHablando(false); }}>⏹ Detener</button>}<button type="button" className={'ghost small' + (libres ? ' on' : '')} onClick={toggleLibres} aria-pressed={libres}>{libres ? '🎙 Manos libres: ACTIVO (tocar para apagar)' : '🎙 Manos libres'}</button></div>}
      <form className="composer" onSubmit={(e) => send(e)}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Escribe tu pregunta…" maxLength={4000} aria-label="Mensaje" />
        {vozOk && <button type="button" className={'ghost mic' + (oyendo ? ' on' : '')} onClick={dictar} disabled={busy} aria-label="Preguntar por voz" title="Preguntar por voz">{oyendo ? '…' : '🎤'}</button>}
        <button disabled={busy || !text.trim()}>Enviar</button>
      </form>
    </div>
  );
}

/** Vista previa de un reporte: primeras filas, totales y fuente, sin abrir el archivo. */
function Vista({ a, onClose, onDownload }: { a: Att; onClose: () => void; onDownload: () => void }) {
  const p = a.preview!;
  return (<div className="modal" role="dialog" aria-modal="true" aria-label="Vista previa" onClick={onClose}>
    <div className="modalbox" onClick={(e) => e.stopPropagation()}>
      <h3>{p.title}</h3><p className="muted">{p.source}</p>
      <div className="scrollx"><table className="prev"><thead><tr>{p.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{p.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{v}</td>)}</tr>)}</tbody></table></div>
      {p.total > p.rows.length && <p className="muted">Se muestran {p.rows.length} de {p.total} filas. El archivo trae todas.</p>}
      {p.summary.map((x, i) => <p key={i} className={i === 0 ? 'strong' : 'muted'}>{x}</p>)}
      {p.notes.map((x, i) => <p key={i} className="muted small">{x}</p>)}
      <div className="actions"><button onClick={onDownload}>⬇ {a.filename}</button><button className="ghost" onClick={onClose}>Cerrar</button></div>
    </div></div>);
}
