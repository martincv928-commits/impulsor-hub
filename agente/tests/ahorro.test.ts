import { describe, expect, it } from 'vitest';
import { cacheado } from '../supabase/functions/_shared/llm.ts';
import { buildSystemPrompt } from '../supabase/functions/_shared/prompt.ts';
import { ejecutarConsulta } from '../supabase/functions/_shared/universal/query.ts';

const s = { company_name: 'X', company_profile: '', rules: '', forbidden_topics: [], tone: '', website_url: '', human_contact: '' };
describe('ahorro de tokens', () => {
  it('marca con caché el prompt, la última herramienta y el último mensaje (sin tocar el original)', () => {
    const req = { system: 'sys', tools: [{ name: 'a', description: '', input_schema: {} }, { name: 'b', description: '', input_schema: {} }], messages: [{ role: 'user' as const, content: 'hola' }, { role: 'user' as const, content: [{ type: 'tool_result' as const, tool_use_id: '1', content: 'x' }] }] };
    const o: any = cacheado(req);
    expect(o.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(o.tools[0].cache_control).toBeUndefined(); expect(o.tools[1].cache_control).toBeDefined();
    expect(o.messages[0].content).toBe('hola'); expect(o.messages[1].content[0].cache_control).toBeDefined();
    expect((req.messages[1].content as any)[0].cache_control).toBeUndefined();
  });
  it('sin herramientas no envía tools; mensaje de texto se vuelve bloque con caché', () => {
    const o: any = cacheado({ system: 's', tools: [], messages: [{ role: 'user', content: 'hola' }] });
    expect(o.tools).toBeUndefined(); expect(o.messages[0].content[0]).toEqual({ type: 'text', text: 'hola', cache_control: { type: 'ephemeral' } });
  });
  it('el catálogo va en el prompt del gerente con campos y tipos', () => {
    const p = buildSystemPrompt('gerente', s, '2026-01-01', { universal: true, catalog: [{ name: 'ventas_hist', label: 'ventas (historial)', description: '', fields: [{ name: 'total', type: 'numero' }, { name: 'fecha', type: 'fecha' }, { name: 'items', type: 'lista' }] }] });
    expect(p).toContain('- ventas_hist (ventas (historial)): total[n], fecha[f], items[L]');
    expect(buildSystemPrompt('cliente', s, '2026-01-01', { catalog: [{ name: 'secreta', label: '', description: '', fields: [] }] })).not.toContain('secreta');
  });
  it('por defecto devuelve 15 filas', () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ n: String(i) }));
    const r = ejecutarConsulta(rows, { coleccion: 'c' });
    expect(r.mostradas).toBe(15); expect(r.total_filas).toBe(40); expect(r.truncado).toBe(true);
  });
});
