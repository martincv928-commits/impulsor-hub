import { describe, expect, it } from 'vitest';
import { renderTable, type Table } from '../supabase/functions/_shared/reports.ts';

const t: Table = { title: 'Ventas por cliente', columns: ['cliente', 'suma_total'], rows: [['Ferretería "Ruiz", S.A.', '1740.50'], ['Muebles\nNorte', '100.00'], ...Array.from({ length: 60 }, (_, i) => ['C' + i, String(1000 + i)])], summary: ['62 fila(s)'], notes: ['nota'], source: 'Ventrolia (consulta en vivo)' };
const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const dec = (b64: string) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes(b64));

describe('reportes: CSV y vista previa', () => {
  it('CSV con BOM, comillas y saltos de línea escapados, valores sin formato de miles', async () => {
    const a = await renderTable(t, 'csv', { company: 'Empresa', periodo: 'x' }, new Date('2026-12-02T00:00:00Z'), 'reporte', { numeric: new Set(['suma_total']), money: new Set(['suma_total']) });
    expect(a.mime).toBe('text/csv'); expect(a.filename).toBe('reporte_empresa_2026-12-02.csv');
    const txt = dec(a.base64); expect([...bytes(a.base64).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); expect(txt.charCodeAt(0)).toBe(0xfeff);
    expect(txt).toContain('cliente,suma_total\r\n"Ferretería ""Ruiz"", S.A.",1740.50\r\n"Muebles\nNorte",100.00\r\n');
    expect(txt.trim().split('\r\n').length).toBe(63); // encabezado + 62 filas (el salto dentro de comillas no cuenta como fila)
  });
  it('toda salida trae vista previa: primeras 40 filas, total real y miles sólo en lo visual', async () => {
    for (const f of ['pdf', 'xlsx', 'csv'] as const) {
      const a = await renderTable(t, f, { company: 'E', periodo: 'p' }, new Date(), 'reporte', { numeric: new Set(['suma_total']), money: new Set(['suma_total']) });
      expect(a.preview!.rows.length).toBe(40); expect(a.preview!.total).toBe(62); expect(a.preview!.rows[0]).toEqual(['Ferretería "Ruiz", S.A.', '1,740.50']); expect(a.preview!.source).toMatch(/Ventrolia/);
    }
  });
});
