// Fuente universal por receta, contra un Ventrolia SIMULADO (no se toca ninguna base real).
import { describe, expect, it } from 'vitest';
import { inferirCampos, plantilla, RestDocSource, validarReceta } from '../supabase/functions/_shared/universal/profile.ts';
import { VENTROLIA } from '../supabase/functions/_shared/universal/recetas.ts';

function fakeVentrolia() {
  const calls: { method: string; url: string; headers: Record<string, string>; body?: any }[] = [];
  const datos: Record<string, any[]> = {
    ventas_hist: Array.from({ length: 1200 }, (_, i) => ({ id: 'v' + i, datos: { folio: 'F' + i, total: 100 + i, fecha: '2026-10-' + String(1 + (i % 28)).padStart(2, '0'), cliente: 'c' + (i % 3), password: 'secreto' } })),
    clientes: [{ id: 'c0', datos: { id: 'c0', nombre: 'Ferretería Ruiz', token_acceso: 'xyz' } }, { id: 'c1', datos: { id: 'c1', nombre: 'Muebles Norte' } }],
    productos: [],
  };
  const fetcher = (async (u: string, init: any = {}) => {
    const url = new URL(u); const headers = init.headers ?? {}; const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method ?? 'GET', url: u, headers, body });
    if (url.pathname === '/auth/v1/token') return body.password === 'bien' && body.email === 'ana__acme@ventor.app' ? Response.json({ access_token: 'JWT1' }) : Response.json({ error: 'x' }, { status: 400 });
    if (headers.authorization !== 'Bearer JWT1') return new Response('no', { status: 401 });
    if (url.pathname === '/rest/v1/rpc/vt_mi_contexto') return init.method === 'POST' ? Response.json(headers.authorization === 'Bearer JWT1' && body !== undefined ? { empresa: { id: 'E1', activa: true }, rol: 'admin' } : null) : new Response('no', { status: 405 });
    if (url.pathname === '/rest/v1/vt_datos') {
      if (url.searchParams.get('empresa_id') !== 'eq.E1') return Response.json([]);
      const col = (url.searchParams.get('coleccion') ?? '').replace('eq.', ''); const all = datos[col] ?? [];
      const off = Number(url.searchParams.get('offset')), lim = Number(url.searchParams.get('limit'));
      return Response.json(all.slice(off, off + lim));
    }
    return new Response('?', { status: 404 });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}
const creds = { codigo: ' ACME ', usuario: 'Ana', password: 'bien' };

describe('receta de Ventrolia (simulada)', () => {
  it('la receta incluida es válida', () => { expect(() => validarReceta(VENTROLIA, { permitirPost: true })).not.toThrow(); expect(() => validarReceta(VENTROLIA)).toThrow(/sólo se permiten consultas GET/); });
  it('conecta, descubre colecciones con datos y oculta campos sensibles', async () => {
    const { fetcher, calls } = fakeVentrolia(); const s = new RestDocSource(VENTROLIA, creds, fetcher);
    expect((await s.ping()).detail).toMatch(/Ventrolia/);
    const cat = await s.discover();
    expect(cat.map((c) => c.name).sort()).toEqual(['clientes', 'ventas_hist']);
    const v = cat.find((c) => c.name === 'ventas_hist')!; expect(v.fields.map((f) => f.name)).toEqual(['_id', 'folio', 'total', 'fecha', 'cliente']); expect(v.fields.find((f) => f.name === 'total')!.type).toBe('numero'); expect(v.fields.find((f) => f.name === 'fecha')!.type).toBe('fecha');
    expect(JSON.stringify(cat)).not.toMatch(/secreto|token_acceso|password/);
    // Sólo lectura: los únicos POST son el inicio de sesión y la consulta de contexto (vt_mi_contexto, como la app); la llave pública va en cada petición; el correo se arma en minúsculas.
    expect(calls.filter((c) => c.method !== 'GET').map((c) => c.url)).toEqual([expect.stringContaining('/auth/v1/token'), expect.stringContaining('/rest/v1/rpc/vt_mi_contexto')]);
    expect(calls.every((c) => c.headers.apikey?.startsWith('sb_publishable_'))).toBe(true);
    expect(calls[0].body.email).toBe('ana__acme@ventor.app');
  });
  it('trae una colección completa paginando, con ids y sin campos sensibles', async () => {
    const { fetcher } = fakeVentrolia(); const s = new RestDocSource(VENTROLIA, creds, fetcher);
    const r = await s.fetch('ventas_hist'); expect(r.rows.length).toBe(1200); expect(r.truncated).toBe(false); expect(r.rows[0]).toMatchObject({ _id: 'v0', folio: 'F0' }); expect(JSON.stringify(r.rows)).not.toContain('secreto');
    const t = await s.fetch('ventas_hist', { limit: 600 }); expect(t.rows.length).toBe(600); expect(t.truncated).toBe(true);
  });
  it('credenciales malas → mensaje claro sin revelar la contraseña; empresa inexistente → aviso', async () => {
    const { fetcher } = fakeVentrolia();
    const e1 = await new RestDocSource(VENTROLIA, { ...creds, password: 'mal' }, fetcher).ping().catch((e) => e as Error);
    expect((e1 as Error).message).toMatch(/rechazó el acceso/); expect((e1 as Error).message).not.toContain('mal');
    const e2 = await new RestDocSource(VENTROLIA, { ...creds, codigo: 'otra' }, fetcher).ping().then(() => null, (e) => e as Error);
    expect(e2?.message).toMatch(/empresa/);
  });
  it('rechaza colecciones fuera de la receta (no se puede pedir cualquier ruta)', async () => {
    const { fetcher, calls } = fakeVentrolia(); const s = new RestDocSource(VENTROLIA, creds, fetcher);
    await expect(s.fetch('vt_usuarios')).rejects.toThrow(/no existe/); expect(calls.length).toBe(0);
  });
});

describe('recetas: validación y plantillas', () => {
  it('plantillas: filtros, codificación en URL y variables desconocidas', () => {
    expect(plantilla('a={{x|trim|lower}}', { x: ' A&B ' }, true)).toBe('a=a%26b');
    expect(plantilla('{{x|lower|raw}}', { x: ' A&B ' }, false)).toBe(' a&b ');
    expect(() => plantilla('{{y}}', {}, true)).toThrow(/no existe/);
  });
  it('rechaza recetas inseguras: http, localhost, encabezado Authorization, rutas con .., variables sin definir', () => {
    const ok = JSON.parse(JSON.stringify(VENTROLIA));
    const mal = (f: (r: any) => void) => { const r = JSON.parse(JSON.stringify(ok)); f(r); return () => validarReceta(r, { permitirPost: true }); };
    expect(mal((r) => { r.base_url = 'http://x.com'; })).toThrow(/https/);
    expect(mal((r) => { r.base_url = 'https://localhost'; })).toThrow();
    expect(mal((r) => { r.encabezados = { Authorization: 'Bearer x' }; })).toThrow(/Encabezado/);
    expect(mal((r) => { r.leer.ruta = '/rest/../admin'; })).toThrow(/ruta/);
    expect(mal((r) => { r.leer.ruta = '/x?c={{no_existe}}'; })).toThrow(/sin definirla/);
    expect(mal((r) => { r.colecciones = ['a b']; })).toThrow(/colecciones/);
  });
  it('infiere tipos y aplana objetos anidados', () => {
    const f = inferirCampos([{ n: 1, t: '2.5', f: '2026-01-02', ok: true, c: { nombre: 'x', pass: 'no' }, l: [1, 2] }]);
    expect(Object.fromEntries(f.map((x) => [x.name, x.type]))).toEqual({ n: 'numero', t: 'numero', f: 'fecha', ok: 'logico', 'c.nombre': 'texto', l: 'lista' });
  });
});
