// Consultas estructuradas sobre filas (filtros, uniones, agrupación, sumas…). DETERMINÍSTICO: las cifras las calcula este código con Decimal, nunca el modelo.
import Decimal from 'decimal.js';
import { getPath } from '../mapping.ts';
import type { Row } from './types.ts';

export type Op = 'igual' | 'distinto' | 'mayor' | 'mayor_igual' | 'menor' | 'menor_igual' | 'contiene' | 'empieza' | 'en' | 'entre' | 'vacio' | 'no_vacio';
export const OPS: Op[] = ['igual', 'distinto', 'mayor', 'mayor_igual', 'menor', 'menor_igual', 'contiene', 'empieza', 'en', 'entre', 'vacio', 'no_vacio'];
export type MetricaOp = 'suma' | 'conteo' | 'promedio' | 'minimo' | 'maximo' | 'conteo_distinto';
export const METRICAS: MetricaOp[] = ['suma', 'conteo', 'promedio', 'minimo', 'maximo', 'conteo_distinto'];
export interface Filtro { campo: string; op: Op; valor?: unknown; valor2?: unknown }
export interface Metrica { op: MetricaOp; campo?: string; alias?: string }
export interface Union { coleccion: string; local: string; remoto: string; prefijo?: string; campos?: string[] }
export interface Consulta {
  coleccion: string; filtros?: Filtro[]; unir?: Union[]; agrupar_por?: string[]; metricas?: Metrica[];
  columnas?: string[]; ordenar?: { campo: string; dir?: 'asc' | 'desc' }[]; limite?: number;
}
export interface Resultado {
  columnas: string[]; filas: Record<string, string>[]; total_filas: number; mostradas: number; truncado: boolean;
  /** Filas con valor no numérico que se ignoraron en sumas/promedios (para avisarlo). */
  ignoradas: number; notas: string[];
}
export const MAX_FILAS_SALIDA = 500, DEFAULT_FILAS = 50;

export class QueryError extends Error {}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
/** Lee un campo; acepta nombres con punto ("cliente.nombre") y claves literales con punto (campos unidos). */
export function get(row: Row, path: string): unknown {
  if (Object.prototype.hasOwnProperty.call(row, path)) return row[path];
  return getPath(row, path);
}
const empty = (v: unknown) => v == null || (typeof v === 'string' && v.trim() === '');
export function num(v: unknown): Decimal | null {
  if (typeof v === 'number') return Number.isFinite(v) ? new Decimal(String(v)) : null;
  if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return new Decimal(v.trim());
  return null;
}
const text = (v: unknown): string => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const ISO = /^(\d{4})-(\d{2})-(\d{2})/;

/** "fecha:mes" → clave de periodo. Unidades: dia, mes, trimestre, anio. */
function bucket(v: unknown, unit: string): string {
  const m = ISO.exec(text(v)); if (!m) return '(sin fecha)';
  if (unit === 'dia') return `${m[1]}-${m[2]}-${m[3]}`;
  if (unit === 'mes') return `${m[1]}-${m[2]}`;
  if (unit === 'anio') return m[1];
  if (unit === 'trimestre') return `${m[1]}-T${Math.ceil(Number(m[2]) / 3)}`;
  throw new QueryError(`Periodo desconocido "${unit}" (usa dia, mes, trimestre o anio).`);
}
function keyOf(row: Row, campo: string): string {
  const i = campo.lastIndexOf(':');
  if (i > 0 && ['dia', 'mes', 'trimestre', 'anio'].includes(campo.slice(i + 1))) return bucket(get(row, campo.slice(0, i)), campo.slice(i + 1));
  const v = get(row, campo); return empty(v) ? '(vacío)' : text(v);
}

function compare(a: unknown, b: unknown): number {
  const x = num(a), y = num(b);
  if (x && y) return x.comparedTo(y);
  const sa = text(a), sb = text(b);
  if (ISO.test(sa) && ISO.test(sb)) return sa.slice(0, 10) < sb.slice(0, 10) ? -1 : sa.slice(0, 10) > sb.slice(0, 10) ? 1 : 0;
  return fold(sa).localeCompare(fold(sb));
}
/** Orden para listados: los valores numéricos van antes que los no numéricos (en ambos sentidos); vacíos al final. */
function cmpSort(a: unknown, b: unknown, dir?: 'asc' | 'desc'): number {
  const ea = empty(a), eb = empty(b); if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1;
  const na = num(a) !== null, nb = num(b) !== null; if (na !== nb) return na ? -1 : 1;
  const c = compare(a, b); return dir === 'desc' ? -c : c;
}
/** Para mayor/menor/entre: si el valor de referencia es número o fecha, el campo también debe serlo (si no, no cuenta). */
function comparable(v: unknown, ref: unknown): boolean {
  if (num(ref) !== null) return num(v) !== null;
  if (ISO.test(text(ref))) return ISO.test(text(v));
  return true;
}
function matches(row: Row, f: Filtro): boolean {
  const v = get(row, f.campo);
  if (['mayor', 'mayor_igual', 'menor', 'menor_igual', 'entre'].includes(f.op) && (!comparable(v, f.valor) || (f.op === 'entre' && !comparable(v, f.valor2)))) return false;
  switch (f.op) {
    case 'vacio': return empty(v);
    case 'no_vacio': return !empty(v);
    case 'igual': return !empty(v) && compare(v, f.valor) === 0;
    case 'distinto': return empty(v) || compare(v, f.valor) !== 0;
    case 'mayor': return !empty(v) && compare(v, f.valor) > 0;
    case 'mayor_igual': return !empty(v) && compare(v, f.valor) >= 0;
    case 'menor': return !empty(v) && compare(v, f.valor) < 0;
    case 'menor_igual': return !empty(v) && compare(v, f.valor) <= 0;
    case 'entre': return !empty(v) && compare(v, f.valor) >= 0 && compare(v, f.valor2) <= 0;
    case 'contiene': return fold(text(v)).includes(fold(text(f.valor)));
    case 'empieza': return fold(text(v)).startsWith(fold(text(f.valor)));
    case 'en': return Array.isArray(f.valor) && f.valor.some((x) => !empty(v) && compare(v, x) === 0);
  }
}

export function validarConsulta(q: Consulta): void {
  if (!q || typeof q.coleccion !== 'string' || !q.coleccion) throw new QueryError('Falta la colección.');
  for (const f of q.filtros ?? []) {
    if (!f || typeof f.campo !== 'string' || !OPS.includes(f.op)) throw new QueryError(`Filtro inválido (operadores: ${OPS.join(', ')}).`);
    if (f.op === 'entre' && (f.valor === undefined || f.valor2 === undefined)) throw new QueryError('El filtro "entre" necesita valor y valor2.');
    if (f.op === 'en' && !Array.isArray(f.valor)) throw new QueryError('El filtro "en" necesita una lista en valor.');
  }
  for (const m of q.metricas ?? []) {
    if (!m || !METRICAS.includes(m.op)) throw new QueryError(`Métrica inválida (usa ${METRICAS.join(', ')}).`);
    if (m.op !== 'conteo' && !m.campo) throw new QueryError(`La métrica "${m.op}" necesita un campo.`);
  }
  if ((q.unir?.length ?? 0) > 3) throw new QueryError('Máximo 3 uniones por consulta.');
  for (const u of q.unir ?? []) if (!u?.coleccion || !u.local || !u.remoto) throw new QueryError('Cada unión necesita coleccion, local y remoto.');
}

/** Ejecuta la consulta sobre `rows`. `otras` trae las colecciones necesarias para las uniones. */
export function ejecutarConsulta(rows: Row[], q: Consulta, otras: Record<string, Row[]> = {}): Resultado {
  validarConsulta(q);
  const notas: string[] = [];
  let data: Row[] = rows;
  for (const u of q.unir ?? []) {
    const remote = otras[u.coleccion]; if (!remote) throw new QueryError(`No se cargó la colección "${u.coleccion}" para la unión.`);
    const idx = new Map<string, Row>(); for (const r of remote) { const k = text(get(r, u.remoto)); if (k && !idx.has(k)) idx.set(k, r); }
    const pre = u.prefijo ?? u.coleccion; let sinPar = 0;
    data = data.map((r) => {
      const m = idx.get(text(get(r, u.local))); if (!m) { sinPar++; return r; }
      const out: Row = { ...r };
      const keys = u.campos?.length ? u.campos : Object.keys(m).filter((k) => typeof m[k] !== 'object' || m[k] === null);
      for (const k of keys) out[`${pre}.${k}`] = get(m, k);
      return out;
    });
    if (sinPar) notas.push(`${sinPar} fila(s) no encontraron pareja en "${u.coleccion}" (se dejaron sin esos datos).`);
  }
  for (const f of q.filtros ?? []) data = data.filter((r) => matches(r, f));
  const lim = Math.min(Math.max(Math.floor(Number(q.limite) || DEFAULT_FILAS), 1), MAX_FILAS_SALIDA);
  let ignoradas = 0;

  const grouped = (q.agrupar_por?.length ?? 0) > 0 || (q.metricas?.length ?? 0) > 0;
  if (!grouped) {
    const cols = q.columnas?.length ? q.columnas : Object.keys(data[0] ?? {}).filter((k) => typeof data[0][k] !== 'object' || data[0][k] === null).slice(0, 12);
    let out = data;
    if (q.ordenar?.length) out = [...out].sort((a, b) => { for (const o of q.ordenar!) { const c = cmpSort(get(a, o.campo), get(b, o.campo), o.dir); if (c) return c; } return 0; });
    const shown = out.slice(0, lim);
    return { columnas: cols, filas: shown.map((r) => Object.fromEntries(cols.map((c) => [c, text(get(r, c))]))), total_filas: out.length, mostradas: shown.length, truncado: out.length > shown.length, ignoradas, notas };
  }

  const by = q.agrupar_por ?? []; const mets = (q.metricas?.length ? q.metricas : [{ op: 'conteo' as MetricaOp }]);
  type Acc = { keys: string[]; n: number; sums: (Decimal | null)[]; cnt: number[]; mins: (unknown)[]; maxs: (unknown)[]; sets: Set<string>[] };
  const groups = new Map<string, Acc>();
  for (const r of data) {
    const keys = by.map((c) => keyOf(r, c)); const gk = keys.join('\u0000');
    let g = groups.get(gk);
    if (!g) { g = { keys, n: 0, sums: mets.map(() => null), cnt: mets.map(() => 0), mins: mets.map(() => undefined), maxs: mets.map(() => undefined), sets: mets.map(() => new Set<string>()) }; groups.set(gk, g); }
    g.n++;
    mets.forEach((m, i) => {
      const v = m.campo ? get(r, m.campo) : undefined;
      if (m.op === 'conteo') { if (!m.campo || !empty(v)) g!.cnt[i]++; return; }
      if (m.op === 'conteo_distinto') { if (!empty(v)) g!.sets[i].add(text(v)); return; }
      if (empty(v)) return;
      if (m.op === 'suma' || m.op === 'promedio') { const d = num(v); if (!d) { ignoradas++; return; } g!.sums[i] = (g!.sums[i] ?? new Decimal(0)).plus(d); g!.cnt[i]++; return; }
      if (g!.mins[i] === undefined || compare(v, g!.mins[i]) < 0) g!.mins[i] = v;
      if (g!.maxs[i] === undefined || compare(v, g!.maxs[i]) > 0) g!.maxs[i] = v;
    });
  }
  const names = mets.map((m) => m.alias || (m.campo ? `${m.op}_${m.campo}` : m.op));
  const rowsOut = [...groups.values()].map((g) => {
    const o: Record<string, string> = {}; by.forEach((c, i) => { o[c] = g.keys[i]; });
    mets.forEach((m, i) => {
      o[names[i]] = m.op === 'conteo' ? String(g.cnt[i]) : m.op === 'conteo_distinto' ? String(g.sets[i].size)
        : m.op === 'suma' ? (g.sums[i] ?? new Decimal(0)).toFixed(2) : m.op === 'promedio' ? (g.sums[i] && g.cnt[i] ? g.sums[i]!.div(g.cnt[i]).toFixed(2) : '')
        : m.op === 'minimo' ? text(g.mins[i]) : text(g.maxs[i]);
    });
    return o;
  });
  const cols = [...by, ...names];
  const ord = q.ordenar?.length ? q.ordenar : by.length && by.every((c) => c.includes(':')) ? by.map((c) => ({ campo: c, dir: 'asc' as const })) : [{ campo: names[0], dir: 'desc' as const }];
  rowsOut.sort((a, b) => { for (const o of ord) { const c = cmpSort(a[o.campo] ?? '', b[o.campo] ?? '', o.dir); if (c) return c; } return 0; });
  const shown = rowsOut.slice(0, lim);
  if (ignoradas) notas.push(`${ignoradas} valor(es) no numéricos se ignoraron en sumas o promedios.`);
  return { columnas: cols, filas: shown, total_filas: rowsOut.length, mostradas: shown.length, truncado: rowsOut.length > shown.length, ignoradas, notas };
}
