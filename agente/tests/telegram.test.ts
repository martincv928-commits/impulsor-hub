import { describe, expect, it } from 'vitest';
import { codigoDe, generarCodigo, generarSecreto, parseUpdate, TelegramClient } from '../supabase/functions/_shared/telegram.ts';

describe('Telegram: actualizaciones y vinculación', () => {
  it('sólo acepta mensajes privados de personas; ignora grupos, bots, ediciones y basura', () => {
    expect(parseUpdate({ update_id: 5, message: { chat: { id: 77, type: 'private' }, from: { is_bot: false }, text: 'hola' } })).toEqual({ updateId: 5, chatId: 77, text: 'hola', isText: true });
    expect(parseUpdate({ update_id: 6, message: { chat: { id: 77, type: 'private' }, voice: {} } })).toEqual({ updateId: 6, chatId: 77, text: '', isText: false });
    for (const mal of [{ update_id: 1, message: { chat: { id: -100, type: 'group' }, text: 'x' } }, { update_id: 1, message: { chat: { id: 1, type: 'private' }, from: { is_bot: true }, text: 'x' } }, { update_id: 1, edited_message: {} }, { message: { chat: { id: 1, type: 'private' } } }, null, 'x']) expect(parseUpdate(mal as any)).toBeNull();
  });
  it('extrae el código de /start, /vincular o el código solo', () => {
    expect(codigoDe('/start abcd2345')).toBe('ABCD2345'); expect(codigoDe('/vincular@MiBot ABCD2345')).toBe('ABCD2345'); expect(codigoDe(' abcd2345 ')).toBe('ABCD2345');
    for (const no of ['hola', '/start', '/start ABC', 'ventas del mes', '/start ABCD23456']) expect(codigoDe(no)).toBeNull();
  });
  it('genera códigos y secretos con el formato que acepta la base', () => {
    for (let i = 0; i < 50; i++) { expect(generarCodigo()).toMatch(/^[A-Z0-9]{8}$/); expect(generarSecreto()).toMatch(/^[A-Za-z0-9_-]{32,128}$/); }
    expect(new Set(Array.from({ length: 50 }, generarCodigo)).size).toBe(50);
  });
});

describe('TelegramClient (simulado)', () => {
  const calls: { url: string; body: any }[] = [];
  const f = (async (u: string, init: any) => { calls.push({ url: u, body: init.body instanceof FormData ? init.body : JSON.parse(init.body) }); return u.includes('badtoken') ? Response.json({ ok: false, description: 'Unauthorized' }, { status: 401 }) : Response.json({ ok: true, result: { id: 1, username: 'mi_bot' } }); }) as unknown as typeof fetch;
  it('getMe, webhook con secreto y sólo mensajes, mensajes y documentos', async () => {
    const c = new TelegramClient('123:ABC', f);
    expect((await c.getMe()).username).toBe('mi_bot');
    await c.setWebhook('https://x.supabase.co/functions/v1/api/telegram', 'sec'); expect(calls[1].url).toContain('/bot123:ABC/setWebhook'); expect(calls[1].body).toMatchObject({ secret_token: 'sec', allowed_updates: ['message'] });
    await c.sendMessage(7, 'hola'); expect(calls[2].body).toEqual({ chat_id: 7, text: 'hola' });
    await c.sendDocument(7, { filename: 'r.pdf', mime: 'application/pdf', base64: btoa('pdf') }); const fd = calls[3].body as FormData; expect(fd.get('chat_id')).toBe('7'); expect((fd.get('document') as File).name).toBe('r.pdf');
  });
  it('token malo → mensaje claro sin exponer el token', async () => {
    const e = await new TelegramClient('badtoken', f).getMe().catch((x) => x as Error); expect((e as Error).message).toMatch(/rechazó el token/); expect((e as Error).message).not.toContain('badtoken');
  });
});
