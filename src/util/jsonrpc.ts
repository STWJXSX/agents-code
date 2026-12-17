import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createInterface } from 'node:readline';

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; method: string };

export class RpcError extends Error {
  constructor(message: string, readonly code?: number, readonly data?: unknown) {
    super(message);
  }
}

/** Transporte mínimo para el cliente: escribe líneas JSON y entrega las que llegan. */
export interface LineTransport {
  write(line: string): void;
  onLine(fn: (line: string) => void): void;
  onClose(fn: (error?: string) => void): void;
  kill(): void;
}

export function spawnTransport(cmd: string, args: string[], opts: SpawnOptions): LineTransport {
  const p: ChildProcess = spawn(cmd, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  p.stderr?.on('data', (d) => {
    stderr = (stderr + String(d)).slice(-4000);
  });
  const rl = createInterface({ input: p.stdout! });
  const closers: ((e?: string) => void)[] = [];
  let closed = false;
  const close = (e?: string) => {
    if (closed) return;
    closed = true;
    for (const c of closers) c(e);
  };
  p.on('error', (e) => close(e.message));
  p.on('exit', (code, sig) => close(code === 0 || sig === 'SIGTERM' ? undefined : `${cmd} exited (${code ?? sig}). ${stderr.trim().split('\n').slice(-3).join(' ')}`));
  return {
    write: (l) => {
      if (!closed) p.stdin?.write(l + '\n');
    },
    onLine: (fn) => rl.on('line', fn),
    onClose: (fn) => closers.push(fn),
    kill: () => {
      closed = true;
      p.kill('SIGTERM');
    },
  };
}

/**
 * Cliente JSON-RPC 2.0 sobre líneas (una línea = un mensaje), como `codex app-server`.
 * Gestiona peticiones, notificaciones y peticiones del servidor al cliente.
 */
export class JsonRpcClient {
  private nextId = 1;
  private pending = new Map<number | string, Pending>();
  private notifyHandlers = new Map<string, (params: unknown) => void>();
  private requestHandlers = new Map<string, (params: unknown) => Promise<unknown> | unknown>();
  private anyNotification?: (method: string, params: unknown) => void;
  closed = false;

  constructor(private readonly t: LineTransport, onClose?: (error?: string) => void) {
    t.onLine((l) => this.receive(l));
    t.onClose((e) => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new RpcError(e ?? 'Connection closed'));
      this.pending.clear();
      onClose?.(e);
    });
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new RpcError('Connection closed'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
      this.t.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  notify(method: string, params?: unknown): void {
    this.t.write(JSON.stringify({ jsonrpc: '2.0', method, params }));
  }

  on(method: string, fn: (params: unknown) => void): this {
    this.notifyHandlers.set(method, fn);
    return this;
  }

  onAny(fn: (method: string, params: unknown) => void): this {
    this.anyNotification = fn;
    return this;
  }

  handle(method: string, fn: (params: unknown) => Promise<unknown> | unknown): this {
    this.requestHandlers.set(method, fn);
    return this;
  }

  close(): void {
    this.t.kill();
  }

  private receive(line: string) {
    let m: { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } };
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.method && m.id !== undefined) return void this.serve(m.id, m.method, m.params);
    if (m.method) {
      const h = this.notifyHandlers.get(m.method);
      if (h) h(m.params);
      else this.anyNotification?.(m.method, m.params);
      return;
    }
    if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new RpcError(m.error.message, m.error.code, m.error.data));
      else p.resolve(m.result);
    }
  }

  private async serve(id: number | string, method: string, params: unknown) {
    const h = this.requestHandlers.get(method);
    if (!h) {
      this.t.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unsupported by Agents Code: ${method}` } }));
      return;
    }
    try {
      const result = await h(params);
      this.t.write(JSON.stringify({ jsonrpc: '2.0', id, result: result ?? null }));
    } catch (err) {
      this.t.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: String((err as Error)?.message ?? err) } }));
    }
  }
}
