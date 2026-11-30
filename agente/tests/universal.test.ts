import { describe, expect, it } from 'vitest';
import { ejecutarConsulta, QueryError } from '../supabase/functions/_shared/universal/query.ts';
import { isSensitiveField, stripSensitive } from '../supabase/functions/_shared/universal/types.ts';

const ventas = [
  { id: 'a', cliente: 'c1', fecha: '2026-10-05', total: 0.1, estado: 'pagada' },
  { id: 'b', cliente: 'c1', fecha: '2026-10-20', total: '0.2', estado: 'pagada' },
  { id: 'c', cliente: 'c2', fecha: '2026-11-02', total: 100.5, estado: 'pendiente' },
  { id: 'd', cliente: 'c3', fecha: '2026-11-15', total: 'n/a', estado: 'pagada' },
  { id: 'e', cliente: 'c2', fecha: '2026-11-30', total: 49.5, estado: 'Pagada', detalle: { nota: 'Café con leche' } },
];
const clientes = [{ id: 'c1', nombre: 'Ferretería Ruiz', ciudad: 'Puebla' }, { id: 'c2', nombre: 'Muebles Norte', ciudad: 'Monterrey' }];

describe('motor de consultas (determinístico)', () => {
  it('suma exacta con Decimal (0.1 + 0.2 = 0.30) y avisa de valores no numéricos', () => {
    const r = ejecutarConsulta(ventas, { coleccion: 'v', metricas: [{ op: 'suma', campo: 'total', alias: 'total' }] });
    expect(r.filas[0].total).toBe('150.30'); expect(r.ignoradas).toBe(1); expect(r.notas.join()).toMatch(/ignoraron/);
  });
  it('agrupa por mes y ordena por periodo', () => {
    const r = ejecutarConsulta(ventas, { coleccion: 'v', agrupar_por: ['fecha:mes'], metricas: [{ op: 'suma', campo: 'total', alias: 'total' }, { op: 'conteo', alias: 'n' }] });
    expect(r.filas.map((x) => [x['fecha:mes'], x.total, x.n])).toEqual([['2026-10', '0.30', '2'], ['2026-11', '150.00', '3']]);
  });
  it('filtros: entre fechas, igual sin acentos/mayúsculas, contiene, en, vacío', () => {
    const q = (f: any) => ejecutarConsulta(ventas, { coleccion: 'v', filtros: [f], columnas: ['id'] }).filas.map((x) => x.id);
    expect(q({ campo: 'fecha', op: 'entre', valor: '2026-10-01', valor2: '2026-10-31' })).toEqual(['a', 'b']);
    expect(q({ campo: 'estado', op: 'igual', valor: 'PAGADA' })).toEqual(['a', 'b', 'd', 'e']);
    expect(q({ campo: 'detalle.nota', op: 'contiene', valor: 'cafe' })).toEqual(['e']);
    expect(q({ campo: 'cliente', op: 'en', valor: ['c2', 'c3'] })).toEqual(['c', 'd', 'e']);
    expect(q({ campo: 'detalle', op: 'vacio' })).toEqual(['a', 'b', 'c', 'd']);
    expect(q({ campo: 'total', op: 'mayor', valor: 100 })).toEqual(['c']);
  });
  it('une colecciones (cliente → nombre) y agrupa por un campo unido', () => {
    const r = ejecutarConsulta(ventas, { coleccion: 'v', unir: [{ coleccion: 'clientes', local: 'cliente', remoto: 'id', prefijo: 'cli' }], agrupar_por: ['cli.nombre'], metricas: [{ op: 'suma', campo: 'total', alias: 't' }] }, { clientes });
    const m = Object.fromEntries(r.filas.map((x) => [x['cli.nombre'], x.t]));
    expect(m['Muebles Norte']).toBe('150.00'); expect(m['Ferretería Ruiz']).toBe('0.30'); expect(r.notas.join()).toMatch(/no encontraron pareja/);
  });
  it('sin agrupar: columnas, orden, límite y marca de truncado', () => {
    const r = ejecutarConsulta(ventas, { coleccion: 'v', columnas: ['id', 'total'], ordenar: [{ campo: 'total', dir: 'desc' }], limite: 2 });
    expect(r.filas.map((x) => x.id)).toEqual(['c', 'e']); expect(r.truncado).toBe(true); expect(r.total_filas).toBe(5);
  });
  it('promedio, mínimo, máximo y conteo distinto', () => {
    const r = ejecutarConsulta(ventas, { coleccion: 'v', filtros: [{ campo: 'cliente', op: 'igual', valor: 'c2' }], metricas: [{ op: 'promedio', campo: 'total', alias: 'p' }, { op: 'minimo', campo: 'fecha', alias: 'min' }, { op: 'maximo', campo: 'fecha', alias: 'max' }, { op: 'conteo_distinto', campo: 'estado', alias: 'e' }] });
    expect(r.filas[0]).toMatchObject({ p: '75.00', min: '2026-11-02', max: '2026-11-30', e: '2' });
  });
  it('rechaza consultas mal formadas con mensajes claros', () => {
    expect(() => ejecutarConsulta([], { coleccion: 'v', filtros: [{ campo: 'x', op: 'raro' as any }] })).toThrow(QueryError);
    expect(() => ejecutarConsulta([], { coleccion: 'v', metricas: [{ op: 'suma' }] })).toThrow(/campo/);
    expect(() => ejecutarConsulta([], { coleccion: 'v', agrupar_por: ['fecha:semana'], metricas: [{ op: 'conteo' }] })).not.toThrow();
  });
  it('campos sensibles: se detectan y se quitan a cualquier profundidad', () => {
    for (const k of ['password', 'contraseña', 'api_key', 'token_sat', 'llave_privada', 'csd_cer', 'pin']) expect(isSensitiveField(k)).toBe(true);
    for (const k of ['nombre', 'total', 'cliente', 'precio']) expect(isSensitiveField(k)).toBe(false);
    expect(stripSensitive({ a: 1, password: 'x', n: { token: 't', ok: 2 }, l: [{ clave_acceso: 'z', v: 3 }] })).toEqual({ a: 1, n: { ok: 2 }, l: [{ v: 3 }] });
  });
});

// ---- Herramientas del agente sobre una fuente universal simulada ----
import { TOOLS, toolsForMode, type ToolCtx } from '../supabase/functions/_shared/tools.ts';
import { renderTable } from '../supabase/functions/_shared/reports.ts';
import { PDFDocument } from 'pdf-lib';
import ExcelJS from 'exceljs';

const catalog = [
  { name: 'ventas_hist', label: 'ventas (historial)', description: '', count: 5, fields: [{ name: 'total', type: 'numero' as const }, { name: 'fecha', type: 'fecha' as const }, { name: 'cliente', type: 'texto' as const }] },
  { name: 'clientes', label: 'clientes', description: 'Clientes de la empresa', count: 2, fields: [{ name: 'id', type: 'texto' as const }, { name: 'nombre', type: 'texto' as const }] },
];
const mkCtx = (opts: { annotate?: boolean; truncated?: boolean } = {}): ToolCtx & { notas: any[] } => {
  const notas: any[] = [];
  return { erp: null, today: '2026-11-30', companyName: 'Acme', searchKnowledge: async () => [], buildReport: (async () => { throw new Error('no'); }) as any, attachments: [], notas,
    data: { source: { label: 'Ventrolia (consulta en vivo)' } as any, catalog: structuredClone(catalog),
      load: async (c) => ({ rows: (c === 'ventas_hist' ? ventas : clientes) as any, truncated: !!opts.truncated }),
      annotate: opts.annotate ? async (c, d) => { notas.push([c, d]); } : null } };
};
const tool = (n: string) => TOOLS.find((t) => t.name === n)!;

describe('herramientas de datos universales', () => {
  it('datos_disponibles lista colecciones y, con "coleccion", sus campos', async () => {
    const c = mkCtx(); const l: any = await tool('datos_disponibles').run(c, {}); expect(l.colecciones.map((x: any) => x.nombre)).toEqual(['ventas_hist', 'clientes']);
    const f: any = await tool('datos_disponibles').run(c, { coleccion: 'ventas_hist' }); expect(f.campos.map((x: any) => x.name)).toEqual(['total', 'fecha', 'cliente']);
    await expect(tool('datos_disponibles').run(c, { coleccion: 'nada' })).rejects.toThrow(/no existe/);
  });
  it('consultar_datos: suma por cliente unido, cita la fuente y describe la consulta', async () => {
    const r: any = await tool('consultar_datos').run(mkCtx(), { coleccion: 'ventas_hist', unir: [{ coleccion: 'clientes', local: 'cliente', remoto: 'id', prefijo: 'c' }], agrupar_por: ['c.nombre'], metricas: [{ op: 'suma', campo: 'total', alias: 't' }] });
    expect(r.fuente).toMatch(/Ventrolia/); expect(r.consulta).toMatch(/unida con clientes/); expect(r.filas.find((x: any) => x['c.nombre'] === 'Muebles Norte').t).toBe('150.00');
  });
  it('rechaza colecciones fuera del catálogo y avisa si una colección se leyó parcialmente', async () => {
    await expect(tool('consultar_datos').run(mkCtx(), { coleccion: 'vt_usuarios' })).rejects.toThrow(/no existe o no está habilitada/);
    const r: any = await tool('consultar_datos').run(mkCtx({ truncated: true }), { coleccion: 'ventas_hist', metricas: [{ op: 'conteo' }] });
    expect(r.notas.join()).toMatch(/AVISO/);
  });
  it('anotar_coleccion: sólo con permiso de administrador', async () => {
    await expect(tool('anotar_coleccion').run(mkCtx(), { coleccion: 'clientes', descripcion: 'x' })).rejects.toThrow(/administrador/);
    const c = mkCtx({ annotate: true }); await tool('anotar_coleccion').run(c, { coleccion: 'ventas_hist', descripcion: 'Ventas facturadas' });
    expect(c.notas).toEqual([['ventas_hist', { descripcion: 'Ventas facturadas', etiqueta: undefined }]]); expect(c.data!.catalog[0].description).toBe('Ventas facturadas');
  });
  it('reporte_personalizado genera un PDF y un Excel válidos con la consulta descrita', async () => {
    const mk = async (formato: string) => { const c = mkCtx(); c.buildReport = undefined as any; const r: any = await tool('reporte_personalizado').run(c, { coleccion: 'ventas_hist', titulo: 'Ventas por mes', formato, agrupar_por: ['fecha:mes'], metricas: [{ op: 'suma', campo: 'total', alias: 'total' }] }); return { r, att: c.attachments[0] }; };
    const p = await mk('pdf'); expect(p.r.ok).toBe(true); expect((await PDFDocument.load(Buffer.from(p.att.base64, 'base64'))).getTitle()).toBe('Ventas por mes');
    const x = await mk('xlsx'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(x.att.base64, 'base64') as any);
    const cells = JSON.stringify(wb.worksheets[0].getSheetValues()); expect(cells).toContain('Ventas por mes'); expect(cells).toContain('Colección: ventas_hist'); expect(cells).toContain('2026-10');
  });
  it('con fuente universal se ocultan las herramientas de ERP clásico; sin ella se ocultan las de datos', () => {
    const all = toolsForMode('gerente', {});
    const con = all.filter((t) => t.needs !== 'erp').map((t) => t.name), sin = all.filter((t) => t.needs !== 'data').map((t) => t.name);
    expect(con).toEqual(expect.arrayContaining(['datos_disponibles', 'consultar_datos', 'reporte_personalizado', 'buscar_conocimiento'])); expect(con).not.toContain('ventas');
    expect(sin).toContain('ventas'); expect(sin).not.toContain('consultar_datos');
  });
  it('las herramientas de datos nunca están en modo Cliente (público)', () => {
    const pub = toolsForMode('cliente', { datos_disponibles: true, consultar_datos: true, reporte_personalizado: true, anotar_coleccion: true });
    expect(pub.map((t) => t.name)).toEqual([]);
  });
  it('renderTable con tabla propia: números alineados sólo en las columnas pedidas', async () => {
    const a = await renderTable({ title: 'T', columns: ['Folio', 'Monto'], rows: [['1001', '1234.5']], summary: ['1 fila'], notes: [], source: 'X' }, 'xlsx', { company: 'A', periodo: 'p' }, new Date('2026-01-01'), 'r', { numeric: new Set(['Monto']), money: new Set(['Monto']) });
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(a.base64, 'base64') as any); const ws = wb.worksheets[0];
    expect(ws.getRow(5).getCell(1).value).toBe('1001'); expect(ws.getRow(5).getCell(2).value).toBe(1234.5);
  });
});
