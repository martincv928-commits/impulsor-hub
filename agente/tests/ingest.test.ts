// Agente local: validación de lotes, fuente de datos enviados y funciones del agente (sin SQL Server real).
import { describe, expect, it } from 'vitest';
import { IngestSource, MAX_LOTE_FILAS, validarLote, type IngestStore } from '../supabase/functions/_shared/universal/ingest.ts';
import { ejecutarConsulta } from '../supabase/functions/_shared/universal/query.ts';
// @ts-ignore módulo .mjs del agente
import { columnasUtiles, esSensible, fila, lotes, nombreColeccion, selectDe, validarConfig, valor } from '../agente-local/lib.mjs';

describe('lotes del agente', () => {
  it('acepta un lote válido y quita campos sensibles aunque el agente los mande', () => {
    const l = validarLote({ coleccion: 'admClientes', parte: 0, ultima: true, filas: [{ nombre: 'Ana', password: 'x', 'datos': { token_api: 'y', ok: 1 } }] });
    expect(l.filas).toEqual([{ nombre: 'Ana', datos: { ok: 1 } }]);
  });
  it('rechaza nombres raros, partes inválidas, demasiadas filas y filas que no son objetos', () => {
    const base = { coleccion: 'a', parte: 0, filas: [] };
    for (const mal of [{ ...base, coleccion: 'a;drop' }, { ...base, coleccion: '' }, { ...base, parte: -1 }, { ...base, parte: 1.5 }, { ...base, filas: Array(MAX_LOTE_FILAS + 1).fill({}) }, { ...base, filas: [1] }, { ...base, filas: [[1]] }, null]) expect(() => validarLote(mal)).toThrow();
  });
});

function memoria(): IngestStore & { push(c: string, rows: any[], t?: boolean): void } {
  const m: any[] = [], r: Record<string, any[]> = {};
  return { meta: async () => m, rows: async (c, n) => (r[c] ?? []).slice(0, n), push(c, rows, t = false) { r[c] = rows; m.push({ collection: c, row_count: rows.length, truncated: t, pushed_at: '2026-12-01T03:00:00Z' }); } };
}
describe('fuente de datos enviados por el agente', () => {
  it('sin datos: avisa; con datos: descubre campos, consulta y declara que no es en vivo', async () => {
    const st = memoria(); expect(await (await IngestSource.crear('CONTPAQi', st)).ping().catch((e) => (e as Error).message)).toMatch(/Aún no ha llegado/);
    st.push('admDocumentos', [{ folio: 1, total: 100.5, fecha: '2026-11-02', cliente: 'A' }, { folio: 2, total: 50, fecha: '2026-11-09', cliente: 'A' }, { folio: 3, total: 10, fecha: '2026-12-01', cliente: 'B' }]); st.push('vacia', []);
    const s = await IngestSource.crear('CONTPAQi', st); expect(s.label).toMatch(/CONTPAQi.*2026-12-01 03:00 UTC.*no es en vivo/);
    const cat = await s.discover(); expect(cat.map((c) => c.name)).toEqual(['admDocumentos']); expect(cat[0].fields.find((f) => f.name === 'total')!.type).toBe('numero');
    const r = ejecutarConsulta((await s.fetch('admDocumentos')).rows, { coleccion: 'admDocumentos', agrupar_por: ['cliente'], metricas: [{ op: 'suma', campo: 'total' }] });
    expect(r.filas).toEqual([{ cliente: 'A', suma_total: '150.50' }, { cliente: 'B', suma_total: '10.00' }]);
    await expect(s.fetch('noexiste')).rejects.toThrow(/no existe/);
  });
  it('marca como parcial lo truncado por el agente', async () => {
    const st = memoria(); st.push('t', [{ a: 1 }], true); expect((await (await IngestSource.crear('X', st)).fetch('t')).truncated).toBe(true);
  });
});

describe('agente local (funciones)', () => {
  it('nunca lee columnas sensibles ni binarias; nombres de colección seguros', () => {
    expect(columnasUtiles([{ COLUMN_NAME: 'CNOMBRE', DATA_TYPE: 'varchar' }, { COLUMN_NAME: 'CPASSWORD', DATA_TYPE: 'varchar' }, { COLUMN_NAME: 'Firma', DATA_TYPE: 'varbinary' }, { COLUMN_NAME: 'ts', DATA_TYPE: 'timestamp' }, { COLUMN_NAME: 'Token_SAT', DATA_TYPE: 'varchar' }, { COLUMN_NAME: 'IMPORTE', DATA_TYPE: 'decimal' }])).toEqual(['CNOMBRE', 'IMPORTE']);
    expect(esSensible('cContraseña')).toBe(true); expect(nombreColeccion('dbo', 'admClientes')).toBe('admClientes'); expect(nombreColeccion('ct', 'Mi tabla-1')).toBe('ct_Mi_tabla_1');
  });
  it('la única consulta que arma es un SELECT con tope y nombres escapados (sin inyección)', () => {
    expect(selectDe('dbo', 'adm]Clientes', ['A', 'B]; DROP TABLE x;--'], 100)).toBe('SELECT TOP (100) [A], [B]]; DROP TABLE x;--] FROM [dbo].[adm]]Clientes]');
    expect(selectDe('dbo', 't', ['a'], 0)).toMatch(/TOP \(1\)/); expect(() => selectDe('dbo', 't', [], 5)).toThrow();
    for (const sql of [selectDe('dbo', 't', ['a'], 5)]) expect(sql).toMatch(/^SELECT /);
  });
  it('convierte valores a JSON seguro y descarta binarios', () => {
    expect(valor(new Date('2026-01-02T00:00:00Z'))).toBe('2026-01-02T00:00:00.000Z'); expect(valor(10n)).toBe('10'); expect(valor(NaN)).toBeNull(); expect(valor(Buffer.from('x'))).toBeUndefined(); expect(valor('  hola ')).toBe('hola');
    expect(fila({ a: 1, b: Buffer.from('x'), c: null }, ['a', 'b', 'c'])).toEqual({ a: 1, c: null });
    expect(lotes([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]); expect(lotes([], 2)).toEqual([[]]);
  });
  it('valida la configuración con mensajes claros', () => {
    expect(validarConfig({ url: 'https://x.supabase.co/functions/v1/api', token: 'mir_' + 'a'.repeat(30), sql: { server: 's', database: 'd', user: 'u', password: 'p' } })).toEqual([]);
    expect(validarConfig({ url: 'http://x', token: 'abc', sql: {} }).length).toBe(6);
  });
});
