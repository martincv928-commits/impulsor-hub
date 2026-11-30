// Motor de datos universal: cualquier sistema se reduce a "colecciones" de filas. Sólo lectura.
export type FieldType = 'texto' | 'numero' | 'fecha' | 'logico' | 'lista';
export interface FieldInfo { name: string; type: FieldType; sample?: string }
export interface CollectionInfo { name: string; label: string; description: string; count: number; fields: FieldInfo[] }
export type Row = Record<string, unknown>;
export interface FetchResult { rows: Row[]; truncated: boolean }

/** Contrato que cumple cualquier sistema conectado (por receta, SQL, Odoo, archivos…). Sólo métodos de lectura. */
export interface DataSource {
  /** Texto corto que se cita como fuente en cada respuesta, p. ej. "Ventrolia (consulta en vivo)". */
  readonly label: string;
  ping(): Promise<{ ok: true; detail: string }>;
  /** Lista las colecciones con datos y sus campos (a partir de una muestra). */
  discover(): Promise<CollectionInfo[]>;
  /** Trae las filas de una colección (con tope). */
  fetch(collection: string, o?: { limit?: number }): Promise<FetchResult>;
}

/** Campos que nunca se muestran ni se consultan (credenciales, llaves, claves de acceso). */
const SENSITIVE = /(pass(word)?|contrase|token|secret|api[_-]?key|llave|clave_?(acceso|privada)|\bnip\b|\bpin\b|csd|\bfiel\b|efirma|private|credencial|hash|otp|totp|2fa)/i;
export const isSensitiveField = (name: string): boolean => SENSITIVE.test(name);
/** Quita campos sensibles de una fila (a cualquier profundidad). */
export function stripSensitive(v: unknown, depth = 0): unknown {
  if (Array.isArray(v)) return depth > 4 ? v : v.map((x) => stripSensitive(x, depth + 1));
  if (v && typeof v === 'object') {
    if (depth > 4) return v;
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Row)) if (!isSensitiveField(k)) o[k] = stripSensitive(x, depth + 1);
    return o;
  }
  return v;
}
