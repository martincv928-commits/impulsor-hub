// Funciones puras del agente local de Mirador (se prueban con vitest). SÓLO LECTURA: lo único que arma consultas es selectDe(), y siempre es un SELECT.
const SENSIBLE = /(pass(word)?|contrase|token|secret|api[_-]?key|llave|clave_?(acceso|privada)|\bnip\b|\bpin\b|csd|\bfiel\b|efirma|private|credencial|hash|otp|totp|2fa)/i;
const BINARIOS = new Set(['binary', 'varbinary', 'image', 'timestamp', 'rowversion', 'geography', 'geometry', 'hierarchyid', 'sql_variant', 'xml']);

/** ¿Esta columna puede tener credenciales? Nunca se lee. */
export const esSensible = (nombre) => SENSIBLE.test(nombre);
export const esBinario = (tipo) => BINARIOS.has(String(tipo).toLowerCase());
/** Columnas que sí se envían (sin credenciales ni binarios). */
export const columnasUtiles = (cols) => cols.filter((c) => !esSensible(c.COLUMN_NAME) && !esBinario(c.DATA_TYPE)).map((c) => c.COLUMN_NAME);
/** Nombre de colección en Mirador: dbo.admClientes → admClientes; otro esquema → esquema_tabla. */
export function nombreColeccion(esquema, tabla) {
  const base = String(esquema).toLowerCase() === 'dbo' ? tabla : `${esquema}_${tabla}`;
  return base.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64);
}
const q = (id) => '[' + String(id).replace(/]/g, ']]') + ']';
/** ÚNICA consulta que arma el agente: un SELECT con tope. Los nombres vienen del catálogo de la base y se escapan. */
export function selectDe(esquema, tabla, columnas, max) {
  if (!columnas.length) throw new Error('sin columnas');
  return `SELECT TOP (${Math.max(1, Math.floor(Number(max)))}) ${columnas.map(q).join(', ')} FROM ${q(esquema)}.${q(tabla)}`;
}
/** Valor listo para JSON. Binarios se descartan; fechas a ISO; bigint a texto. */
export function valor(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === 'bigint') return String(v);
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.trim().slice(0, 500);
  return undefined; // Buffer u objetos raros
}
export function fila(registro, columnas) {
  const o = {};
  for (const c of columnas) { const x = valor(registro[c]); if (x !== undefined) o[c] = x; }
  return o;
}
export function lotes(lista, n) { const out = []; for (let i = 0; i < lista.length; i += n) out.push(lista.slice(i, i + n)); return out.length ? out : [[]]; }
export function validarConfig(c) {
  const e = [];
  if (!c || typeof c !== 'object') return ['config.json vacío o inválido'];
  if (!/^https:\/\//.test(c.url ?? '')) e.push('url: debe ser la dirección https que te dio Mirador');
  if (!/^mir_[A-Za-z0-9_-]{20,}$/.test(c.token ?? '')) e.push('token: debe ser la llave que te dio Mirador (empieza con mir_)');
  const s = c.sql ?? {};
  for (const k of ['server', 'database', 'user', 'password']) if (!s[k]) e.push(`sql.${k}: falta`);
  return e;
}
