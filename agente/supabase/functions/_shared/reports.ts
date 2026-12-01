// Reportes determinísticos (PDF / Excel) a partir de datos de herramientas. Sin LLM.
import ExcelJS from 'exceljs';
import { LineCapStyle, PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { CarteraResult, InventarioResult, VentasResult } from './erp.ts';

export type ReportKind = 'ventas' | 'cuentas_por_cobrar' | 'cuentas_por_pagar' | 'inventario';
/** Vista previa de la tabla (primeras filas) para mostrarla en la app sin abrir el archivo. */
export interface Preview { title: string; columns: string[]; rows: string[][]; total: number; summary: string[]; notes: string[]; source: string }
export interface Attachment { filename: string; mime: string; base64: string; preview?: Preview }
export type Formato = 'pdf' | 'xlsx' | 'csv';
export interface Table { title: string; columns: string[]; rows: string[][]; summary: string[]; notes: string[]; source: string }

const TITLES: Record<ReportKind, string> = { ventas: 'Reporte de ventas', cuentas_por_cobrar: 'Cuentas por cobrar', cuentas_por_pagar: 'Cuentas por pagar', inventario: 'Inventario' };

export function toTable(kind: ReportKind, data: any): Table {
  if (kind === 'ventas') {
    const d = data as VentasResult;
    return { title: TITLES[kind], columns: ['Folio', 'Cliente', 'Fecha', 'Moneda', 'Total'],
      rows: d.pedidos.map((p) => [p.folio, p.cliente, p.fecha, p.currency, p.total]),
      summary: d.totals.map((t) => `Total ${t.currency}: ${t.total} (${t.count} pedidos)`),
      notes: [d.note, ...(d.truncated ? ['AVISO: datos parciales (se alcanzó el límite de registros).'] : [])], source: d.source ?? 'ERP' };
  }
  if (kind === 'cuentas_por_cobrar' || kind === 'cuentas_por_pagar') {
    const d = data as CarteraResult;
    return { title: TITLES[kind], columns: ['Folio', kind === 'cuentas_por_cobrar' ? 'Cliente' : 'Proveedor', 'Vence', 'Días vencido', 'Moneda', 'Saldo'],
      rows: d.documentos.map((x) => [x.folio, x.tercero, x.vence, String(Math.max(x.diasVencido, 0)), x.currency, x.saldo]),
      summary: [...d.totals.map((t) => `Saldo total ${t.currency}: ${t.total} (${t.count} documentos)`), ...d.aging.map((a) => `Antigüedad ${a.bucket.replace('_', ' ')} ${a.currency}: ${a.total}`)],
      notes: [`Corte al ${d.asOf}. Facturas publicadas con saldo pendiente.`, ...(d.truncated ? ['AVISO: datos parciales (se alcanzó el límite de registros).'] : [])], source: d.source ?? 'ERP' };
  }
  const d = data as InventarioResult;
  return { title: TITLES.inventario, columns: ['Código', 'Producto', 'Existencia', 'Proyectado', 'UdM'],
    rows: d.filas.map((f) => [f.codigo, f.producto, f.existencia, f.proyectado, f.udm]), summary: [`${d.filas.length} productos`],
    notes: d.truncated ? ['AVISO: datos parciales (límite de 500 productos).'] : [], source: d.source ?? 'ERP' };
}

const b64 = (u: Uint8Array) => { let s = ''; const CH = 0x8000; for (let i = 0; i < u.length; i += CH) s += String.fromCharCode(...u.subarray(i, i + CH)); return btoa(s); };
const slug = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').toLowerCase().slice(0, 40) || 'empresa';
const latin1 = (s: string) => s.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
const trace = (company: string, periodo: string, ts: string, source: string) => `${company} · Periodo: ${periodo} · Fuente: ${source} · Sólo lectura · Generado: ${ts}`;

// ---- Identidad de Mirador (misma paleta y símbolo que la app) ----
const NOCHE = '0B1F33', AZUL = '12395B', MAR = '14B8A6', MAR_OSC = '0A6E63', NIEBLA = 'E8EEF3', ZEBRA = 'F3F6F9', MENTA = 'E3F6F2', GRIS = '5B7083';
const hex = (h: string) => rgb(parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255);
const NUM_COLS = new Set(['Total', 'Saldo', 'Existencia', 'Proyectado', 'Días vencido']);
const MONEY_COLS = new Set(['Total', 'Saldo', 'Existencia', 'Proyectado']);
/** 40525.5 → "40,525.50" (sólo presentación; los valores de origen no cambian). */
const thousands = (v: string) => (/^-?\d+(\.\d+)?$/.test(v) ? v.replace(/^(-?\d+)/, (m) => m.replace(/\B(?=(\d{3})+(?!\d))/g, ',')) : v);
const thousandsInText = (s: string) => s.replace(/-?\d{4,}\.\d{2}/g, (m) => thousands(m));

export async function buildReport(kind: ReportKind, fmt: Formato, data: unknown, meta: { company: string; periodo: string }, now = new Date()): Promise<Attachment> {
  return renderTable(toTable(kind, data), fmt, meta, now, kind);
}

/** Reporte de cualquier tabla (columnas y filas ya calculadas). `numeric`: columnas que se alinean a la derecha; `money`: las que llevan separador de miles. */
export async function renderTable(t: Table, fmt: Formato, meta: { company: string; periodo: string }, now = new Date(), nameBase = 'reporte', opts: { numeric?: Set<string>; money?: Set<string> } = {}): Promise<Attachment> {
  const NUMS = opts.numeric ?? NUM_COLS, MONEY = opts.money ?? MONEY_COLS; const ts = now.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const base = `${nameBase}_${slug(meta.company)}_${now.toISOString().slice(0, 10)}`;
  const head = trace(meta.company, meta.periodo, ts, t.source);
  const preview: Preview = { title: t.title, columns: t.columns, rows: t.rows.slice(0, 40).map((r) => r.map((v, i) => (MONEY.has(t.columns[i]) ? thousands(v) : v))), total: t.rows.length, summary: t.summary.slice(0, 8).map(thousandsInText), notes: t.notes.slice(0, 4), source: t.source };
  if (fmt === 'csv') {
    // UTF-8 con BOM (Excel respeta los acentos). Valores tal cual salen del cálculo, sin formato de miles.
    const q = (v: string) => (/[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
    const csv = '\uFEFF' + [t.columns, ...t.rows].map((r) => r.map((v) => q(String(v ?? ''))).join(',')).join('\r\n') + '\r\n';
    return { filename: base + '.csv', mime: 'text/csv', base64: b64(new TextEncoder().encode(csv)), preview };
  }
  if (fmt === 'xlsx') {
    const wb = new ExcelJS.Workbook(); wb.creator = 'Mirador'; wb.created = now;
    const ws = wb.addWorksheet(t.title.slice(0, 31), { views: [{ state: 'frozen', ySplit: 4, showGridLines: false }] });
    const ncol = t.columns.length;
    const r1 = ws.addRow([t.title]); r1.font = { bold: true, size: 16, color: { argb: 'FFFFFFFF' } }; r1.height = 28;
    ws.addRow([head]).font = { size: 9, color: { argb: 'FF' + GRIS } }; ws.addRow([]);
    const h = ws.addRow(t.columns); h.font = { bold: true, color: { argb: 'FFFFFFFF' } }; h.height = 20;
    for (let c = 1; c <= ncol; c++) {
      ws.getCell(1, c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + NOCHE } };
      const hc = h.getCell(c); hc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + AZUL } };
      hc.alignment = { horizontal: NUMS.has(t.columns[c - 1]) ? 'right' : 'left', vertical: 'middle' };
    }
    const numCols = new Set(t.columns.map((c, i) => (NUMS.has(c) ? i : -1)).filter((i) => i >= 0));
    t.rows.forEach((r, ri) => {
      const row = ws.addRow(r.map((v, i) => (numCols.has(i) && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : v)));
      row.eachCell({ includeEmpty: true }, (cell, c) => {
        if (c > ncol) return;
        if (ri % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + ZEBRA } };
        const col = t.columns[c - 1];
        if (numCols.has(c - 1)) { cell.alignment = { horizontal: 'right' }; cell.numFmt = col === 'Días vencido' || t.rows.every((rr) => /^-?\d+$/.test(rr[c - 1] ?? '')) ? '#,##0' : '#,##0.00'; }
      });
    });
    ws.addRow([]);
    for (const s of t.summary) { const r = ws.addRow([s]); r.font = { bold: true, color: { argb: 'FF' + MAR_OSC } }; }
    for (const n of t.notes) { const r = ws.addRow([n]); r.font = { italic: true, size: 9, color: { argb: 'FF' + GRIS } }; }
    ws.addRow([]); ws.addRow(['Mirador, de Impulsor Hub · Sólo lectura: este reporte no modifica datos del sistema.']).font = { size: 9, color: { argb: 'FF' + GRIS } };
    t.columns.forEach((c, i) => {
      const len = Math.max(c.length, ...t.rows.slice(0, 300).map((r) => (r[i] ?? '').length));
      ws.getColumn(i + 1).width = Math.min(40, Math.max(12, len + 3));
    });
    const buf = new Uint8Array(await wb.xlsx.writeBuffer() as ArrayBuffer);
    return { filename: base + '.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: b64(buf), preview };
  }

  const pdf = await PDFDocument.create(); pdf.setTitle(t.title); pdf.setCreator('Mirador'); pdf.setProducer('Mirador, de Impulsor Hub');
  const font = await pdf.embedFont(StandardFonts.Helvetica); const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 40, rowH = 15, TW = W - 2 * M, FOOT = 34;
  const wd = (s: string, f = font, size = 8.5) => f.widthOfTextAtSize(latin1(s), size);
  const fit = (s: string, max: number, f = font, size = 8.5) => { let x = latin1(s); if (wd(x, f, size) <= max) return x; while (x.length > 1 && wd(x + '…', f, size) > max) x = x.slice(0, -1); return x + '…'; };
  // Anchos por contenido, ajustados al ancho útil de la página.
  const raw = t.columns.map((c, i) => Math.min(150, Math.max(wd(c, bold, 8) + 14, ...t.rows.slice(0, 200).map((r) => wd(MONEY.has(c) ? thousands(r[i] ?? '') : (r[i] ?? '')) + 14), 44)));
  const k = TW / raw.reduce((a, b) => a + b, 0); const cw = raw.map((w) => w * k);
  const colX = cw.map((_, i) => M + cw.slice(0, i).reduce((a, b) => a + b, 0));
  let page = pdf.addPage([W, H]); let y = H - M;
  const text = (s: string, x: number, yy: number, f = font, size = 8.5, color = hex(NOCHE)) => page.drawText(latin1(s), { x, y: yy, size, font: f, color });
  const mark = (x: number, top: number, size: number) => {
    const sc = size / 120;
    page.drawSvgPath('M30 104V56a30 30 0 0 1 60 0v48', { x: x, y: top, scale: sc, borderColor: hex('FFFFFF'), borderWidth: 7 * sc, borderLineCap: LineCapStyle.Round });
    page.drawSvgPath('M10 82H110', { x, y: top, scale: sc, borderColor: hex(MAR), borderWidth: 5 * sc, borderLineCap: LineCapStyle.Round });
    page.drawSvgPath('M44 82a16 16 0 0 1 32 0z', { x, y: top, scale: sc, color: hex(MAR) });
  };
  const band = (big: boolean) => {
    const bh = big ? 58 : 30;
    page.drawRectangle({ x: 0, y: H - bh, width: W, height: bh, color: hex(NOCHE) });
    mark(M, H - (big ? 9 : 4), big ? 40 : 22);
    text('Mirador', M + (big ? 50 : 30), H - (big ? 30 : 20), bold, big ? 19 : 12, hex('FFFFFF'));
    if (big) text('DE IMPULSOR HUB', M + 51, H - 44, font, 6.5, hex('9FB6C9'));
    const r = t.title; text(r, W - M - wd(r, bold, big ? 10 : 9), H - (big ? 34 : 20), bold, big ? 10 : 9, hex('DDF5F1'));
    page.drawRectangle({ x: 0, y: H - bh - 2, width: W, height: 2, color: hex(MAR) });
    return bh + 2;
  };
  const tableHeader = () => {
    page.drawRectangle({ x: M, y: y - 4, width: TW, height: rowH + 1, color: hex(NIEBLA) });
    page.drawRectangle({ x: M, y: y - 4, width: TW, height: 1.2, color: hex(NOCHE) });
    t.columns.forEach((c, i) => { const right = NUMS.has(c); text(c, right ? colX[i] + cw[i] - 6 - wd(c, bold, 8) : colX[i] + 6, y, bold, 8, hex(NOCHE)); });
    y -= rowH + 1;
  };
  const newPage = () => { page = pdf.addPage([W, H]); y = H - band(false) - 24; tableHeader(); };
  y = H - band(true) - 26;
  text(t.title, M, y, bold, 19, hex(NOCHE)); y -= 15;
  text(meta.company, M, y, bold, 10, hex(AZUL)); y -= 13;
  for (const line of `Periodo: ${meta.periodo} · Fuente: ${t.source}`.match(/.{1,105}(\s|$)/g) ?? []) { text(line.trim(), M, y, font, 8.5, hex(GRIS)); y -= 11; }
  text(`Generado: ${ts} · Sólo lectura`, M, y, font, 8.5, hex(GRIS)); y -= 22;
  tableHeader();
  t.rows.forEach((r, ri) => {
    if (y < M + FOOT + 20) newPage();
    if (ri % 2 === 1) page.drawRectangle({ x: M, y: y - 4, width: TW, height: rowH, color: hex(ZEBRA) });
    r.forEach((v, i) => {
      const c = t.columns[i]; const s = fit(MONEY.has(c) ? thousands(v) : v, cw[i] - 12);
      text(s, NUMS.has(c) ? colX[i] + cw[i] - 6 - wd(s) : colX[i] + 6, y);
    });
    y -= rowH;
  });
  y -= 10;
  const sumLines = t.summary.flatMap((s) => (thousandsInText(s).match(/.{1,100}(\s|$)/g) ?? [s]).map((l) => l.trim()));
  const boxH = sumLines.length * 13 + 16;
  if (y - boxH < M + FOOT) newPage();
  page.drawRectangle({ x: M, y: y - boxH + 10, width: TW, height: boxH, color: hex(MENTA) });
  page.drawRectangle({ x: M, y: y - boxH + 10, width: 3, height: boxH, color: hex(MAR) });
  sumLines.forEach((l, i) => text(l, M + 14, y - 6 - i * 13, i === 0 ? bold : font, i === 0 ? 10.5 : 9, hex(i === 0 ? MAR_OSC : NOCHE)));
  y -= boxH + 12;
  for (const s of t.notes) for (const line of s.match(/.{1,115}(\s|$)/g) ?? [s]) { if (y < M + FOOT) newPage(); text(line.trim(), M, y, font, 8, hex(GRIS)); y -= 10.5; }
  const pages = pdf.getPages();
  pages.forEach((pg, i) => {
    pg.drawRectangle({ x: M, y: M + 6, width: TW, height: 0.6, color: hex('C9D5DF') });
    pg.drawText(latin1('Mirador, de Impulsor Hub · Sólo lectura: este reporte no modifica datos del sistema.'), { x: M, y: M - 6, size: 7.5, font, color: hex(GRIS) });
    const pn = `Página ${i + 1} de ${pages.length}`; pg.drawText(pn, { x: W - M - font.widthOfTextAtSize(pn, 7.5), y: M - 6, size: 7.5, font, color: hex(GRIS) });
  });
  return { filename: base + '.pdf', mime: 'application/pdf', base64: b64(await pdf.save()), preview };
}
