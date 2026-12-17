import { randomBytes } from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { MCP_SERVER_NAME } from '../shared/protocol';

// Servidor MCP mínimo (transporte "streamable HTTP", solo respuestas JSON) que Agents Code
// ofrece a cada IA. Cada conversación tiene su propia ruta secreta: /mcp/<token>.
// Claude y Codex se conectan por HTTP; Gemini y Mistral solo hablan MCP por stdio y usan
// el puente `mcp-bridge.js` (stdin/stdout ↔ HTTP).

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  text: string;
  isError?: boolean;
}

export interface McpEndpoint {
  tools(): McpTool[];
  call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<McpToolResult>;
}

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

interface RpcMessage { jsonrpc: '2.0'; id?: string | number | null; method?: string; params?: Record<string, unknown> }

export class McpServer {
  private server?: http.Server;
  private port = 0;
  private endpoints = new Map<string, McpEndpoint>();
  /** Llamadas en curso (token:id) para atender `notifications/cancelled`. */
  private inflight = new Map<string, AbortController>();
  private starting?: Promise<void>;

  start(): Promise<void> {
    this.starting ??= new Promise<void>((resolve, reject) => {
      const s = http.createServer((req, res) => void this.onRequest(req, res));
      // Una delegación en primer plano puede tardar mucho: sin límites de tiempo por petición.
      s.requestTimeout = 0;
      s.headersTimeout = 60_000;
      s.keepAliveTimeout = 5_000;
      s.on('error', reject);
      s.listen(0, '127.0.0.1', () => {
        this.port = (s.address() as AddressInfo).port;
        this.server = s;
        resolve();
      });
    });
    return this.starting;
  }

  /** Registra una conversación y devuelve su URL. */
  register(endpoint: McpEndpoint): { url: string; dispose(): void } {
    const token = randomBytes(18).toString('base64url');
    this.endpoints.set(token, endpoint);
    return { url: `http://127.0.0.1:${this.port}/mcp/${token}`, dispose: () => this.endpoints.delete(token) };
  }

  get ready(): boolean {
    return !!this.server;
  }

  close(): void {
    this.server?.close();
    this.server?.closeAllConnections?.();
    this.server = undefined;
    this.starting = undefined;
  }

  private async onRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const m = /^\/mcp\/([\w-]+)\/?$/.exec(req.url ?? '');
    const ep = m ? this.endpoints.get(m[1]) : undefined;
    if (!ep) return send(res, 404, { error: 'unknown endpoint' });
    if (req.method === 'DELETE') return send(res, 200, {});
    // No hay flujo de servidor (SSE): el cliente lo detecta con 405 y sigue solo con POST.
    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });

    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return send(res, 400, rpcError(null, -32700, 'Parse error'));
    }
    // Si el cliente corta la conexión (p. ej. la IA principal se interrumpe), se cancela la llamada.
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });

    const token = m![1];
    const batch = Array.isArray(body) ? (body as RpcMessage[]) : [body as RpcMessage];
    const out = (await Promise.all(batch.map(async (msg) => {
      if (msg?.method === 'notifications/cancelled') {
        this.inflight.get(`${token}:${String(msg.params?.requestId)}`)?.abort();
        return undefined;
      }
      const key = msg?.method === 'tools/call' ? `${token}:${String(msg.id)}` : '';
      if (key) this.inflight.set(key, abort);
      try {
        return await this.handle(ep, msg, abort.signal);
      } finally {
        if (key) this.inflight.delete(key);
      }
    }))).filter((r) => r !== undefined);
    if (!out.length) {
      res.writeHead(202).end();
      return;
    }
    send(res, 200, Array.isArray(body) ? out : out[0], { 'Mcp-Session-Id': 'agents-code' });
  }

  private async handle(ep: McpEndpoint, msg: RpcMessage, signal: AbortSignal): Promise<unknown> {
    if (!msg || typeof msg !== 'object' || !msg.method) return undefined; // respuesta del cliente: se ignora
    const id = msg.id;
    const isNotification = id === undefined || id === null;
    try {
      switch (msg.method) {
        case 'initialize': {
          const asked = String(msg.params?.protocolVersion ?? '');
          return rpcResult(id, {
            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[1],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: MCP_SERVER_NAME, title: 'Agents Code', version: '0.3.0' },
            instructions: 'Agents Code lets you hand work to other AI coding agents (Claude, Codex, Gemini, Mistral) as subagents.',
          });
        }
        case 'ping':
          return rpcResult(id, {});
        case 'tools/list':
          return rpcResult(id, { tools: ep.tools() });
        case 'tools/call': {
          const name = String(msg.params?.name ?? '');
          const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
          const r = await ep.call(name, args, signal);
          return rpcResult(id, { content: [{ type: 'text', text: r.text }], isError: !!r.isError });
        }
        case 'resources/list':
          return rpcResult(id, { resources: [] });
        case 'prompts/list':
          return rpcResult(id, { prompts: [] });
        default:
          if (isNotification) return undefined; // notifications/initialized, cancelled…
          return rpcError(id, -32601, `Method not found: ${msg.method}`);
      }
    } catch (err) {
      if (isNotification) return undefined;
      return rpcResult(id, { content: [{ type: 'text', text: String((err as Error)?.message ?? err) }], isError: true });
    }
  }
}

function rpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}
function rpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 4 * 1024 * 1024) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
