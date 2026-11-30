// Receta declarativa para conectar sistemas que exponen una API REST con documentos/filas (p. ej. PostgREST/Supabase).
// Agregar un sistema nuevo = escribir una receta (datos), no código. SÓLO LECTURA: únicamente GET (y el POST de inicio de sesión).
import { getPath } from '../mapping.ts';
import { assertSafeUrl } from '../net.ts';
import type { CollectionInfo, DataSource, FetchResult, FieldInfo, FieldType, Row } from './types.ts';
import { isSensitiveField, stripSensitive } from './types.ts';

export interface Receta {
  id: string; nombre: string;
  /** Dirección base https del sistema. */
  base_url: string;
  /** Encabezados fijos y PÚBLICOS (p. ej. la llave publicable de Supabase). Nunca credenciales. */
  encabezados?: Record<string, string>;
  /** Datos que se piden a la empresa al conectar (la contraseña se guarda cifrada). */
  credenciales: { clave: string; etiqueta: string; secreto?: boolean }[];
  login?: { ruta: string; query?: Record<string, string>; cuerpo: Record<string, string>; token_ruta: string };
  /** Peticiones previas para obtener variables (p. ej. el id de la empresa). */
  contexto?: { ruta: string; guardar: Record<string, string> }[];
  colecciones: string[];
  etiquetas?: Record<string, string>; descripciones?: Record<string, string>;
  leer: { ruta: string; doc_ruta?: string; id_ruta?: string; tamano_pagina: number; max_filas: number; muestra: number };
}

const VAR = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)((?:\|[a-z]+)*)\s*\}\}/g;
/** Sustituye {{var|lower|trim|raw}}; en rutas URL-codifica el valor salvo |raw. Variable desconocida = error. */
export function plantilla(s: string, vars: Record<string, string>, url: boolean): string {
  return s.replace(VAR, (_m, name: string, filters: string) => {
    if (!(name in vars)) throw new Error(`La receta usa la variable "${name}" que no existe.`);
    let v = String(vars[name]); const fs = filters.split('|').filter(Boolean);
    for (const f of fs) { if (f === 'lower') v = v.toLowerCase(); else if (f === 'trim') v = v.trim(); else if (f !== 'raw') throw new Error(`Filtro desconocido "${f}" en la receta.`); }
    return url && !fs.includes('raw') ? encodeURIComponent(v) : v;
  });
}

const NAME = /^[a-z0-9_]{1,64}$/i;
const relPath = (p: unknown, w: string): string => { if (typeof p !== 'string' || !p.startsWith('/') || p.startsWith('//') || p.includes('..') || /[\s\\]/.test(p.replace(/\{\{[^}]*\}\}/g, ''))) throw new Error(`${w}: la ruta debe empezar con "/" y no llevar espacios.`); return p; };
export function validarReceta(raw: unknown): Receta {
  const r = raw as any; if (!r || typeof r !== 'object') throw new Error('Receta inválida.');
  if (typeof r.id !== 'string' || !NAME.test(r.id)) throw new Error('La receta necesita un "id" corto (letras, números o _).');
  const base = assertSafeUrl(String(r.base_url ?? '').trim());
  const out: Receta = { id: r.id, nombre: String(r.nombre ?? r.id).slice(0, 80), base_url: base.origin + base.pathname.replace(/\/+$/, ''), credenciales: [], colecciones: [], leer: { ruta: '', tamano_pagina: 0, max_filas: 0, muestra: 0 } };
  if (r.encabezados) { for (const [k, v] of Object.entries<any>(r.encabezados)) { if (!/^[A-Za-z0-9-]{1,40}$/.test(k) || ['host', 'cookie', 'authorization'].includes(k.toLowerCase()) || typeof v !== 'string' || v.length > 300) throw new Error(`Encabezado no permitido: ${k}`); } out.encabezados = r.encabezados; }
  if (!Array.isArray(r.credenciales) || r.credenciales.length > 6) throw new Error('La receta debe listar las credenciales a pedir (máx. 6).');
  out.credenciales = r.credenciales.map((c: any) => { if (!NAME.test(String(c?.clave))) throw new Error('Credencial inválida.'); return { clave: c.clave, etiqueta: String(c.etiqueta ?? c.clave).slice(0, 60), secreto: !!c.secreto }; });
  const vars = new Set(out.credenciales.map((c) => c.clave));
  if (r.login) { out.login = { ruta: relPath(r.login.ruta, 'login'), query: r.login.query, cuerpo: r.login.cuerpo ?? {}, token_ruta: String(r.login.token_ruta ?? '') }; if (!out.login.token_ruta) throw new Error('login: falta token_ruta.'); }
  if (r.contexto) { if (!Array.isArray(r.contexto) || r.contexto.length > 4) throw new Error('contexto inválido (máx. 4).'); out.contexto = r.contexto.map((c: any) => { for (const [k, p] of Object.entries<any>(c.guardar ?? {})) { if (!NAME.test(k) || typeof p !== 'string') throw new Error('contexto: variable inválida.'); vars.add(k); } return { ruta: relPath(c.ruta, 'contexto'), guardar: c.guardar }; }); }
  if (!Array.isArray(r.colecciones) || !r.colecciones.length || r.colecciones.length > 300 || !r.colecciones.every((c: any) => NAME.test(String(c)))) throw new Error('La receta debe listar sus colecciones (1 a 300, nombres simples).');
  out.colecciones = r.colecciones; out.etiquetas = r.etiquetas; out.descripciones = r.descripciones;
  const l = r.leer; if (!l) throw new Error('Falta "leer".');
  out.leer = { ruta: relPath(l.ruta, 'leer'), doc_ruta: l.doc_ruta, id_ruta: l.id_ruta, tamano_pagina: Math.min(Math.max(Number(l.tamano_pagina) || 500, 10), 1000), max_filas: Math.min(Math.max(Number(l.max_filas) || 5000, 100), 20000), muestra: Math.min(Math.max(Number(l.muestra) || 25, 5), 100) };
  // Toda variable usada debe existir (credenciales, contexto o las propias de lectura).
  const known = new Set([...vars, 'coleccion', 'limite', 'desplazamiento']);
  for (const t of [out.leer.ruta, ...Object.values(out.login?.cuerpo ?? {}), ...Object.values(out.login?.query ?? {}), ...(out.contexto ?? []).map((c) => c.ruta)]) for (const m of String(t).matchAll(VAR)) if (!known.has(m[1])) throw new Error(`La receta usa la variable "${m[1]}" sin definirla.`);
  return out;
}

const tipoDe = (vals: unknown[]): FieldType => {
  const v = vals.filter((x) => x != null && x !== '');
  if (!v.length) return 'texto';
  if (v.every((x) => typeof x === 'boolean')) return 'logico';
  if (v.every((x) => Array.isArray(x))) return 'lista';
  if (v.every((x) => (typeof x === 'number') || (typeof x === 'string' && /^-?\d+(\.\d+)?$/.test(x)))) return 'numero';
  if (v.every((x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}/.test(x))) return 'fecha';
  return 'texto';
};
/** Campos (aplanando objetos hasta 2 niveles con punto) a partir de una muestra de documentos. */
export function inferirCampos(docs: Row[]): FieldInfo[] {
  const cols = new Map<string, unknown[]>();
  const walk = (o: Row, pre: string, depth: number) => {
    for (const [k, v] of Object.entries(o)) {
      if (isSensitiveField(k)) continue;
      const name = pre + k;
      if (v && typeof v === 'object' && !Array.isArray(v)) { if (depth < 2) walk(v as Row, name + '.', depth + 1); continue; }
      (cols.get(name) ?? cols.set(name, []).get(name)!).push(v);
    }
  };
  for (const d of docs) walk(d, '', 0);
  return [...cols.entries()].slice(0, 60).map(([name, vals]) => {
    const s = vals.find((x) => x != null && x !== ''); const sample = s === undefined ? undefined : (Array.isArray(s) ? `[${s.length} elementos]` : String(s)).slice(0, 40);
    return { name, type: tipoDe(vals), ...(sample ? { sample } : {}) };
  });
}

export class RestDocSource implements DataSource {
  private token: string | null = null; private ctx: Record<string, string> = {}; private ready = false;
  readonly label: string;
  constructor(private r: Receta, private creds: Record<string, string>, private fetcher: typeof fetch = fetch) {
    this.label = `${r.nombre} (consulta en vivo)`; assertSafeUrl(r.base_url);
  }
  private async http(path: string, init: { method?: 'GET' | 'POST'; body?: unknown; auth?: boolean } = {}): Promise<any> {
    const headers: Record<string, string> = { accept: 'application/json', ...(this.r.encabezados ?? {}) };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.auth !== false && this.token) headers.authorization = `Bearer ${this.token}`;
    let res: Response;
    try { res = await this.fetcher(this.r.base_url + path, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), redirect: 'error', signal: AbortSignal.timeout(30000) }); }
    catch { throw new Error(`No se pudo conectar con ${this.r.nombre}. Revisa tu conexión e inténtalo de nuevo.`); }
    if (res.status === 400 || res.status === 401 || res.status === 403) throw new Error(`${this.r.nombre} rechazó el acceso. Revisa el código de empresa, el usuario y la contraseña (el usuario no debe tener verificación en dos pasos).`);
    if (res.status === 429) throw new Error(`${this.r.nombre} limitó las consultas. Intenta de nuevo en unos minutos.`);
    if (!res.ok) throw new Error(`${this.r.nombre} respondió con error ${res.status}.`);
    const txt = await res.text(); if (txt.length > 8_000_000) throw new Error('Una respuesta fue demasiado grande.');
    try { return JSON.parse(txt); } catch { throw new Error(`${this.r.nombre} no devolvió datos válidos.`); }
  }
  private async prepare() {
    if (this.ready) return;
    const vars = { ...this.creds };
    if (this.r.login) {
      let ruta = this.r.login.ruta; const q = this.r.login.query;
      if (q) ruta += '?' + Object.entries(q).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
      const body = Object.fromEntries(Object.entries(this.r.login.cuerpo).map(([k, v]) => [k, plantilla(v, vars, false)]));
      const j = await this.http(ruta, { method: 'POST', body, auth: false });
      const t = getPath(j, this.r.login.token_ruta); if (typeof t !== 'string' || !t) throw new Error(`${this.r.nombre} no entregó una sesión. Revisa tus datos de acceso.`);
      this.token = t;
    }
    for (const c of this.r.contexto ?? []) {
      const j = await this.http(plantilla(c.ruta, vars, true));
      for (const [k, p] of Object.entries(c.guardar)) { const v = getPath(j, p); if (v == null || v === '') throw new Error('No se encontró la empresa con esos datos. Revisa el código de empresa.'); vars[k] = String(v); }
    }
    this.ctx = vars; this.ready = true;
  }
  private url(col: string, limit: number, offset: number) { return plantilla(this.r.leer.ruta, { ...this.ctx, coleccion: col, limite: String(limit), desplazamiento: String(offset) }, true); }
  private toRows(arr: unknown): Row[] {
    if (!Array.isArray(arr)) throw new Error('La respuesta no tiene el formato esperado.');
    return arr.map((x: any) => {
      const doc = this.r.leer.doc_ruta ? getPath(x, this.r.leer.doc_ruta) : x; const id = this.r.leer.id_ruta ? getPath(x, this.r.leer.id_ruta) : undefined;
      const base = doc && typeof doc === 'object' ? (stripSensitive(doc) as Row) : { valor: doc };
      return id === undefined ? base : { _id: id, ...base };
    });
  }
  async ping() { await this.prepare(); return { ok: true as const, detail: `Conectado a ${this.r.nombre}.` }; }
  async discover(): Promise<CollectionInfo[]> {
    await this.prepare(); const out: CollectionInfo[] = []; const names = this.r.colecciones; const sample = this.r.leer.muestra;
    for (let i = 0; i < names.length; i += 6) {
      const part = await Promise.all(names.slice(i, i + 6).map(async (n) => { try { return { n, rows: this.toRows(await this.http(this.url(n, sample, 0))) }; } catch (e) { if ((e as Error).message.includes('rechazó')) throw e; return { n, rows: [] as Row[] }; } }));
      for (const { n, rows } of part) if (rows.length) out.push({ name: n, label: this.r.etiquetas?.[n] ?? n.replace(/_/g, ' '), description: this.r.descripciones?.[n] ?? '', count: rows.length, fields: inferirCampos(rows) });
    }
    return out;
  }
  async fetch(collection: string, o: { limit?: number } = {}): Promise<FetchResult> {
    if (!this.r.colecciones.includes(collection)) throw new Error(`La colección "${collection}" no existe en esta conexión.`);
    await this.prepare(); const max = Math.min(o.limit ?? this.r.leer.max_filas, this.r.leer.max_filas); const page = this.r.leer.tamano_pagina;
    const rows: Row[] = []; let truncated = false;
    for (let off = 0; off < max; off += page) {
      const got = this.toRows(await this.http(this.url(collection, Math.min(page, max - off), off)));
      rows.push(...got); if (got.length < Math.min(page, max - off)) break;
      if (rows.length >= max) { truncated = true; break; }
    }
    return { rows, truncated };
  }
}
