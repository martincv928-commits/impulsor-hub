// Registro de herramientas del agente. La visibilidad en modo Cliente se decide AQUÍ (código), no en el prompt.
import { isValidDate, singularize, type DateRange, type ErpConnector } from './erp.ts';
import { renderTable, type Attachment, type Formato, type ReportKind } from './reports.ts';
import { ejecutarConsulta, METRICAS, OPS, QueryError, type Consulta, type Resultado } from './universal/query.ts';
import type { CollectionInfo, DataSource, FetchResult } from './universal/types.ts';

export type Mode = 'gerente' | 'cliente';
/** Fuente universal (cualquier sistema por receta): catálogo ya escaneado y lectura de colecciones. */
export interface DataCtx {
  source: DataSource; catalog: CollectionInfo[];
  load: (collection: string) => Promise<FetchResult>;
  /** Sólo el administrador puede corregir descripciones del catálogo. */
  annotate: ((collection: string, d: { descripcion?: string; etiqueta?: string }) => Promise<void>) | null;
}
export interface ToolCtx {
  erp: ErpConnector | null;
  data?: DataCtx | null;
  today: string; // YYYY-MM-DD
  companyName: string;
  searchKnowledge: (q: string) => Promise<{ content: string }[]>;
  buildReport: (kind: ReportKind, fmt: Formato, data: unknown, meta: { company: string; periodo: string }) => Promise<Attachment>;
  attachments: Attachment[];
}
export interface ToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /** Sólo estas pueden exponerse al público; el resto es privada siempre. */
  publicEligible: boolean;
  /** 'erp': sólo con ERP clásico (Odoo, API, archivos). 'data': sólo con fuente universal. Sin valor: siempre. */
  needs?: 'erp' | 'data';
  run(ctx: ToolCtx, input: Record<string, any>): Promise<unknown>;
}

const NO_ERP = 'Esta empresa aún no tiene un ERP conectado.';
const need = (c: ToolCtx) => { if (!c.erp) throw new Error(NO_ERP); return c.erp; };
const range = (i: Record<string, any>): DateRange => {
  if (!isValidDate(i.desde) || !isValidDate(i.hasta)) throw new Error('Fechas inválidas: usa formato AAAA-MM-DD en desde y hasta.');
  if (i.desde > i.hasta) throw new Error('"desde" no puede ser posterior a "hasta".');
  return { from: i.desde, to: i.hasta };
};
const asOf = (c: ToolCtx, i: Record<string, any>) => { if (i.al == null) return c.today; if (!isValidDate(i.al)) throw new Error('Fecha "al" inválida (AAAA-MM-DD).'); return i.al as string; };
const str = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 100) : undefined) || undefined;
const term = (v: unknown) => { const t = str(v); return t ? singularize(t) : undefined; };
const fold = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const dates = { desde: { type: 'string', description: 'AAAA-MM-DD' }, hasta: { type: 'string', description: 'AAAA-MM-DD' } };

export const TOOLS: ToolDef[] = [
  { name: 'ventas', needs: 'erp', publicEligible: false, description: 'Ventas (pedidos confirmados) del ERP entre dos fechas: totales por moneda, mejores clientes y pedidos.',
    input_schema: { type: 'object', properties: dates, required: ['desde', 'hasta'] }, run: async (c, i) => { const r = range(i); return need(c).ventas(r); } },
  { name: 'cuentas_por_cobrar', needs: 'erp', publicEligible: false, description: 'Cartera de clientes: facturas pendientes de cobro, saldo por moneda y antigüedad (vencido 1-30, 31-60, 61-90, 90+).',
    input_schema: { type: 'object', properties: { al: { type: 'string', description: 'Fecha de corte AAAA-MM-DD (por defecto hoy)' } } }, run: async (c, i) => { const d = asOf(c, i); return need(c).cuentasPorCobrar(d); } },
  { name: 'cuentas_por_pagar', needs: 'erp', publicEligible: false, description: 'Cuentas por pagar a proveedores: facturas pendientes, saldo por moneda y antigüedad.',
    input_schema: { type: 'object', properties: { al: { type: 'string', description: 'Fecha de corte AAAA-MM-DD (por defecto hoy)' } } }, run: async (c, i) => { const d = asOf(c, i); return need(c).cuentasPorPagar(d); } },
  { name: 'inventario', needs: 'erp', publicEligible: false, description: 'Existencias de productos almacenables; opcionalmente filtra por nombre o código.',
    input_schema: { type: 'object', properties: { buscar: { type: 'string' } } }, run: (c, i) => need(c).inventario(term(i.buscar)) },
  { name: 'clientes', needs: 'erp', publicEligible: false, description: 'Busca clientes por nombre y devuelve contacto básico.',
    input_schema: { type: 'object', properties: { buscar: { type: 'string' } } }, run: (c, i) => need(c).clientes(term(i.buscar)) },
  { name: 'catalogo_productos', needs: 'erp', publicEligible: true, description: 'Productos publicados en el sitio web de la empresa, con precio de lista y descripción.',
    input_schema: { type: 'object', properties: { buscar: { type: 'string' } } }, run: (c, i) => need(c).catalogoPublico(term(i.buscar)) },
  { name: 'buscar_conocimiento', publicEligible: true, description: 'Busca en la información de la empresa y de su sitio web (políticas, horarios, servicios, preguntas frecuentes).',
    input_schema: { type: 'object', properties: { consulta: { type: 'string' } }, required: ['consulta'] },
    run: async (c, i) => { const q = str(i.consulta); if (!q) throw new Error('Falta la consulta.'); const r = await c.searchKnowledge(q); return r.length ? { fragmentos: r.map((x) => x.content) } : { fragmentos: [], aviso: 'Sin información registrada sobre esto.' }; } },
  { name: 'generar_reporte', needs: 'erp', publicEligible: false, description: 'Genera un reporte descargable (PDF, Excel o CSV) a partir de datos del ERP. Tipos: ventas (requiere desde/hasta), cuentas_por_cobrar, cuentas_por_pagar, inventario.',
    input_schema: { type: 'object', properties: { reporte: { type: 'string', enum: ['ventas', 'cuentas_por_cobrar', 'cuentas_por_pagar', 'inventario'] }, formato: { type: 'string', enum: ['pdf', 'xlsx', 'csv'] }, ...dates, al: { type: 'string' } }, required: ['reporte', 'formato'] },
    run: async (c, i) => {
      const kind = i.reporte as ReportKind; const fmt = i.formato as Formato;
      if (!['ventas', 'cuentas_por_cobrar', 'cuentas_por_pagar', 'inventario'].includes(kind) || !['pdf', 'xlsx', 'csv'].includes(fmt)) throw new Error('Reporte o formato no válido.');
      let data: unknown; let periodo: string;
      if (kind === 'ventas') { const r = range(i); data = await need(c).ventas(r); periodo = `${r.from} a ${r.to}`; }
      else if (kind === 'cuentas_por_cobrar') { const d = asOf(c, i); data = await need(c).cuentasPorCobrar(d); periodo = `al ${d}`; }
      else if (kind === 'cuentas_por_pagar') { const d = asOf(c, i); data = await need(c).cuentasPorPagar(d); periodo = `al ${d}`; }
      else { data = await need(c).inventario(); periodo = `al ${c.today}`; }
      const att = await c.buildReport(kind, fmt, data, { company: c.companyName, periodo });
      c.attachments.push(att);
      return { ok: true, archivo: att.filename, nota: 'El archivo se entrega al usuario junto con tu respuesta; no pegues su contenido.' };
    } },
];


// ---- Datos universales (cualquier sistema conectado por receta): consultar, resumir y sacar reportes de lo que se pida ----
const dataNeed = (c: ToolCtx) => { if (!c.data) throw new Error('Esta empresa no tiene una fuente de datos universal conectada.'); return c.data; };
const CONSULTA_SCHEMA = {
  type: 'object',
  properties: {
    coleccion: { type: 'string', description: 'Nombre exacto de la colección (ver datos_disponibles).' },
    filtros: { type: 'array', description: 'Condiciones (todas deben cumplirse).', items: { type: 'object', properties: { campo: { type: 'string' }, op: { type: 'string', enum: OPS }, valor: {}, valor2: { description: 'Sólo para op=entre.' } }, required: ['campo', 'op'] } },
    unir: { type: 'array', description: 'Trae datos de otra colección por una llave (máx. 3).', items: { type: 'object', properties: { coleccion: { type: 'string' }, local: { type: 'string', description: 'Campo de la colección principal.' }, remoto: { type: 'string', description: 'Campo de la otra colección que debe coincidir.' }, prefijo: { type: 'string', description: 'Los campos unidos se llaman prefijo.campo.' }, campos: { type: 'array', items: { type: 'string' } } }, required: ['coleccion', 'local', 'remoto'] } },
    agrupar_por: { type: 'array', items: { type: 'string' }, description: 'Campos para agrupar. Para fechas usa campo:mes, campo:dia, campo:trimestre o campo:anio.' },
    metricas: { type: 'array', items: { type: 'object', properties: { op: { type: 'string', enum: METRICAS }, campo: { type: 'string' }, alias: { type: 'string' } }, required: ['op'] } },
    columnas: { type: 'array', items: { type: 'string' }, description: 'Columnas a mostrar cuando no se agrupa.' },
    ordenar: { type: 'array', items: { type: 'object', properties: { campo: { type: 'string' }, dir: { type: 'string', enum: ['asc', 'desc'] } }, required: ['campo'] } },
    limite: { type: 'integer', description: 'Filas a devolver (1-500; por defecto 15; pide más sólo si hace falta).' },
  },
  required: ['coleccion'],
};
function consultaDe(i: Record<string, any>): Consulta {
  const q: Consulta = { coleccion: String(i.coleccion ?? '').trim() };
  for (const k of ['filtros', 'unir', 'agrupar_por', 'metricas', 'columnas', 'ordenar'] as const) if (i[k] != null) { if (!Array.isArray(i[k]) || i[k].length > 12) throw new QueryError(`"${k}" debe ser una lista corta (máx. 12).`); (q as any)[k] = i[k]; }
  if (i.limite != null) q.limite = Number(i.limite);
  return q;
}
async function correrConsulta(c: ToolCtx, i: Record<string, any>): Promise<{ res: Resultado; q: Consulta; fuente: string; leidas: number }> {
  const d = dataNeed(c); const q = consultaDe(i); const known = new Set(d.catalog.map((x) => x.name));
  if (!known.has(q.coleccion)) throw new QueryError(`La colección "${q.coleccion}" no existe o no está habilitada. Usa datos_disponibles para ver las que hay.`);
  for (const u of q.unir ?? []) if (!known.has(u.coleccion)) throw new QueryError(`La colección "${u.coleccion}" (unión) no existe o no está habilitada.`);
  const main = await d.load(q.coleccion); const otras: Record<string, any[]> = {}; let parcial = main.truncated;
  for (const u of q.unir ?? []) { const r = await d.load(u.coleccion); otras[u.coleccion] = r.rows; parcial ||= r.truncated; }
  const res = ejecutarConsulta(main.rows, q, otras);
  if (parcial) res.notas.push('AVISO: una colección es muy grande y se leyó sólo en parte; las cifras pueden estar incompletas.');
  return { res, q, fuente: d.source.label, leidas: main.rows.length };
}
const describeConsulta = (q: Consulta) => [`Colección: ${q.coleccion}`, ...(q.unir ?? []).map((u) => `unida con ${u.coleccion} (${u.local} = ${u.remoto})`), ...(q.filtros ?? []).map((f) => `filtro: ${f.campo} ${f.op}${f.valor !== undefined ? ' ' + JSON.stringify(f.valor) : ''}${f.valor2 !== undefined ? ' y ' + JSON.stringify(f.valor2) : ''}`), ...(q.agrupar_por?.length ? [`agrupado por ${q.agrupar_por.join(', ')}`] : [])].join(' · ');

TOOLS.push(
  { name: 'datos_disponibles', needs: 'data', publicEligible: false, description: 'Lista las colecciones (tablas) de datos del sistema conectado con su descripción. Con "coleccion" muestra además sus campos, tipos y un ejemplo. Úsala SIEMPRE antes de consultar_datos para no adivinar nombres de colecciones o campos.',
    input_schema: { type: 'object', properties: { coleccion: { type: 'string', description: 'Nombre de una colección para ver sus campos.' }, buscar: { type: 'string', description: 'Texto para filtrar colecciones por nombre o descripción.' } } },
    run: async (c, i) => {
      const d = dataNeed(c); const one = str(i.coleccion); const q = fold(str(i.buscar) ?? '');
      if (one) { const x = d.catalog.find((k) => k.name === one); if (!x) throw new Error(`La colección "${one}" no existe. Quita "coleccion" para ver la lista.`); return { fuente: d.source.label, coleccion: x.name, etiqueta: x.label, descripcion: x.description, filas_en_muestra: x.count, campos: x.fields }; }
      const list = d.catalog.filter((k) => !q || fold(`${k.name} ${k.label} ${k.description}`).includes(q));
      return { fuente: d.source.label, colecciones: list.map((k) => ({ nombre: k.name, etiqueta: k.label, descripcion: k.description || undefined, campos: k.fields.length })), nota: 'Pide los campos de una colección con { coleccion }.' };
    } },
  { name: 'consultar_datos', needs: 'data', publicEligible: false, description: 'Consulta y resume datos de cualquier colección del sistema: filtra, une colecciones por una llave, agrupa (por campo o por mes/día/trimestre/año) y calcula sumas, conteos, promedios, mínimos y máximos. Las cifras las calcula el sistema, no tú: repórtalas tal cual, con el periodo y la fuente. Si hay "notas" o "truncado", avísalo.',
    input_schema: CONSULTA_SCHEMA,
    run: async (c, i) => { const { res, q, fuente, leidas } = await correrConsulta(c, i); return { fuente, consulta: describeConsulta(q), filas_leidas: leidas, ...res }; } },
  { name: 'reporte_personalizado', needs: 'data', publicEligible: false, description: 'Genera un reporte descargable (PDF, Excel o CSV) con el resultado de una consulta sobre cualquier colección (mismos parámetros que consultar_datos, más título y formato). Úsala cuando pidan un reporte, listado o resumen para descargar.',
    input_schema: { type: 'object', properties: { ...CONSULTA_SCHEMA.properties, titulo: { type: 'string', description: 'Título del reporte.' }, formato: { type: 'string', enum: ['pdf', 'xlsx', 'csv'] } }, required: ['coleccion', 'titulo', 'formato'] },
    run: async (c, i) => {
      const fmt = i.formato as Formato; if (!['pdf', 'xlsx', 'csv'].includes(fmt)) throw new Error('Formato no válido (pdf, xlsx o csv).');
      const titulo = (str(i.titulo) ?? 'Reporte').slice(0, 80); const { res, q, fuente } = await correrConsulta(c, { ...i, limite: Math.max(Number(i.limite) || 0, 500) });
      const metricas = new Set((q.metricas?.length ? q.metricas : (q.agrupar_por?.length ? [{ op: 'conteo' as const }] : [])).map((m: any) => m.alias || (m.campo ? `${m.op}_${m.campo}` : m.op)));
      const summary = [`${res.total_filas} fila(s)${res.truncado ? ` (se muestran ${res.mostradas})` : ''}`];
      const t = { title: titulo, columns: res.columnas, rows: res.filas.map((f) => res.columnas.map((k) => f[k] ?? '')), summary, notes: [describeConsulta(q), ...res.notas], source: fuente };
      const att = await renderTable(t, fmt, { company: c.companyName, periodo: describeConsulta(q).slice(0, 90) }, new Date(), 'reporte', { numeric: metricas, money: metricas });
      c.attachments.push(att);
      return { ok: true, archivo: att.filename, filas: res.total_filas, nota: 'El archivo se entrega al usuario junto con tu respuesta; no pegues su contenido.' };
    } },
  { name: 'anotar_coleccion', needs: 'data', publicEligible: false, description: 'Corrige la descripción o el nombre de una colección cuando el usuario lo indique (p. ej. "la colección X son las órdenes de compra"). Sólo el administrador puede hacerlo.',
    input_schema: { type: 'object', properties: { coleccion: { type: 'string' }, descripcion: { type: 'string' }, etiqueta: { type: 'string' } }, required: ['coleccion'] },
    run: async (c, i) => {
      const d = dataNeed(c); if (!d.annotate) throw new Error('Sólo el administrador puede cambiar las descripciones.');
      const k = d.catalog.find((x) => x.name === str(i.coleccion)); if (!k) throw new Error('Esa colección no existe.');
      const descripcion = str(i.descripcion), etiqueta = str(i.etiqueta); if (!descripcion && !etiqueta) throw new Error('Falta la descripción o el nombre.');
      await d.annotate(k.name, { descripcion: descripcion?.slice(0, 300), etiqueta: etiqueta?.slice(0, 80) });
      if (descripcion) k.description = descripcion.slice(0, 300); if (etiqueta) k.label = etiqueta.slice(0, 80);
      return { ok: true, coleccion: k.name };
    } },
);

/** Herramientas que el modo puede usar. Cliente: sólo elegibles Y marcadas públicas por el admin. */
export function toolsForMode(mode: Mode, publicFlags: Record<string, boolean>): ToolDef[] {
  if (mode === 'gerente') return TOOLS;
  return TOOLS.filter((t) => t.publicEligible && publicFlags[t.name] === true);
}
