// SAP Business One y Business Central por receta, contra servidores SIMULADOS (no se toca ningún sistema real).
import { describe, expect, it } from 'vitest';
import { RestDocSource, validarReceta } from '../supabase/functions/_shared/universal/profile.ts';
import { BUSINESS_CENTRAL, RECETAS, SAP_B1 } from '../supabase/functions/_shared/universal/recetas.ts';

function fakeSap() {
  const calls: { method: string; url: string; headers: Record<string, string>; body?: any }[] = [];
  const orders = Array.from({ length: 45 }, (_, i) => ({ DocEntry: i + 1, DocNum: 1000 + i, CardName: 'C' + (i % 2), DocTotal: 100 + i, DocDate: '2026-11-0' + (1 + (i % 9)), 'odata.etag': 'W/"1"', Password: 'x', DocumentLines: [{ ItemCode: 'A' }] }));
  const fetcher = (async (u: string, init: any = {}) => {
    const url = new URL(u); const headers = init.headers ?? {}; const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method ?? 'GET', url: u, headers, body });
    if (url.pathname === '/b1s/v1/Login') return body.CompanyDB === 'SBODEMO' && body.UserName === 'mgr' && body.Password === 'bien' ? Response.json({ SessionId: 'S123' }) : Response.json({ error: 'x' }, { status: 401 });
    if (headers.cookie !== 'B1SESSION=S123') return new Response('no', { status: 401 });
    const ent = url.pathname.replace('/b1s/v1/', '');
    if (ent === 'Orders') { const sk = Number(url.searchParams.get('$skip')); return Response.json({ value: orders.slice(sk, sk + 20) }); } // el servidor limita a 20 por página
    if (ent === 'Items') return Response.json({ value: [] });
    return Response.json({ error: { message: 'Invalid entity' } }, { status: 400 });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}
const sapCreds = { servidor: 'https://sap.acme.com:50000/lo-que-sea', base: ' SBODEMO ', usuario: 'mgr', password: 'bien' };

describe('SAP Business One (simulado)', () => {
  it('las recetas incluidas son válidas', () => { for (const r of Object.values(RECETAS)) expect(() => validarReceta(r, { permitirPost: true })).not.toThrow(); });
  it('inicia sesión con cookie, descubre sólo lo que existe (una entidad desconocida no aborta) y oculta sensibles', async () => {
    const { fetcher, calls } = fakeSap(); const s = new RestDocSource(SAP_B1, sapCreds, fetcher);
    const cat = await s.discover(); expect(cat.map((c) => c.name)).toEqual(['Orders']);
    expect(cat[0].fields.map((f) => f.name)).toContain('DocTotal'); expect(JSON.stringify(cat)).not.toMatch(/Password|etag/);
    expect(calls[0].url).toBe('https://sap.acme.com:50000/b1s/v1/Login'); expect(calls[0].body).toEqual({ CompanyDB: 'SBODEMO', UserName: 'mgr', Password: 'bien' });
    expect(calls.filter((c) => c.method !== 'GET').length).toBe(1); expect(calls.slice(1).every((c) => c.headers.Prefer === 'odata.maxpagesize=500' && c.headers.cookie === 'B1SESSION=S123')).toBe(true);
  });
  it('pagina aunque el servidor entregue páginas más chicas que lo pedido', async () => {
    const { fetcher } = fakeSap(); const r = await new RestDocSource(SAP_B1, sapCreds, fetcher).fetch('Orders');
    expect(r.rows.length).toBe(45); expect(r.truncated).toBe(false); expect(r.rows[0]).not.toHaveProperty('Password');
    const t = await new RestDocSource(SAP_B1, sapCreds, fetcher).fetch('Orders', { limit: 30 }); expect(t.rows.length).toBe(30); expect(t.truncated).toBe(true);
  });
  it('contraseña mala → mensaje claro sin revelarla; servidor inseguro → rechazado antes de conectar', async () => {
    const { fetcher, calls } = fakeSap();
    const e = await new RestDocSource(SAP_B1, { ...sapCreds, password: 'mal' }, fetcher).ping().catch((x) => x as Error); expect((e as Error).message).toMatch(/rechazó/); expect((e as Error).message).not.toContain('mal');
    for (const servidor of ['http://sap.acme.com', 'https://localhost:50000', 'https://192.168.1.5:50000']) expect(() => new RestDocSource(SAP_B1, { ...sapCreds, servidor }, fetcher)).toThrow(/servidor/);
    expect(calls.length).toBe(1);
  });
});

function fakeBc() {
  const calls: { method: string; url: string; headers: Record<string, string>; body?: string }[] = [];
  const fetcher = (async (u: string, init: any = {}) => {
    const url = new URL(u); const headers = init.headers ?? {}; calls.push({ method: init.method ?? 'GET', url: u, headers, body: init.body });
    if (url.host === 'login.microsoftonline.com') { const f = new URLSearchParams(init.body); return url.pathname === '/TEN1/oauth2/v2.0/token' && f.get('grant_type') === 'client_credentials' && f.get('client_secret') === 'sec' && headers['content-type'] === 'application/x-www-form-urlencoded' ? Response.json({ access_token: 'TOK' }) : Response.json({ error: 'invalid_client' }, { status: 401 }); }
    if (url.host !== 'api.businesscentral.dynamics.com') return new Response('?', { status: 404 });
    if (headers.authorization !== 'Bearer TOK') return new Response('no', { status: 401 });
    const base = '/v2.0/TEN1/Production/api/v2.0/';
    if (url.pathname === base + 'companies') return Response.json({ value: url.searchParams.get('$filter') === "name eq 'CRONUS MX'" ? [{ id: 'GUID-1', name: 'CRONUS MX' }] : [] });
    if (!url.pathname.startsWith(base + 'companies(GUID-1)/')) return Response.json({ value: [] });
    const ent = url.pathname.split('/').pop();
    if (ent === 'customers') return Response.json({ value: [{ '@odata.etag': 'x', id: 'c1', displayName: 'Acme', balanceDue: 10.5 }] });
    if (ent === 'salesInvoices') return Response.json({ value: [{ id: 'i1', number: 'FV1', totalAmountIncludingTax: 116, invoiceDate: '2026-11-02' }] });
    if (ent === 'vendors') return new Response('prohibido', { status: 403 }); // sin permiso para esta entidad
    return Response.json({ error: 'x' }, { status: 404 });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}
const bcCreds = { tenant: 'TEN1', cliente: 'app1', secreto: 'sec', entorno: 'Production', empresa: 'CRONUS MX' };

describe('Business Central (simulado)', () => {
  it('OAuth por formulario en otro servidor, empresa por nombre, descubre y quita metadatos OData', async () => {
    const { fetcher, calls } = fakeBc(); const s = new RestDocSource(BUSINESS_CENTRAL, bcCreds, fetcher);
    const cat = await s.discover(); expect(cat.map((c) => c.name).sort()).toEqual(['customers', 'salesInvoices']);
    expect(JSON.stringify(cat)).not.toContain('odata'); expect(cat.find((c) => c.name === 'customers')!.fields.map((f) => f.name)).toEqual(['id', 'displayName', 'balanceDue']);
    expect(calls[0].url).toBe('https://login.microsoftonline.com/TEN1/oauth2/v2.0/token'); expect(calls.filter((c) => c.method !== 'GET').length).toBe(1);
    expect((await s.fetch('salesInvoices')).rows[0]).toMatchObject({ number: 'FV1', totalAmountIncludingTax: 116 });
  });
  it('credenciales malas o empresa inexistente → mensajes claros', async () => {
    const { fetcher } = fakeBc();
    expect(((await new RestDocSource(BUSINESS_CENTRAL, { ...bcCreds, secreto: 'x' }, fetcher).ping().catch((e) => e)) as Error).message).toMatch(/rechazó/);
    expect(((await new RestDocSource(BUSINESS_CENTRAL, { ...bcCreds, empresa: 'Otra' }, fetcher).ping().catch((e) => e)) as Error).message).toMatch(/empresa/);
  });
  it('recetas propias: no se puede mandar el inicio de sesión a un host inseguro', () => {
    const r: any = JSON.parse(JSON.stringify(BUSINESS_CENTRAL)); r.login.base_url = 'http://login.example.com'; expect(() => validarReceta(r, { permitirPost: true })).toThrow(/https/);
    const r2: any = JSON.parse(JSON.stringify(SAP_B1)); r2.login.cookie = 'a;b'; expect(() => validarReceta(r2)).toThrow(/cookie/);
  });
});
