// Edge Function única: chat (Gerente/Cliente), configuración del ERP y conocimiento.
// Secreto requerido: ANTHROPIC_API_KEY. Opcional: ERP_ENC_KEY (32 bytes base64; si falta se deriva de la service key). SUPABASE_* los inyecta Supabase.
import { createClient } from '@supabase/supabase-js';
import { runAgent } from '../_shared/agent.ts';
import { decryptSecret, deriveKeyB64, encryptSecret } from '../_shared/crypto.ts';
import { chunkText, fetchPageText } from '../_shared/knowledge.ts';
import { AnthropicClient, DEFAULT_MODEL, isAuthError, keyHint, looksLikeAnthropicKey, type LlmMessage } from '../_shared/llm.ts';
import { assertSafeUrl } from '../_shared/net.ts';
import { buildConnector, SOURCE_TYPES } from '../_shared/source.ts';
import { GenericRestConnector, validateGenericConfig } from '../_shared/generic.ts';
import { DATASETS, DATASET_KEYS, sanitizeMapping, type DatasetKey } from '../_shared/mapping.ts';
import { MAX_FILE_BYTES, normalizeRows, parseDatasetFile, suggestMapping, type DatasetLoader } from '../_shared/files.ts';
import type { ErpConnector } from '../_shared/erp.ts';
import { RestDocSource, validarReceta, type Receta } from '../_shared/universal/profile.ts';
import { RECETAS } from '../_shared/universal/recetas.ts';
import type { CollectionInfo, DataSource, FetchResult, Row } from '../_shared/universal/types.ts';
import { IngestSource, MAX_COLECCIONES, MAX_FILAS_COLECCION, MAX_LOTE_BYTES, validarLote, type IngestStore } from '../_shared/universal/ingest.ts';
import { codigoDe, generarCodigo, generarSecreto, parseUpdate, TelegramClient } from '../_shared/telegram.ts';
import { buildSystemPrompt, findForbidden, REFUSAL, type Settings } from '../_shared/prompt.ts';
import { buildReport } from '../_shared/reports.ts';
import { WIDGET_JS } from '../_shared/widget.ts';
import { WhatsAppClient, parseWebhook, phonesMatch, splitMessage, timingSafeEqual, verifyAccess, verifySignature } from '../_shared/whatsapp.ts';
import { toolsForMode, type DataCtx, type Mode, type ToolCtx } from '../_shared/tools.ts';
import { isOverLimit, limitMessage } from '../_shared/usage.ts';
import type { Attachment } from '../_shared/reports.ts';

const env = (k: string) => Deno.env.get(k) ?? '';
const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

const cors = (origin: string | null) => ({
  'access-control-allow-origin': origin ?? '*', 'vary': 'origin',
  'access-control-allow-headers': 'authorization, content-type, apikey, x-client-info',
  'access-control-allow-methods': 'POST, OPTIONS',
});
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
/** URL escrita por el usuario: si es insegura/inválida se responde 400 con el motivo (no 500). */
const safeUrl = (raw: unknown): URL => { try { return assertSafeUrl(String(raw ?? '').trim()); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : 'URL inválida'); } };

const encKey = async () => env('ERP_ENC_KEY') || deriveKeyB64(env('SUPABASE_SERVICE_ROLE_KEY'));
const LIMITS = { gerenteMsg: 4000, clienteMsg: 1000, clienteConv: 30, clienteHour: 300 };

async function userFrom(req: Request): Promise<string> {
  const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!jwt) throw new HttpError(401, 'Inicia sesión');
  const { data, error } = await sb.auth.getUser(jwt);
  if (error || !data.user) throw new HttpError(401, 'Sesión inválida');
  return data.user.id;
}
async function roleOf(tenant: string, user: string): Promise<string | null> {
  const { data } = await sb.from('members').select('role').eq('tenant_id', tenant).eq('user_id', user).maybeSingle();
  return data?.role ?? null;
}
async function requireAdmin(req: Request, tenant: unknown): Promise<{ tenant: string; user: string }> {
  if (typeof tenant !== 'string') throw new HttpError(400, 'Falta tenant_id');
  const user = await userFrom(req);
  if ((await roleOf(tenant, user)) !== 'admin') throw new HttpError(403, 'Sólo el administrador');
  return { tenant, user };
}
async function audit(tenant: string, actor: string | null, action: string, detail: Record<string, unknown> = {}) {
  await sb.from('audit_events').insert({ tenant_id: tenant, actor, action, detail });
}

/** Carga las filas ya validadas del archivo activo de un conjunto de datos de la empresa. */
const loaderFor = (tenant: string): DatasetLoader => async (ds) => {
  const { data: v } = await sb.from('dataset_versions').select('id, filename, uploaded_at').eq('tenant_id', tenant).eq('dataset', ds).eq('active', true).maybeSingle();
  if (!v) return null;
  const rows: Record<string, string>[] = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data } = await sb.from('dataset_rows').select('data').eq('version_id', v.id).order('id').range(from, from + 999);
    if (!data?.length) break;
    rows.push(...data.map((r: any) => r.data));
    if (data.length < 1000) break;
  }
  return { rows, meta: { filename: v.filename, uploaded_at: v.uploaded_at } };
};

async function connectorFor(tenant: string): Promise<ErpConnector | null> {
  const { data } = await sb.from('erp_sources').select('type, config, secret_enc').eq('tenant_id', tenant).maybeSingle();
  if (!data || data.type === 'universal' || data.type === 'agente_local') return null;
  const secret = data.secret_enc ? await decryptSecret(data.secret_enc, await encKey(), tenant) : null;
  return buildConnector({ type: data.type, config: data.config ?? {}, secret }, { loadDataset: loaderFor(tenant) });
}

// ---- Fuente universal (receta) ----
function recetaDe(config: any): Receta {
  if (config?.receta) return validarReceta(config.receta);
  const r = RECETAS[String(config?.recipe ?? '')]; if (!r) throw new Error('Receta desconocida.');
  return r;
}
const SISTEMAS_LOCALES: Record<string, string> = { contpaqi: 'CONTPAQi', sql: 'Base SQL Server' };
/** Datos que el agente local ya envió (tablas ingest_*, sólo accesibles desde esta función). */
const ingestStore = (tenant: string): IngestStore => ({
  meta: async () => { const { data } = await sb.from('ingest_meta').select('collection, row_count, truncated, pushed_at').eq('tenant_id', tenant).eq('complete', true).order('collection'); return (data ?? []) as any[]; },
  rows: async (collection, limit) => {
    const out: Row[] = [];
    for (let from = 0; from < limit; from += 1000) {
      const { data } = await sb.from('ingest_rows').select('data').eq('tenant_id', tenant).eq('collection', collection).order('id').range(from, Math.min(from + 999, limit - 1));
      if (!data?.length) break; out.push(...data.map((r: any) => r.data)); if (data.length < 1000) break;
    }
    return out;
  },
});
const sha256 = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
/** Crea (o rota) la llave de envío del agente. Se devuelve una sola vez; en la base queda sólo su huella. */
async function newIngestToken(tenant: string): Promise<{ token: string; hint: string }> {
  const raw = crypto.getRandomValues(new Uint8Array(24)); const token = 'mir_' + btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const hint = '…' + token.slice(-4);
  const { error } = await sb.from('ingest_tokens').upsert({ tenant_id: tenant, token_hash: await sha256(token), hint, created_at: new Date().toISOString() });
  if (error) throw new HttpError(500, 'No se pudo crear la llave');
  return { token, hint };
}
async function universalSource(tenant: string): Promise<DataSource | null> {
  const { data } = await sb.from('erp_sources').select('type, config, secret_enc').eq('tenant_id', tenant).maybeSingle();
  if (data?.type === 'agente_local') return IngestSource.crear(SISTEMAS_LOCALES[String(data.config?.sistema)] ?? 'Sistema local', ingestStore(tenant));
  if (!data || data.type !== 'universal') return null;
  const creds = data.secret_enc ? JSON.parse(await decryptSecret(data.secret_enc, await encKey(), tenant)) : {};
  return new RestDocSource(recetaDe(data.config), creds);
}
// Memoria corta de colecciones ya leídas (entre mensajes de la misma empresa): preguntas de seguimiento sin volver a leer todo. Máx. 3 min.
const CACHE_TTL_MS = 180_000, CACHE_MAX = 8;
const colCache = new Map<string, { at: number; r: FetchResult }>();
const limpiarCache = (tenant: string) => { for (const k of [...colCache.keys()]) if (k.startsWith(tenant + ':')) colCache.delete(k); };
async function dataFor(tenant: string, isAdmin: boolean): Promise<DataCtx | null> {
  const source = await universalSource(tenant); if (!source) return null;
  const { data: rows } = await sb.from('source_catalog').select('collection, label, description, field_info, row_count').eq('tenant_id', tenant).eq('enabled', true).order('collection');
  const catalog: CollectionInfo[] = (rows ?? []).map((r: any) => ({ name: r.collection, label: r.label, description: r.description, count: r.row_count, fields: r.field_info ?? [] }));
  const cache = new Map<string, FetchResult>();
  return {
    source, catalog,
    load: async (c) => {
      const hit = cache.get(c); if (hit) return hit;
      const k = `${tenant}:${c}`; const m = colCache.get(k);
      if (m && Date.now() - m.at < CACHE_TTL_MS) { cache.set(c, m.r); return m.r; }
      const r = await source.fetch(c); cache.set(c, r); colCache.set(k, { at: Date.now(), r });
      while (colCache.size > CACHE_MAX) colCache.delete(colCache.keys().next().value as string);
      return r;
    },
    annotate: isAdmin ? async (c, d) => { await sb.from('source_catalog').update({ ...(d.descripcion !== undefined ? { description: d.descripcion } : {}), ...(d.etiqueta !== undefined ? { label: d.etiqueta } : {}) }).eq('tenant_id', tenant).eq('collection', c); } : null,
  };
}
/** Escanea la fuente y guarda el catálogo (conserva las descripciones y nombres que el administrador ya corrigió). */
async function escanear(tenant: string): Promise<CollectionInfo[]> {
  const source = await universalSource(tenant); if (!source) throw new HttpError(404, 'No hay una fuente universal configurada');
  const cols = await source.discover();
  const { data: prev } = await sb.from('source_catalog').select('collection, label, description, enabled').eq('tenant_id', tenant);
  const old = new Map((prev ?? []).map((p: any) => [p.collection, p]));
  if (cols.length) {
    const { error } = await sb.from('source_catalog').upsert(cols.map((c) => { const o: any = old.get(c.name); return { tenant_id: tenant, collection: c.name, label: o?.label || c.label, description: o?.description || c.description, enabled: o?.enabled ?? true, field_info: c.fields, row_count: c.count, scanned_at: new Date().toISOString() }; }));
    if (error) throw new HttpError(500, 'No se pudo guardar el catálogo');
  }
  return cols;
}

interface Turn { tenant: string; mode: Mode; channel: 'app' | 'web' | 'whatsapp' | 'telegram'; user: string | null; text: string; convId: string | null; reuseHours?: number }

/** Una vuelta de conversación (compartida por la app, el widget web y WhatsApp). */
async function converse(a: Turn) {
  const { tenant, mode, channel, user, text } = a;
  const [{ data: s }, { data: tx }] = await Promise.all([
    sb.from('tenant_settings').select('*').eq('tenant_id', tenant).single(),
    sb.from('tools_exposed').select('tool, is_public').eq('tenant_id', tenant),
  ]);
  const settings = s as Settings;
  const flags = Object.fromEntries((tx ?? []).map((t: any) => [t.tool, t.is_public]));

  let convId: string | null = a.convId;
  if (!convId && a.reuseHours && user) {
    const since = new Date(Date.now() - a.reuseHours * 3600_000).toISOString();
    const { data: last } = await sb.from('conversations').select('id').eq('tenant_id', tenant).eq('user_id', user).eq('channel', channel).gte('created_at', since).order('created_at', { ascending: false }).limit(1).maybeSingle();
    convId = last?.id ?? null;
  }
  let history: LlmMessage[] = [];
  if (convId) {
    const { data: c } = await sb.from('conversations').select('id, mode, user_id, tenant_id').eq('id', convId).maybeSingle();
    if (!c || c.tenant_id !== tenant || c.mode !== mode || (mode === 'gerente' && c.user_id !== user)) throw new HttpError(404, 'Conversación no encontrada');
    const { data: ms } = await sb.from('messages').select('role, content').eq('conversation_id', convId).order('id', { ascending: false }).limit(20);
    history = (ms ?? []).reverse() as LlmMessage[];
    if (mode === 'cliente' && history.filter((m) => m.role === 'user').length >= LIMITS.clienteConv) throw new HttpError(429, 'Conversación demasiado larga; inicia una nueva');
  } else {
    const { data: c, error } = await sb.from('conversations').insert({ tenant_id: tenant, mode, channel, user_id: user }).select('id').single();
    if (error) throw new HttpError(500, 'No se pudo crear la conversación');
    convId = c.id;
  }
  await sb.from('messages').insert({ conversation_id: convId, tenant_id: tenant, role: 'user', content: text });

  const today = new Date().toISOString().slice(0, 10);
  let reply: string; const attachments: Attachment[] = []; let traces: any[] = [];
  const forbidden = mode === 'cliente' ? findForbidden(text, settings.forbidden_topics) : null;
  let over = false; let usageRec: { input_tokens: number; output_tokens: number; calls: number } | null = null;
  const model = env('ANTHROPIC_MODEL') || DEFAULT_MODEL;
  // Clave de IA propia de la empresa (opcional): el consumo va a su cuenta y no cuenta contra el tope de la plataforma.
  let ownKey: string | null = null;
  if (!forbidden) {
    const { data: lk } = await sb.from('tenant_llm').select('key_enc').eq('tenant_id', tenant).maybeSingle();
    if (lk) { try { ownKey = await decryptSecret(lk.key_enc, await encKey(), tenant); } catch { ownKey = null; } }
  }
  if (!forbidden && !ownKey) {
    const { data: uc } = await sb.rpc('usage_check', { p_tenant: tenant, p_mode: mode });
    const q: any = Array.isArray(uc) ? uc[0] : uc;
    over = !!q && isOverLimit(Number(q.used), Number(q.token_limit));
  }
  if (forbidden) {
    reply = REFUSAL(settings.human_contact);
  } else if (over) {
    reply = limitMessage(mode, settings.human_contact); // tope mensual alcanzado: no se llama al modelo
  } else {
    if (!ownKey && !env('ANTHROPIC_API_KEY')) { reply = 'El asistente aún no está configurado (falta la clave del modelo de IA).'; }
    else {
  const dataCtx = mode === 'gerente' ? await dataFor(tenant, !!user && (await roleOf(tenant, user)) === 'admin') : null;
    const ctx: ToolCtx = {
      data: dataCtx,
      erp: mode === 'gerente' || flags['catalogo_productos'] ? await connectorFor(tenant) : null,
      today, companyName: settings.company_name || 'Empresa', attachments, buildReport,
      searchKnowledge: async (q) => { const { data } = await sb.rpc('search_knowledge', { p_tenant: tenant, p_query: q, p_limit: 5 }); return (data ?? []) as { content: string }[]; },
    };
    try {
      const r = await runAgent({
        llm: new AnthropicClient(ownKey ?? env('ANTHROPIC_API_KEY'), model),
        system: buildSystemPrompt(mode, settings, today, { universal: !!dataCtx, catalog: dataCtx?.catalog }), history, userText: text, tools: toolsForMode(mode, flags).filter((t) => (dataCtx ? t.needs !== 'erp' : t.needs !== 'data')), ctx,
      });
      reply = r.text || 'No tengo una respuesta para eso.'; traces = r.traces; usageRec = r.usage;
    } catch (e) {
      console.error('agent error', e instanceof Error ? e.message.slice(0, 80) : e);
      reply = ownKey && isAuthError(e)
        ? (mode === 'gerente' ? 'La clave de IA de tu empresa fue rechazada (inválida, revocada o sin saldo). Revísala en Configuración → Uso.' : 'El asistente no está disponible por ahora.' + (settings.human_contact ? ` Puedes contactar a la empresa: ${settings.human_contact}` : ''))
        : 'En este momento no puedo responder. Intenta de nuevo en unos minutos.';
    }
    if (mode === 'cliente' && findForbidden(reply, settings.forbidden_topics)) reply = REFUSAL(settings.human_contact);
    }
  }
  if (usageRec && usageRec.calls > 0) await sb.from('usage_events').insert({ tenant_id: tenant, conversation_id: convId, mode, channel, model, input_tokens: usageRec.input_tokens, output_tokens: usageRec.output_tokens, own_key: !!ownKey });
  await sb.from('messages').insert({ conversation_id: convId, tenant_id: tenant, role: 'assistant', content: reply });
  if (traces.length) await sb.from('tool_calls').insert(traces.map((t) => ({ tenant_id: tenant, conversation_id: convId, tool: t.tool, params: t.params, ok: t.ok, summary: t.summary })));
  return { conversation_id: convId as string, reply, attachments: mode === 'gerente' ? attachments : [] };
}

async function chat(req: Request, body: any, origin: string | null) {
  const text = typeof body.message === 'string' ? body.message.trim() : '';
  if (!text) throw new HttpError(400, 'Mensaje vacío');
  const convId: string | null = typeof body.conversation_id === 'string' ? body.conversation_id : null;

  if (typeof body.channel_token === 'string') {
    const { data: ch } = await sb.from('channels').select('tenant_id, enabled, allowed_origins').eq('public_token', body.channel_token).eq('kind', 'web').maybeSingle();
    if (!ch || !ch.enabled) throw new HttpError(403, 'Canal no disponible');
    const allowed: string[] = ch.allowed_origins ?? [];
    if (!origin || !allowed.includes(origin)) throw new HttpError(403, 'Este sitio no está autorizado para usar el asistente');
    if (text.length > LIMITS.clienteMsg) throw new HttpError(400, 'Mensaje demasiado largo');
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await sb.from('messages').select('id, conversations!inner(channel)', { count: 'exact', head: true })
      .eq('tenant_id', ch.tenant_id).eq('role', 'user').eq('conversations.channel', 'web').gte('created_at', since);
    if ((count ?? 0) >= LIMITS.clienteHour) throw new HttpError(429, 'Demasiadas consultas; intenta más tarde');
    return converse({ tenant: ch.tenant_id, mode: 'cliente', channel: 'web', user: null, text, convId });
  }
  const user = await userFrom(req);
  if (typeof body.tenant_id !== 'string') throw new HttpError(400, 'Falta tenant_id');
  const role = await roleOf(body.tenant_id, user);
  if (role !== 'admin' && role !== 'gerente') throw new HttpError(403, 'Sin permiso para el modo Gerente');
  if (text.length > LIMITS.gerenteMsg) throw new HttpError(400, 'Mensaje demasiado largo');
  return converse({ tenant: body.tenant_id, mode: 'gerente', channel: 'app', user, text, convId });
}

// ---- WhatsApp (Cloud API de Meta): modo Gerente para números autorizados. NO PROBADO contra Meta real. ----
async function whatsappWebhook(req: Request): Promise<Response> {
  if (req.method === 'GET') {
    const u = new URL(req.url);
    const ok = u.searchParams.get('hub.mode') === 'subscribe' && !!env('WHATSAPP_VERIFY_TOKEN') && timingSafeEqual(u.searchParams.get('hub.verify_token') ?? '', env('WHATSAPP_VERIFY_TOKEN'));
    return ok ? new Response(u.searchParams.get('hub.challenge') ?? '', { status: 200 }) : new Response('forbidden', { status: 403 });
  }
  const raw = await req.text();
  if (!(await verifySignature(raw, req.headers.get('x-hub-signature-256'), env('WHATSAPP_APP_SECRET')))) return new Response('bad signature', { status: 401 });
  let payload: unknown; try { payload = JSON.parse(raw); } catch { return new Response('bad json', { status: 400 }); }
  const work = (async () => {
    for (const m of parseWebhook(payload)) {
      try { await handleWhatsApp(m); } catch (e) { console.error('whatsapp error', e instanceof Error ? e.message : e); }
    }
  })();
  // Responder 200 de inmediato (Meta reintenta si tarda) y terminar el trabajo en segundo plano.
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(work); else await work;
  return new Response('ok', { status: 200 }); // siempre 200: Meta reintenta si no
}

async function handleWhatsApp(m: { wamid: string; from: string; phoneNumberId: string; type: string; text: string }) {
  const { data: acc } = await sb.from('whatsapp_accounts').select('tenant_id, token_enc, enabled').eq('phone_number_id', m.phoneNumberId).maybeSingle();
  if (!acc || !acc.enabled) return;
  const { data: nums } = await sb.from('whatsapp_numbers').select('phone, user_id').eq('tenant_id', acc.tenant_id);
  const who = (nums ?? []).find((n: any) => phonesMatch(n.phone, m.from));
  if (!who) { console.log('whatsapp: número no autorizado'); return; } // sin respuesta: no se confirma nada a desconocidos
  const role = await roleOf(acc.tenant_id, who.user_id);
  if (role !== 'admin' && role !== 'gerente') return;
  const { error: dup } = await sb.from('whatsapp_processed').insert({ wamid: m.wamid });
  if (dup) { if (dup.code === '23505') return; throw new Error('dedupe: ' + dup.message); } // 23505 = ya procesado (reintento de Meta)
  try {
    const wa = new WhatsAppClient(await decryptSecret(acc.token_enc, await encKey(), acc.tenant_id), m.phoneNumberId, env('WHATSAPP_GRAPH_VERSION') || 'v23.0');
    if (m.type !== 'text' || !m.text.trim()) { await wa.sendText(m.from, 'Por ahora sólo puedo leer mensajes de texto.'); return; }
    const r = await converse({ tenant: acc.tenant_id, mode: 'gerente', channel: 'whatsapp', user: who.user_id, text: m.text.trim().slice(0, LIMITS.gerenteMsg), convId: null, reuseHours: 12 });
    for (const part of splitMessage(r.reply)) await wa.sendText(m.from, part);
    for (const att of r.attachments) await wa.sendDocument(m.from, att);
  } catch (e) {
    await sb.from('whatsapp_processed').delete().eq('wamid', m.wamid); // permite que el reintento de Meta vuelva a intentarlo
    throw e;
  }
}

// ---- Telegram: un bot por empresa; sólo chats vinculados con código (modo Gerente). NO PROBADO contra Telegram real. ----
async function telegramWebhook(req: Request): Promise<Response> {
  if (req.method !== 'POST') return new Response('forbidden', { status: 403 });
  const secret = req.headers.get('x-telegram-bot-api-secret-token') ?? '';
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(secret)) return new Response('forbidden', { status: 403 });
  const { data: bot } = await sb.from('telegram_bots').select('tenant_id, token_enc').eq('webhook_secret', secret).maybeSingle();
  if (!bot) return new Response('forbidden', { status: 403 });
  let upd: unknown; try { upd = await req.json(); } catch { return new Response('bad json', { status: 400 }); }
  const work = handleTelegram(bot, upd).catch((e) => console.error('telegram error', e instanceof Error ? e.message : e));
  const rt = (globalThis as any).EdgeRuntime; if (rt?.waitUntil) rt.waitUntil(work); else await work;
  return new Response('ok', { status: 200 }); // siempre 200: si no, Telegram reintenta
}
async function handleTelegram(bot: { tenant_id: string; token_enc: string }, upd: unknown) {
  const m = parseUpdate(upd); if (!m) return;
  const tenant = bot.tenant_id; const tg = new TelegramClient(await decryptSecret(bot.token_enc, await encKey(), tenant));
  const { error: dup } = await sb.from('telegram_processed').insert({ tenant_id: tenant, update_id: m.updateId });
  if (dup) { if (dup.code === '23505') return; throw new Error('dedupe: ' + dup.message); }
  const say = (t: string) => tg.sendMessage(m.chatId, t);
  try {
    const code = m.isText ? codigoDe(m.text) : null;
    if (code) {
      const { data: c } = await sb.from('telegram_codes').select('user_id, expires_at').eq('code', code).eq('tenant_id', tenant).maybeSingle();
      if (!c || new Date(c.expires_at).getTime() < Date.now()) { await say('Ese código no existe o ya venció. Genera uno nuevo en Mirador → Configuración → Telegram.'); return; }
      const role = await roleOf(tenant, c.user_id); if (role !== 'admin' && role !== 'gerente') { await say('Esa cuenta no tiene permiso para consultar.'); return; }
      await sb.from('telegram_links').upsert({ tenant_id: tenant, chat_id: m.chatId, user_id: c.user_id });
      await sb.from('telegram_codes').delete().eq('code', code);
      await audit(tenant, c.user_id, 'tg_linked', {});
      await say('✔ Listo, este chat quedó vinculado a Mirador. Pregúntame lo que quieras de tu negocio, por ejemplo: "¿cuánto vendí este mes?"'); return;
    }
    const { data: link } = await sb.from('telegram_links').select('user_id').eq('tenant_id', tenant).eq('chat_id', m.chatId).maybeSingle();
    if (!link) { await say('Este chat aún no está vinculado a Mirador. Entra a Mirador → Configuración → Telegram, genera un código y envíamelo aquí.'); return; }
    const role = await roleOf(tenant, link.user_id); if (role !== 'admin' && role !== 'gerente') { await say('Tu cuenta ya no tiene permiso para consultar.'); return; }
    if (!m.isText || !m.text.trim()) { await say('Por ahora sólo puedo leer mensajes de texto.'); return; }
    if (/^\/(start|ayuda|help)\b/i.test(m.text)) { await say('Soy Mirador. Pregúntame por ventas, cobranza, inventario o pide un reporte en PDF o Excel. Sólo consulto: nunca modifico nada.'); return; }
    await tg.sendChatAction(m.chatId);
    const r = await converse({ tenant, mode: 'gerente', channel: 'telegram', user: link.user_id, text: m.text.trim().slice(0, LIMITS.gerenteMsg), convId: null, reuseHours: 12 });
    for (const part of splitMessage(r.reply)) await say(part);
    for (const att of r.attachments) await tg.sendDocument(m.chatId, att);
  } catch (e) {
    console.error('telegram turn', e instanceof Error ? e.message.slice(0, 120) : e);
    await say('No pude responder en este momento. Intenta de nuevo en unos minutos.').catch(() => {});
  }
}

async function erpTest(tenant: string, actor: string) {
  const uni = await universalSource(tenant).catch(() => null);
  if (uni) {
    try {
      await uni.ping(); const cols = await escanear(tenant);
      await sb.from('erp_sources').update({ status: 'ok', last_checked_at: new Date().toISOString(), last_error: null }).eq('tenant_id', tenant);
      await audit(tenant, actor, 'erp_test', { ok: true, colecciones: cols.length });
      return { ok: true, detail: cols.length ? `Conectado. Encontré ${cols.length} colecciones con datos.` : 'Conectado, pero no encontré colecciones con datos.', colecciones: cols.map((c) => ({ nombre: c.name, etiqueta: c.label, filas: c.count })) };
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Error';
      await sb.from('erp_sources').update({ status: 'error', last_checked_at: new Date().toISOString(), last_error: msg.slice(0, 300) }).eq('tenant_id', tenant);
      await audit(tenant, actor, 'erp_test', { ok: false });
      return { ok: false, detail: msg };
    }
  }
  const c = await connectorFor(tenant);
  if (!c) throw new HttpError(404, 'No hay ERP configurado');
  try {
    const r = await c.ping();
    await sb.from('erp_sources').update({ status: 'ok', last_checked_at: new Date().toISOString(), last_error: null }).eq('tenant_id', tenant);
    await audit(tenant, actor, 'erp_test', { ok: true });
    return { ok: true, detail: r.detail };
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Error';
    await sb.from('erp_sources').update({ status: 'error', last_checked_at: new Date().toISOString(), last_error: msg.slice(0, 300) }).eq('tenant_id', tenant);
    await audit(tenant, actor, 'erp_test', { ok: false });
    return { ok: false, detail: msg };
  }
}

async function route(req: Request, origin: string | null) {
  if (Number(req.headers.get('content-length') ?? 0) > MAX_LOTE_BYTES * 3) throw new HttpError(413, 'Solicitud demasiado grande');
  const body = await req.json().catch(() => ({}));
  switch (body.action) {
    case 'chat': return chat(req, body, origin);
    case 'erp_save': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      const url = safeUrl(body.url).origin;
      for (const k of ['db', 'username', 'api_key']) if (typeof body[k] !== 'string' || !body[k].trim()) throw new HttpError(400, `Falta ${k}`);
      const secret_enc = await encryptSecret(body.api_key.trim(), await encKey(), tenant);
      const { error } = await sb.from('erp_sources').upsert({ tenant_id: tenant, type: 'odoo', config: { url, db: body.db.trim(), username: body.username.trim() }, secret_enc, status: 'sin_probar', last_error: null, updated_at: new Date().toISOString() });
      if (error) throw new HttpError(500, 'No se pudo guardar');
      await audit(tenant, user, 'erp_saved', { url });
      return erpTest(tenant, user);
    }
    case 'wa_save': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      const pid = String(body.phone_number_id ?? '').trim(); const token = String(body.access_token ?? '').trim();
      if (!/^[0-9]{5,25}$/.test(pid) || !token) throw new HttpError(400, 'Falta el ID del número o el token');
      if (!(await verifyAccess(token, pid, env('WHATSAPP_GRAPH_VERSION') || 'v23.0'))) throw new HttpError(400, 'Meta no confirmó ese ID con ese token. Revisa que el token tenga acceso al número.');
      const { error } = await sb.from('whatsapp_accounts').upsert({ tenant_id: tenant, phone_number_id: pid, token_enc: await encryptSecret(token, await encKey(), tenant), enabled: true });
      if (error) throw new HttpError(error.code === '23505' ? 409 : 500, error.code === '23505' ? 'Ese número ya está registrado en otra empresa' : 'No se pudo guardar');
      await audit(tenant, user, 'wa_saved', { phone_number_id: pid });
      return { ok: true };
    }
    case 'source_save': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      const type = body.type;
      if (!SOURCE_TYPES.includes(type)) throw new HttpError(400, 'Tipo de fuente inválido');
      const { data: cur } = await sb.from('erp_sources').select('type, secret_enc').eq('tenant_id', tenant).maybeSingle();
      const fresh = typeof body.secret === 'string' && body.secret.trim() ? body.secret.trim() : null;
      let config: Record<string, unknown> = {}; let secret_enc: string | null = null;
      if (type === 'odoo') {
        const c = body.config ?? {}; const url = safeUrl(c.url).origin;
        for (const k of ['db', 'username']) if (typeof c[k] !== 'string' || !c[k].trim()) throw new HttpError(400, `Falta ${k}`);
        config = { url, db: c.db.trim(), username: c.username.trim() };
        secret_enc = fresh ? await encryptSecret(fresh, await encKey(), tenant) : cur?.type === 'odoo' ? cur.secret_enc : null;
        if (!secret_enc) throw new HttpError(400, 'Falta la API key');
      } else if (type === 'generic_rest') {
        let cfg; try { cfg = validateGenericConfig(body.config); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : 'Configuración inválida'); }
        config = cfg as unknown as Record<string, unknown>;
        if (cfg.auth.type !== 'none') {
          secret_enc = fresh ? await encryptSecret(fresh, await encKey(), tenant) : cur?.type === 'generic_rest' ? cur.secret_enc : null;
          if (!secret_enc) throw new HttpError(400, 'Falta la llave, token o contraseña de la API');
        }
      } else if (type === 'universal') {
        let receta: Receta; const custom = body.receta;
        try { receta = custom ? validarReceta(custom) : (RECETAS[String(body.recipe ?? '')] ?? (() => { throw new Error('Elige un sistema de la lista.'); })()); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : 'Receta inválida'); }
        const creds: Record<string, string> = {};
        for (const c of receta.credenciales) { const v = body.credentials?.[c.clave]; if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `Falta: ${c.etiqueta}`); creds[c.clave] = v.trim().slice(0, 300); }
        config = custom ? { receta } : { recipe: receta.id };
        secret_enc = await encryptSecret(JSON.stringify(creds), await encKey(), tenant);
      } else if (type === 'agente_local') {
        const sis = String(body.sistema ?? ''); if (!SISTEMAS_LOCALES[sis]) throw new HttpError(400, 'Elige el sistema de la lista.');
        config = { sistema: sis };
      }
      const { error } = await sb.from('erp_sources').upsert({ tenant_id: tenant, type, config, secret_enc, status: 'sin_probar', last_error: null, last_checked_at: null, updated_at: new Date().toISOString() });
      if (error) throw new HttpError(500, 'No se pudo guardar');
      limpiarCache(tenant); await audit(tenant, user, 'source_saved', { type });
      if (cur?.type === 'agente_local' && type !== 'agente_local') { await sb.from('ingest_rows').delete().eq('tenant_id', tenant); await sb.from('ingest_meta').delete().eq('tenant_id', tenant); await sb.from('ingest_tokens').delete().eq('tenant_id', tenant); }
      if (type === 'agente_local') {
        const { data: tk } = await sb.from('ingest_tokens').select('hint').eq('tenant_id', tenant).maybeSingle();
        const fresh = tk ? null : await newIngestToken(tenant);
        return { ok: true, detail: 'Listo. Instala el agente en la computadora donde está tu sistema y ejecútalo; cuando lleguen datos, pulsa “Revisar datos recibidos”.', token: fresh?.token ?? null, hint: fresh?.hint ?? tk?.hint ?? null };
      }
      if (type === 'files') return { ok: true, detail: 'Listo. Ahora carga tus archivos.' };
      return erpTest(tenant, user);
    }
    case 'generic_preview': {
      const { tenant } = await requireAdmin(req, body.tenant_id);
      const ds = body.dataset as DatasetKey; if (!DATASET_KEYS.includes(ds)) throw new HttpError(400, 'Conjunto de datos inválido');
      let cfg; try { cfg = validateGenericConfig(body.config); } catch (e) { return { ok: false, detail: e instanceof Error ? e.message : 'Configuración inválida' }; }
      let secret = typeof body.secret === 'string' ? body.secret.trim() : '';
      if (!secret && cfg.auth.type !== 'none') {
        const { data: cur } = await sb.from('erp_sources').select('type, secret_enc').eq('tenant_id', tenant).maybeSingle();
        if (cur?.type === 'generic_rest' && cur.secret_enc) secret = await decryptSecret(cur.secret_enc, await encKey(), tenant);
        else return { ok: false, detail: 'Escribe la llave o contraseña de la API para probar.' };
      }
      try {
        const dp = cfg.queries.ventas?.date_params; const now = Date.now();
        const extra = ds === 'ventas' && dp ? { [dp.from]: new Date(now - 30 * 86400000).toISOString().slice(0, 10), [dp.to]: new Date(now).toISOString().slice(0, 10) } : {};
        const rows = await new GenericRestConnector(cfg, secret).sample(ds, extra);
        return { ok: true, rows, detail: rows.length ? `Se leyeron y validaron ${rows.length} registro(s) de muestra.` : 'La API respondió, pero no devolvió registros.' };
      } catch (e) { return { ok: false, detail: e instanceof Error ? e.message : 'No se pudo probar' }; }
    }
    case 'dataset_preview': case 'dataset_commit': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      const ds = body.dataset as DatasetKey; if (!DATASET_KEYS.includes(ds)) throw new HttpError(400, 'Conjunto de datos inválido');
      const filename = String(body.filename ?? 'archivo').replace(/[\u0000-\u001f]/g, '').slice(0, 255) || 'archivo';
      if (typeof body.base64 !== 'string' || !body.base64 || body.base64.length > Math.ceil(MAX_FILE_BYTES * 1.4)) throw new HttpError(400, 'Archivo vacío o demasiado grande (máximo 5 MB)');
      let bytes: Uint8Array; try { bytes = Uint8Array.from(atob(body.base64), (c) => c.charCodeAt(0)); } catch { throw new HttpError(400, 'Archivo corrupto'); }
      let parsed; try { parsed = await parseDatasetFile(filename, bytes); } catch (e) { return { ok: false, detail: e instanceof Error ? e.message : 'No se pudo leer el archivo' }; }
      if (body.action === 'dataset_preview') {
        const show = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '')).slice(0, 80);
        return { ok: true, headers: parsed.headers, row_count: parsed.rows.length, sample: parsed.rows.slice(0, 5).map((r) => Object.fromEntries(parsed.headers.map((h) => [h, show(r[h])]))), suggested: suggestMapping(ds, parsed.headers) };
      }
      const { data: cur } = await sb.from('erp_sources').select('type').eq('tenant_id', tenant).maybeSingle();
      if (cur?.type !== 'files') throw new HttpError(400, 'Primero elige "Archivos" como fuente de datos.');
      let mapping; try { mapping = sanitizeMapping(ds, body.mapping); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : 'Mapeo inválido'); }
      const opts = { decimal: body.decimal === ',' ? ',' as const : '.' as const, date_format: (['iso', 'dmy', 'mdy'].includes(body.date_format) ? body.date_format : 'iso') as 'iso' | 'dmy' | 'mdy' };
      const n = normalizeRows(ds, parsed, mapping, opts);
      if (n.errors.length) return { ok: false, detail: 'El archivo tiene errores; no se cargó nada. Corrígelo y vuelve a subirlo.', errors: n.errors.slice(0, 20) };
      const { data: old } = await sb.from('dataset_versions').select('id').eq('tenant_id', tenant).eq('dataset', ds).eq('active', true).maybeSingle();
      const { data: ver, error: e1 } = await sb.from('dataset_versions').insert({ tenant_id: tenant, dataset: ds, filename, row_count: n.rows.length, uploaded_by: user, active: false }).select('id').single();
      if (e1) throw new HttpError(500, 'No se pudo guardar el archivo');
      try {
        for (let i = 0; i < n.rows.length; i += 500) {
          const { error } = await sb.from('dataset_rows').insert(n.rows.slice(i, i + 500).map((data) => ({ version_id: ver.id, tenant_id: tenant, data })));
          if (error) throw new Error('No se pudieron guardar las filas');
        }
      } catch (e) { await sb.from('dataset_versions').delete().eq('id', ver.id); throw new HttpError(500, e instanceof Error ? e.message : 'Error al guardar'); }
      if (old) await sb.from('dataset_versions').update({ active: false }).eq('id', old.id);
      const { error: e2 } = await sb.from('dataset_versions').update({ active: true }).eq('id', ver.id);
      if (e2) { await sb.from('dataset_versions').delete().eq('id', ver.id); if (old) await sb.from('dataset_versions').update({ active: true }).eq('id', old.id); throw new HttpError(500, 'No se pudo activar el archivo'); }
      if (old) await sb.from('dataset_versions').delete().eq('id', old.id);
      await sb.from('erp_sources').update({ status: 'ok', last_checked_at: new Date().toISOString(), last_error: null }).eq('tenant_id', tenant);
      await audit(tenant, user, 'dataset_loaded', { dataset: ds, filename, rows: n.rows.length });
      return { ok: true, rows: n.rows.length, detail: `Se cargaron ${n.rows.length.toLocaleString('es-MX')} filas de ${DATASETS[ds].label}.` };
    }
    case 'dataset_remove': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      const ds = body.dataset as DatasetKey; if (!DATASET_KEYS.includes(ds)) throw new HttpError(400, 'Conjunto de datos inválido');
      await sb.from('dataset_versions').delete().eq('tenant_id', tenant).eq('dataset', ds).eq('active', true);
      const { count } = await sb.from('dataset_versions').select('id', { count: 'exact', head: true }).eq('tenant_id', tenant).eq('active', true);
      if (!count) await sb.from('erp_sources').update({ status: 'sin_probar', last_error: null }).eq('tenant_id', tenant).eq('type', 'files');
      await audit(tenant, user, 'dataset_removed', { dataset: ds });
      return { ok: true };
    }
    case 'llm_key_save': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      const key = String(body.api_key ?? '').trim();
      if (!looksLikeAnthropicKey(key)) throw new HttpError(400, 'Esa no parece una clave de API de Anthropic (empieza con sk-ant-).');
      try { await new AnthropicClient(key, env('ANTHROPIC_MODEL') || DEFAULT_MODEL).complete({ system: 'Responde ok.', messages: [{ role: 'user', content: 'ok' }], tools: [] }); }
      catch (e) { throw new HttpError(400, isAuthError(e) ? 'Anthropic rechazó esa clave. Revisa que esté activa y que la cuenta tenga saldo.' : 'No se pudo verificar la clave con Anthropic. Intenta de nuevo.'); }
      const { error } = await sb.from('tenant_llm').upsert({ tenant_id: tenant, key_enc: await encryptSecret(key, await encKey(), tenant), key_hint: keyHint(key), updated_at: new Date().toISOString() });
      if (error) throw new HttpError(500, 'No se pudo guardar');
      await audit(tenant, user, 'llm_key_saved', {});
      return { ok: true, hint: keyHint(key) };
    }
    case 'llm_key_remove': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      await sb.from('tenant_llm').delete().eq('tenant_id', tenant);
      await audit(tenant, user, 'llm_key_removed', {});
      return { ok: true };
    }
    case 'catalog_update': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      const col = String(body.collection ?? ''); if (!/^[A-Za-z0-9_]{1,64}$/.test(col)) throw new HttpError(400, 'Colección inválida');
      const upd: Record<string, unknown> = {};
      if (typeof body.enabled === 'boolean') upd.enabled = body.enabled;
      if (typeof body.description === 'string') upd.description = body.description.slice(0, 300);
      if (typeof body.label === 'string' && body.label.trim()) upd.label = body.label.trim().slice(0, 80);
      if (!Object.keys(upd).length) throw new HttpError(400, 'Nada que cambiar');
      const { error } = await sb.from('source_catalog').update(upd).eq('tenant_id', tenant).eq('collection', col);
      if (error) throw new HttpError(500, 'No se pudo guardar');
      await audit(tenant, user, 'catalog_updated', { collection: col });
      return { ok: true };
    }
    case 'tg_save': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      const token = String(body.token ?? '').trim(); if (!/^[0-9]{5,15}:[A-Za-z0-9_-]{30,60}$/.test(token)) throw new HttpError(400, 'Ese no parece un token de bot (se ve como 123456789:ABC...). Cópialo de @BotFather.');
      const tg = new TelegramClient(token); let me; try { me = await tg.getMe(); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : 'No se pudo verificar el bot'); }
      if (!/^[A-Za-z0-9_]{3,64}$/.test(me.username ?? '')) throw new HttpError(400, 'El bot no tiene nombre de usuario válido.');
      const secret = generarSecreto();
      try { await tg.setWebhook(`${env('SUPABASE_URL')}/functions/v1/api/telegram`, secret); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : 'No se pudo conectar el bot'); }
      const { error } = await sb.from('telegram_bots').upsert({ tenant_id: tenant, token_enc: await encryptSecret(token, await encKey(), tenant), bot_username: me.username, webhook_secret: secret });
      if (error) throw new HttpError(500, 'No se pudo guardar');
      await audit(tenant, user, 'tg_saved', { bot: me.username });
      return { ok: true, bot: me.username };
    }
    case 'tg_code': {
      const tenant = typeof body.tenant_id === 'string' ? body.tenant_id : ''; if (!tenant) throw new HttpError(400, 'Falta tenant_id');
      const user = await userFrom(req); const role = await roleOf(tenant, user); if (role !== 'admin' && role !== 'gerente') throw new HttpError(403, 'Sin permiso');
      const { data: bot } = await sb.from('telegram_bots').select('bot_username').eq('tenant_id', tenant).maybeSingle(); if (!bot) throw new HttpError(400, 'Primero conecta el bot de tu empresa (el administrador).');
      await sb.from('telegram_codes').delete().eq('tenant_id', tenant).eq('user_id', user);
      const code = generarCodigo(); const { error } = await sb.from('telegram_codes').insert({ code, tenant_id: tenant, user_id: user, expires_at: new Date(Date.now() + 10 * 60_000).toISOString() });
      if (error) throw new HttpError(500, 'No se pudo crear el código');
      return { ok: true, code, bot: bot.bot_username, url: `https://t.me/${bot.bot_username}?start=${code}`, minutos: 10 };
    }
    case 'tg_info': {
      const { tenant } = await requireAdmin(req, body.tenant_id);
      const { data: bot } = await sb.from('telegram_bots').select('bot_username').eq('tenant_id', tenant).maybeSingle();
      const { data: ls } = await sb.from('telegram_links').select('chat_id, user_id, created_at').eq('tenant_id', tenant);
      const links = []; for (const l of ls ?? []) { const { data: u } = await sb.auth.admin.getUserById(l.user_id); links.push({ chat_id: String(l.chat_id), email: u?.user?.email ?? '', created_at: l.created_at }); }
      return { ok: true, bot: bot?.bot_username ?? null, links };
    }
    case 'tg_unlink': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      if (!/^-?\d{1,15}$/.test(String(body.chat_id ?? ''))) throw new HttpError(400, 'Chat inválido');
      await sb.from('telegram_links').delete().eq('tenant_id', tenant).eq('chat_id', body.chat_id); await audit(tenant, user, 'tg_unlinked', {}); return { ok: true };
    }
    case 'tg_remove': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      const { data: bot } = await sb.from('telegram_bots').select('token_enc').eq('tenant_id', tenant).maybeSingle();
      if (bot) { try { await new TelegramClient(await decryptSecret(bot.token_enc, await encKey(), tenant)).deleteWebhook(); } catch { /* el bot ya no responde: se borra igual */ } }
      await sb.from('telegram_links').delete().eq('tenant_id', tenant); await sb.from('telegram_codes').delete().eq('tenant_id', tenant); await sb.from('telegram_bots').delete().eq('tenant_id', tenant);
      await audit(tenant, user, 'tg_removed', {}); return { ok: true };
    }
    case 'ingest_token': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      const { data: cur } = await sb.from('erp_sources').select('type').eq('tenant_id', tenant).maybeSingle();
      if (cur?.type !== 'agente_local') throw new HttpError(400, 'Primero elige un sistema con agente local.');
      const t = await newIngestToken(tenant); await audit(tenant, user, 'ingest_token_rotated', {});
      return { ok: true, token: t.token, hint: t.hint };
    }
    case 'ingest_info': {
      const { tenant } = await requireAdmin(req, body.tenant_id);
      const { data: tk } = await sb.from('ingest_tokens').select('hint').eq('tenant_id', tenant).maybeSingle();
      const { data: m } = await sb.from('ingest_meta').select('collection, row_count, truncated, pushed_at').eq('tenant_id', tenant).eq('complete', true).order('collection');
      return { ok: true, hint: tk?.hint ?? null, tablas: m ?? [] };
    }
    case 'ingest_put': {
      // Sin sesión de usuario: lo llama el agente local con su llave. Sólo escribe en las tablas de envío de SU empresa y sólo si la fuente es un agente local.
      const token = typeof body.token === 'string' ? body.token : ''; if (!/^mir_[A-Za-z0-9_-]{20,80}$/.test(token)) throw new HttpError(401, 'Llave inválida');
      const { data: tk } = await sb.from('ingest_tokens').select('tenant_id').eq('token_hash', await sha256(token)).maybeSingle();
      if (!tk) throw new HttpError(401, 'Llave inválida o revocada');
      const tenant = tk.tenant_id as string;
      const { data: src } = await sb.from('erp_sources').select('type').eq('tenant_id', tenant).maybeSingle();
      if (src?.type !== 'agente_local') throw new HttpError(409, 'Esta empresa ya no usa el agente local');
      let lote; try { lote = validarLote(body); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : 'Lote inválido'); }
      const { data: m } = await sb.from('ingest_meta').select('row_count').eq('tenant_id', tenant).eq('collection', lote.coleccion).maybeSingle();
      if (lote.parte === 0) {
        if (!m) { const { count } = await sb.from('ingest_meta').select('collection', { count: 'exact', head: true }).eq('tenant_id', tenant); if ((count ?? 0) >= MAX_COLECCIONES) throw new HttpError(400, `Máximo ${MAX_COLECCIONES} tablas.`); }
        await sb.from('ingest_rows').delete().eq('tenant_id', tenant).eq('collection', lote.coleccion);
        const { error } = await sb.from('ingest_meta').upsert({ tenant_id: tenant, collection: lote.coleccion, row_count: 0, truncated: false, pushed_at: new Date().toISOString(), complete: false });
        if (error) throw new HttpError(500, 'No se pudo guardar');
      } else if (!m) throw new HttpError(400, 'Falta la primera parte de esta tabla.');
      const have = lote.parte === 0 ? 0 : m!.row_count;
      if (have + lote.filas.length > MAX_FILAS_COLECCION) throw new HttpError(400, `Máximo ${MAX_FILAS_COLECCION} filas por tabla.`);
      for (let i = 0; i < lote.filas.length; i += 500) {
        const { error } = await sb.from('ingest_rows').insert(lote.filas.slice(i, i + 500).map((data) => ({ tenant_id: tenant, collection: lote.coleccion, data })));
        if (error) throw new HttpError(500, 'No se pudieron guardar las filas');
      }
      limpiarCache(tenant);
      await sb.from('ingest_meta').update({ row_count: have + lote.filas.length, ...(lote.ultima ? { complete: true, truncated: lote.truncado, pushed_at: new Date().toISOString() } : {}) }).eq('tenant_id', tenant).eq('collection', lote.coleccion);
      return { ok: true };
    }
    case 'erp_test': { const { tenant, user } = await requireAdmin(req, body.tenant_id); return erpTest(tenant, user); }
    case 'knowledge_add': {
      const { tenant, user } = await requireAdmin(req, body.tenant_id);
      const kind = body.kind === 'url' ? 'url' : 'text';
      let content: string, title = String(body.title ?? '').slice(0, 200), url: string | null = null;
      if (kind === 'url') { url = safeUrl(body.url).toString(); title ||= url; }
      else { content = String(body.text ?? ''); if (!content.trim()) throw new HttpError(400, 'Texto vacío'); title ||= 'Texto'; }
      const { data: src, error } = await sb.from('knowledge_sources').insert({ tenant_id: tenant, kind, title, url }).select('id').single();
      if (error) throw new HttpError(500, 'No se pudo guardar');
      try {
        if (kind === 'url') content = await fetchPageText(url!);
        const chunks = chunkText(content!.slice(0, 200_000));
        if (!chunks.length) throw new Error('No se encontró texto en la fuente');
        const { error: e2 } = await sb.from('knowledge_chunks').insert(chunks.map((c) => ({ tenant_id: tenant, source_id: src.id, content: c })));
        if (e2) throw new Error('No se pudo indexar');
        await audit(tenant, user, 'knowledge_added', { kind, url, chunks: chunks.length });
        return { ok: true, chunks: chunks.length };
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Error';
        await sb.from('knowledge_sources').update({ status: 'error', error: msg.slice(0, 300) }).eq('id', src.id);
        return { ok: false, detail: msg };
      }
    }
    default: throw new HttpError(400, 'Acción desconocida');
  }
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
  const path = new URL(req.url).pathname;
  if (path.endsWith('/widget.js') && req.method === 'GET') {
    return new Response(WIDGET_JS, { headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } });
  }
  if (path.endsWith('/whatsapp')) return whatsappWebhook(req);
  if (path.endsWith('/telegram')) return telegramWebhook(req);
  try {
    const out = await route(req, origin);
    return Response.json(out, { headers: cors(origin) });
  } catch (e) {
    if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status, headers: cors(origin) });
    console.error('unhandled', e instanceof Error ? e.message : e);
    return Response.json({ error: 'Error interno' }, { status: 500, headers: cors(origin) });
  }
});
