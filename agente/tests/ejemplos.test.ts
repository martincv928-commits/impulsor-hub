// Los archivos de ejemplo de /ejemplos deben pasar la validación estricta tal como los carga una empresa.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeRows, parseDatasetFile, suggestMapping } from '../supabase/functions/_shared/files.ts';
import { DEFAULT_OPTS, type DatasetKey } from '../supabase/functions/_shared/mapping.ts';

describe('archivos de ejemplo', () => {
  for (const [file, ds, withCurrency, n] of [['ventas_ejemplo.csv', 'ventas', true, 60], ['cuentas_por_cobrar_ejemplo.csv', 'cartera_cobrar', true, 14], ['inventario_ejemplo.csv', 'inventario', false, 10]] as const) {
    it(file + ' se carga completo con las columnas sugeridas', async () => {
      const parsed = await parseDatasetFile(file, new Uint8Array(readFileSync('ejemplos/' + file)));
      const m = suggestMapping(ds as DatasetKey, parsed.headers);
      const r = normalizeRows(ds as DatasetKey, parsed, m, DEFAULT_OPTS);
      expect(r.errors).toEqual([]); expect(r.rows.length).toBe(n);
      if (withCurrency) expect(r.rows.every((x) => x.currency === 'MXN')).toBe(true);
      if (ds === 'inventario') expect(r.rows[0].producto).toBe('Tornillo 1/4"');
    });
  }
});
