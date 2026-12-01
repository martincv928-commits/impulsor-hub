// Cliente del LLM (Anthropic Messages API). Detrás de una interfaz para poder probar sin red.
export type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, any> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };
export interface LlmMessage { role: 'user' | 'assistant'; content: string | Block[] }
export interface ToolSpec { name: string; description: string; input_schema: Record<string, unknown> }
export interface LlmRequest { system: string; messages: LlmMessage[]; tools: ToolSpec[] }
export interface LlmUsage { input_tokens: number; output_tokens: number }
/** Tokens: entrada nueva + escritura de caché + lectura de caché (ésta se cobra ~10 %, por eso cuenta 1/10 para el tope). */
export interface LlmResponse { stop_reason: string; content: Block[]; usage?: LlmUsage }
/** Modelo por defecto (barato y rápido). Se puede cambiar sin código con el secreto ANTHROPIC_MODEL. */
export const DEFAULT_MODEL = 'claude-haiku-5-5';
export interface LlmClient { complete(req: LlmRequest): Promise<LlmResponse> }

/** Marca con caché lo que se repite en cada vuelta (instrucciones, herramientas y conversación hasta ahora): se paga ~10 % al reutilizarlo. */
export function cacheado(req: LlmRequest): Record<string, unknown> {
  const eph = { type: 'ephemeral' };
  const tools = req.tools.map((t, i) => (i === req.tools.length - 1 ? { ...t, cache_control: eph } : t));
  const messages = req.messages.map((m, i) => {
    if (i !== req.messages.length - 1) return m;
    const blocks: any[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content.map((b) => ({ ...b }));
    if (blocks.length) blocks[blocks.length - 1].cache_control = eph;
    return { ...m, content: blocks };
  });
  return { system: [{ type: 'text', text: req.system, cache_control: eph }], messages, ...(tools.length ? { tools } : {}) };
}

export class AnthropicClient implements LlmClient {
  constructor(private apiKey: string, private model = DEFAULT_MODEL, private fetcher: typeof fetch = fetch) {}
  async complete(req: LlmRequest): Promise<LlmResponse> {
    const res = await this.fetcher('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: this.model, max_tokens: 1500, ...cacheado(req) }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j: any = await res.json();
    const usage = j.usage ? { input_tokens: (Number(j.usage.input_tokens) || 0) + (Number(j.usage.cache_creation_input_tokens) || 0) + Math.ceil((Number(j.usage.cache_read_input_tokens) || 0) / 10), output_tokens: Number(j.usage.output_tokens) || 0 } : undefined;
    return { stop_reason: j.stop_reason, content: j.content as Block[], usage };
  }
}

/** Una clave de API de Anthropic empieza con "sk-ant-" y no lleva espacios. */
export const looksLikeAnthropicKey = (k: string): boolean => /^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(k);
export const keyHint = (k: string): string => '…' + k.slice(-4);
/** El proveedor rechazó la clave (401/403). */
export const isAuthError = (e: unknown): boolean => e instanceof Error && /^LLM HTTP (401|403)\b/.test(e.message);
