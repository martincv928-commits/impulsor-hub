// Telegram Bot API: lectura de actualizaciones (webhook) y envío. El bot es de la empresa (lo crea con @BotFather). NO PROBADO contra Telegram real.
import type { Attachment } from './reports.ts';

export interface TgIncoming { updateId: number; chatId: number; text: string; isText: boolean }

/** Sólo mensajes de chats privados (uno a uno). Ignora grupos, canales, ediciones y todo lo demás. */
export function parseUpdate(u: any): TgIncoming | null {
  const m = u?.message;
  if (!Number.isInteger(u?.update_id) || !m || m.chat?.type !== 'private' || !Number.isInteger(m.chat?.id) || m.from?.is_bot) return null;
  const isText = typeof m.text === 'string';
  return { updateId: u.update_id, chatId: m.chat.id, text: isText ? m.text : '', isText };
}

/** "/start ABCD2345", "/vincular abcd2345" o sólo el código → el código normalizado; si no, null. */
export function codigoDe(text: string): string | null {
  const m = /^\s*(?:\/(?:start|vincular)(?:@\w+)?\s+)?([A-Za-z0-9]{8})\s*$/.exec(text);
  return m ? m[1].toUpperCase() : null;
}
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O/1/I para dictarlo sin confusión
export function generarCodigo(): string {
  const b = crypto.getRandomValues(new Uint8Array(8)); return [...b].map((x) => ALFABETO[x % ALFABETO.length]).join('');
}
export function generarSecreto(): string {
  const b = crypto.getRandomValues(new Uint8Array(32)); return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export class TelegramClient {
  constructor(private token: string, private fetcher: typeof fetch = fetch) {}
  private async call(method: string, body: unknown): Promise<any> {
    let res: Response;
    try { res = await this.fetcher(`https://api.telegram.org/bot${this.token}/${method}`, body instanceof FormData ? { method: 'POST', body, signal: AbortSignal.timeout(30000) } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) }); }
    catch { throw new Error('No se pudo conectar con Telegram.'); }
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || !j.ok) throw new Error(res.status === 401 ? 'Telegram rechazó el token del bot. Cópialo de nuevo desde @BotFather.' : `Telegram respondió con error ${res.status}${j.description ? ': ' + String(j.description).slice(0, 120) : ''}.`);
    return j.result;
  }
  getMe(): Promise<{ id: number; username: string }> { return this.call('getMe', {}); }
  setWebhook(url: string, secret: string) { return this.call('setWebhook', { url, secret_token: secret, allowed_updates: ['message'], drop_pending_updates: true }); }
  deleteWebhook() { return this.call('deleteWebhook', { drop_pending_updates: true }); }
  sendMessage(chatId: number, text: string) { return this.call('sendMessage', { chat_id: chatId, text }); }
  sendChatAction(chatId: number) { return this.call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {}); }
  sendDocument(chatId: number, att: Attachment) {
    const form = new FormData(); form.append('chat_id', String(chatId));
    form.append('document', new Blob([unb64(att.base64)], { type: att.mime }), att.filename);
    return this.call('sendDocument', form);
  }
}
