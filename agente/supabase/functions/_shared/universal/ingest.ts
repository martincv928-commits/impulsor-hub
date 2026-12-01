// Fuente de datos enviados por un agente local (CONTPAQi y cualquier sistema con SQL Server en la computadora del cliente).
// El agente sólo LEE su base y EMPUJA filas a Mirador; Mirador nunca se conecta a la computadora del cliente. Los datos NO son en vivo: reflejan el último envío.
import type { CollectionInfo, DataSource, FetchResult, Row } from './types.ts';
import { stripSensitive } from './types.ts';
import { inferirCampos } from './profile.ts';

export const MAX_LOTE_FILAS = 1000, MAX_FILAS_COLECCION = 20000, MAX_COLECCIONES = 300, MAX_LOTE_BYTES = 3_000_000;
const COL = /^[A-Za-z0-9_]{1,64}$/;

export interface Lote { coleccion: string; parte: number; ultima: boolean; truncado: boolean; filas: Row[] }
/** Valida un lote que llega del agente. Lanza Error con mensaje en español; limpia campos sensibles aunque el agente no lo haya hecho. */
export function validarLote(raw: unknown): Lote {
  const b = raw as any; if (!b || typeof b !== 'object') throw new Error('Lote inválido.');
  if (typeof b.coleccion !== 'string' || !COL.test(b.coleccion)) throw new Error('Nombre de colección inválido (letras, números y _; máx. 64).');
  if (!Number.isInteger(b.parte) || b.parte < 0 || b.parte > 100) throw new Error('Número de parte inválido.');
  if (!Array.isArray(b.filas) || b.filas.length > MAX_LOTE_FILAS) throw new Error(`Cada envío admite hasta ${MAX_LOTE_FILAS} filas.`);
  const filas = b.filas.map((f: unknown) => { if (!f || typeof f !== 'object' || Array.isArray(f)) throw new Error('Cada fila debe ser un objeto.'); return stripSensitive(f) as Row; });
  return { coleccion: b.coleccion, parte: b.parte, ultima: !!b.ultima, truncado: !!b.truncado, filas };
}

/** Acceso a lo ya enviado (en producción, tablas ingest_*; en pruebas, memoria). */
export interface IngestStore {
  meta(): Promise<{ collection: string; row_count: number; truncated: boolean; pushed_at: string }[]>;
  rows(collection: string, limit: number): Promise<Row[]>;
}
export class IngestSource implements DataSource {
  readonly label: string;
  constructor(private nombre: string, private store: IngestStore, private meta: { collection: string; row_count: number; truncated: boolean; pushed_at: string }[]) {
    const last = meta.map((m) => m.pushed_at).sort().pop();
    this.label = `${nombre} (datos enviados por el agente${last ? ` el ${last.slice(0, 16).replace('T', ' ')} UTC` : ''}; no es en vivo)`;
  }
  static async crear(nombre: string, store: IngestStore) { return new IngestSource(nombre, store, await store.meta()); }
  async ping() {
    if (!this.meta.length) throw new Error('Aún no ha llegado información del agente. Instálalo, ejecútalo y vuelve a probar.');
    return { ok: true as const, detail: `Llegaron datos de ${this.meta.length} tablas.` };
  }
  async discover(): Promise<CollectionInfo[]> {
    const out: CollectionInfo[] = [];
    for (const m of this.meta) {
      if (!m.row_count) continue;
      const rows = await this.store.rows(m.collection, 25);
      out.push({ name: m.collection, label: m.collection.replace(/_/g, ' '), description: '', count: Math.min(m.row_count, 25), fields: inferirCampos(rows) });
    }
    return out;
  }
  async fetch(collection: string, o: { limit?: number } = {}): Promise<FetchResult> {
    const m = this.meta.find((x) => x.collection === collection); if (!m) throw new Error(`La tabla "${collection}" no existe en los datos enviados.`);
    const max = Math.min(o.limit ?? MAX_FILAS_COLECCION, MAX_FILAS_COLECCION);
    const rows = await this.store.rows(collection, max);
    return { rows, truncated: m.truncated || m.row_count > rows.length };
  }
}
