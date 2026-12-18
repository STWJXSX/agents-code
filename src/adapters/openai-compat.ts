import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  Capabilities, FileDiff, ModeInfo, ModelInfo, PermissionDecision, ProviderStatus, QuotaInfo, SessionSettings, UserMessage,
} from '../shared/protocol';
import { BaseAdapter } from './base';
import type { Session, SessionHandlers, SessionOptions } from './types';

// Adaptador genérico para APIs compatibles con OpenAI (/v1/chat/completions + /v1/models):
// OpenRouter, Groq, Cerebras, DeepSeek, Ollama, LM Studio, vLLM, etc.

const MAX_STEPS = 120;
const MAX_TOOL_OUTPUT = 32_000;
const DEFAULT_CONTEXT = 128_000;

export const OPENAI_COMPAT_MODES: ModeInfo[] = [
  { id: 'default', label: 'Ask before changes', description: 'Ask before editing files or running commands', kind: 'ask' },
  { id: 'acceptEdits', label: 'Accept edits', description: 'Edit files without asking; ask before running commands', kind: 'edits' },
  { id: 'plan', label: 'Plan', description: 'Read-only: explore and propose a plan, no changes', kind: 'plan' },
  { id: 'bypass', label: 'No permissions', description: 'Edit files and run commands without asking', kind: 'bypass' },
];

export interface OpenAiCompatDeps {
  getBaseUrl(): string | undefined;
  getKey(): string | undefined;
  getDefaultModel(): string | undefined;
  storageDir(): string;
  fetch?: typeof fetch;
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface StreamDelta {
  content?: string | null;
  reasoning_content?: string | null;
  reasoning?: string | null;
  tool_calls?: Array<{
    index?: number;
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
  }>;
}

interface StreamChunk {
  choices?: Array<{ delta?: StreamDelta; finish_reason?: string | null }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  error?: { message?: string };
}

function normalizeBaseUrl(raw?: string): string {
  return (raw ?? '').trim().replace(/\/+$/, '');
}

function isLocalUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(url);
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

// ─────────────────────────── Herramientas ───────────────────────────

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file from the workspace with line numbers.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to project root or absolute.' },
          offset: { type: 'integer', description: '1-based start line (optional).' },
          limit: { type: 'integer', description: 'Max lines to return (default 400).' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file with the given content.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path.' },
          content: { type: 'string', description: 'Full file content.' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace an exact string in a file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path.' },
          old_string: { type: 'string', description: 'Exact text to replace.' },
          new_string: { type: 'string', description: 'Replacement text.' },
        },
        required: ['path', 'old_string', 'new_string'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_directory',
      description: 'List entries of a directory.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Directory path (default: project root).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_shell_command',
      description: 'Run a shell command in the project directory and return stdout, stderr and exit code.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Command to execute.' },
        },
        required: ['command'],
      },
    },
  },
];

const READONLY_TOOLS = TOOLS.filter((t) => t.function.name === 'read_file' || t.function.name === 'list_directory');

function resolvePath(cwd: string, p?: string): string {
  if (!p) return cwd;
  return path.isAbsolute(p) ? p : path.resolve(cwd, p);
}

function trimOut(s: string): string {
  return s.length > MAX_TOOL_OUTPUT ? s.slice(0, MAX_TOOL_OUTPUT) + '\n…(truncated)' : s;
}

function runShell(cmd: string, cwd: string, signal: AbortSignal): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const child = spawn(isWin ? 'cmd' : 'bash', isWin ? ['/c', cmd] : ['-c', cmd], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const onAbort = () => child.kill('SIGTERM');
    signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => { if (stdout.length < MAX_TOOL_OUTPUT) stdout += String(d); });
    child.stderr.on('data', (d) => { if (stderr.length < MAX_TOOL_OUTPUT) stderr += String(d); });
    child.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      resolve({ stdout, stderr: err.message, exitCode: 1 });
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      resolve({ stdout: trimOut(stdout), stderr: trimOut(stderr), exitCode: code ?? 0 });
    });
  });
}

// ─────────────────────────── Adaptador ───────────────────────────

export class OpenAiCompatAdapter extends BaseAdapter {
  readonly id = 'openai' as const;
  private readonly http: typeof fetch;
  private usageToday = { date: '', input: 0, output: 0, requests: 0 };

  constructor(private readonly deps: OpenAiCompatDeps) {
    super();
    this.http = deps.fetch ?? fetch;
    this.knownModes = OPENAI_COMPAT_MODES;
  }

  recordUsage(input: number, output: number) {
    const today = new Date().toISOString().slice(0, 10);
    if (this.usageToday.date !== today) this.usageToday = { date: today, input: 0, output: 0, requests: 0 };
    this.usageToday.input += input;
    this.usageToday.output += output;
    this.usageToday.requests += 1;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    const key = this.deps.getKey()?.trim();
    if (key) h.Authorization = `Bearer ${key}`;
    return h;
  }

  async detect(): Promise<ProviderStatus> {
    const base = normalizeBaseUrl(this.deps.getBaseUrl());
    const key = this.deps.getKey()?.trim();
    const customModel = this.deps.getDefaultModel()?.trim();

    if (!base) {
      return {
        id: this.id,
        available: false,
        installed: false,
        loggedIn: false,
        installHint: 'Set a Base URL in Settings (e.g. https://openrouter.ai/api/v1 or http://localhost:11434/v1).',
      };
    }

    if (!key && !isLocalUrl(base)) {
      return {
        id: this.id,
        available: false,
        installed: false,
        loggedIn: false,
        installHint: 'Add an API key in Settings (not required for localhost / Ollama).',
      };
    }

    const models = await this.fetchModels(base, customModel);
    if (models.length) this.knownModels = models;

    let host = base;
    try { host = new URL(base).host; } catch { /* ignore */ }

    return {
      id: this.id,
      available: true,
      installed: true,
      loggedIn: true,
      version: host,
    };
  }

  private async fetchModels(base: string, customModel?: string): Promise<ModelInfo[]> {
    const list: ModelInfo[] = [];
    if (customModel) {
      list.push({ id: customModel, name: customModel, description: 'Configured default model', efforts: [] });
    }
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6000);
      const res = await this.http(`${base}/models`, { headers: this.headers(), signal: ctrl.signal }).finally(() => clearTimeout(timer));
      if (res.ok) {
        const json = (await res.json()) as { data?: Array<{ id: string; name?: string; description?: string }> };
        for (const m of json.data ?? []) {
          if (!m?.id || list.some((x) => x.id === m.id)) continue;
          list.push({
            id: m.id,
            name: m.name || m.id,
            description: m.description?.slice(0, 120),
            efforts: [],
          });
          if (list.length >= 80) break;
        }
      }
    } catch {
      // Some endpoints do not implement /models; customModel fallback still works.
    }
    if (!list.length) {
      list.push({ id: 'gpt-4o-mini', name: 'gpt-4o-mini', description: 'Set a custom model ID in Settings', efforts: [] });
    }
    return list;
  }

  capabilities(): Capabilities {
    return {
      modes: OPENAI_COMPAT_MODES,
      effort: false,
      thinking: false,
      subagents: false,
      injectMidTurn: false,
      images: true,
      context: true,
      messageSubagent: false,
      stopSubagent: false,
    };
  }

  defaults(): Pick<SessionSettings, 'model' | 'effort' | 'mode'> {
    const custom = this.deps.getDefaultModel()?.trim();
    return {
      model: custom || this.knownModels[0]?.id || 'gpt-4o-mini',
      effort: '',
      mode: 'default',
    };
  }

  async quota(): Promise<QuotaInfo> {
    const base = normalizeBaseUrl(this.deps.getBaseUrl());
    const today = new Date().toISOString().slice(0, 10);
    const hasToday = this.usageToday.date === today && this.usageToday.requests > 0;
    const message = hasToday
      ? `Today: ${formatTokens(this.usageToday.input)} in · ${formatTokens(this.usageToday.output)} out (${this.usageToday.requests} req).`
      : base
        ? `Connected to ${base}. Usage is tracked per session.`
        : 'Configure Base URL in Settings.';
    return {
      provider: this.id,
      status: base ? 'no-data' : 'signed-out',
      plan: isLocalUrl(base) ? 'Local' : 'API',
      windows: [],
      message,
      updatedAt: Date.now(),
    };
  }

  start(opts: SessionOptions, handlers: SessionHandlers): Session {
    return new OpenAiCompatSession(this, this.deps, this.http, opts, handlers);
  }
}

class OpenAiCompatSession implements Session {
  private readonly sessionId: string;
  private readonly filePath: string;
  private settings: SessionSettings;
  private history: ChatMessage[] = [];
  private loaded = false;
  private abort?: AbortController;
  private pendingPerms = new Map<string, (d: PermissionDecision) => void>();
  private alwaysTools = new Set<string>();
  private lastInputTokens = 0;

  constructor(
    private readonly adapter: OpenAiCompatAdapter,
    private readonly deps: OpenAiCompatDeps,
    private readonly http: typeof fetch,
    private readonly opts: SessionOptions,
    private readonly h: SessionHandlers,
  ) {
    this.sessionId = opts.resume || randomUUID();
    this.filePath = path.join(deps.storageDir(), 'openai-compat', `${this.sessionId}.json`);
    this.settings = { ...opts.settings };
    queueMicrotask(() => this.h.nativeId(this.sessionId));
  }

  private async ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as { history?: ChatMessage[] };
      if (Array.isArray(parsed.history)) this.history = parsed.history;
    } catch {
      // New conversation
    }
  }

  private async saveHistory() {
    try {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      await fs.writeFile(this.filePath, JSON.stringify({ history: this.history.slice(-120) }), 'utf8');
    } catch {
      // Ignore storage errors
    }
  }

  send(msg: UserMessage): void {
    void this.runTurn(msg);
  }

  async interrupt(): Promise<void> {
    this.abort?.abort();
    for (const [, resolve] of this.pendingPerms) resolve('deny');
    this.pendingPerms.clear();
  }

  async applySettings(changed: Partial<SessionSettings>): Promise<void> {
    this.settings = { ...this.settings, ...changed };
  }

  answerPermission(id: string, decision: PermissionDecision): void {
    const fn = this.pendingPerms.get(id);
    if (!fn) return;
    this.pendingPerms.delete(id);
    fn(decision);
  }

  answerQuestion(): void {}

  async refreshContext(): Promise<void> {
    if (this.lastInputTokens > 0) {
      this.h.context({
        used: this.lastInputTokens,
        total: DEFAULT_CONTEXT,
        percent: Math.min(100, (this.lastInputTokens / DEFAULT_CONTEXT) * 100),
      });
    }
  }

  dispose(): void {
    this.abort?.abort();
    this.pendingPerms.clear();
  }

  private systemPrompt(): string {
    const modeNote = this.settings.mode === 'plan'
      ? 'You are in READ-ONLY Plan mode. Do not modify files or run commands; explore and propose a clear plan.'
      : 'Use the provided tools to inspect and edit files or run commands when needed.';
    return `You are an expert AI coding assistant working inside Agents Code (VS Code).\nWorkspace: ${this.opts.cwd}\nPlatform: ${os.platform()}\n${modeNote}\nBe concise and accurate.`;
  }

  private async askPermission(tool: string, title: string, detail?: string, diff?: FileDiff): Promise<boolean> {
    if (this.settings.mode === 'bypass') return true;
    if (this.settings.mode === 'acceptEdits' && (tool === 'write_file' || tool === 'edit_file')) return true;
    if (this.alwaysTools.has(tool)) return true;

    const id = randomUUID();
    this.h.event({ type: 'permission-request', id, tool, title, detail: detail ?? '', input: {}, diffs: diff ? [diff] : undefined });
    const decision = await new Promise<PermissionDecision>((resolve) => {
      this.pendingPerms.set(id, resolve);
    });
    this.h.event({ type: 'permission-resolved', id, decision });
    if (decision === 'always') {
      this.alwaysTools.add(tool);
      return true;
    }
    return decision === 'allow';
  }

  private async executeTool(call: ToolCall, signal: AbortSignal): Promise<string> {
    const name = call.function.name;
    let args: Record<string, unknown> = {};
    try {
      args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
    } catch {
      return JSON.stringify({ error: 'Invalid JSON arguments' });
    }

    const toolId = call.id || randomUUID();
    const relOrCmd = String(args.path ?? args.command ?? '');
    this.h.event({ type: 'tool-start', id: toolId, name, title: relOrCmd || name, input: JSON.stringify(args) });

    try {
      if (name === 'read_file') {
        const abs = resolvePath(this.opts.cwd, String(args.path ?? ''));
        const text = await fs.readFile(abs, 'utf8');
        const lines = text.split(/\r?\n/);
        const offset = Math.max(1, Number(args.offset) || 1);
        const limit = Math.max(1, Math.min(2000, Number(args.limit) || 400));
        const slice = lines.slice(offset - 1, offset - 1 + limit).map((l, i) => `${offset + i}\t${l}`).join('\n');
        this.h.event({ type: 'tool-end', id: toolId, isError: false, output: `Read ${Math.min(limit, lines.length)} lines` });
        return trimOut(slice);
      }

      if (name === 'list_directory') {
        const abs = resolvePath(this.opts.cwd, args.path ? String(args.path) : undefined);
        const entries = await fs.readdir(abs, { withFileTypes: true });
        const list = entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort().join('\n');
        this.h.event({ type: 'tool-end', id: toolId, isError: false, output: `${entries.length} entries` });
        return trimOut(list);
      }

      if (this.settings.mode === 'plan') {
        this.h.event({ type: 'tool-end', id: toolId, isError: true, output: 'Blocked in Plan mode' });
        return JSON.stringify({ error: 'Blocked in Plan (read-only) mode.' });
      }

      if (name === 'write_file') {
        const abs = resolvePath(this.opts.cwd, String(args.path ?? ''));
        const content = String(args.content ?? '');
        let before = '';
        try { before = await fs.readFile(abs, 'utf8'); } catch { /* new file */ }
        const ok = await this.askPermission(name, `Write ${args.path}`, undefined, { path: String(args.path), before, after: content });
        if (!ok) {
          this.h.event({ type: 'tool-end', id: toolId, isError: true, output: 'Denied by user' });
          return JSON.stringify({ error: 'Permission denied by user.' });
        }
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, content, 'utf8');
        this.h.event({ type: 'tool-end', id: toolId, isError: false, output: `Wrote ${args.path}`, diffs: [{ path: String(args.path), before, after: content }] });
        return JSON.stringify({ ok: true, path: args.path });
      }

      if (name === 'edit_file') {
        const abs = resolvePath(this.opts.cwd, String(args.path ?? ''));
        const oldStr = String(args.old_string ?? '');
        const newStr = String(args.new_string ?? '');
        const before = await fs.readFile(abs, 'utf8');
        if (!before.includes(oldStr)) {
          this.h.event({ type: 'tool-end', id: toolId, isError: true, output: 'old_string not found' });
          return JSON.stringify({ error: 'old_string not found in file.' });
        }
        const after = before.replace(oldStr, newStr);
        const ok = await this.askPermission(name, `Edit ${args.path}`, undefined, { path: String(args.path), before, after });
        if (!ok) {
          this.h.event({ type: 'tool-end', id: toolId, isError: true, output: 'Denied by user' });
          return JSON.stringify({ error: 'Permission denied by user.' });
        }
        await fs.writeFile(abs, after, 'utf8');
        this.h.event({ type: 'tool-end', id: toolId, isError: false, output: `Edited ${args.path}`, diffs: [{ path: String(args.path), before, after }] });
        return JSON.stringify({ ok: true, path: args.path });
      }

      if (name === 'run_shell_command') {
        const cmd = String(args.command ?? '');
        const ok = await this.askPermission(name, 'Run command', cmd);
        if (!ok) {
          this.h.event({ type: 'tool-end', id: toolId, isError: true, output: 'Denied by user' });
          return JSON.stringify({ error: 'Permission denied by user.' });
        }
        const res = await runShell(cmd, this.opts.cwd, signal);
        const out = [res.stdout, res.stderr ? `stderr:\n${res.stderr}` : '', `exit: ${res.exitCode}`].filter(Boolean).join('\n');
        this.h.event({ type: 'tool-end', id: toolId, isError: res.exitCode !== 0, output: trimOut(out) });
        return trimOut(out);
      }

      this.h.event({ type: 'tool-end', id: toolId, isError: true, output: `Unknown tool: ${name}` });
      return JSON.stringify({ error: `Unknown tool: ${name}` });
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      this.h.event({ type: 'tool-end', id: toolId, isError: true, output: m });
      return JSON.stringify({ error: m });
    }
  }

  private async runTurn(msg: UserMessage): Promise<void> {
    const base = normalizeBaseUrl(this.deps.getBaseUrl());
    if (!base) {
      this.h.event({ type: 'notice', level: 'error', text: 'Configure Base URL for OpenAI-Compatible in Settings.' });
      this.h.event({ type: 'turn-end', status: 'error', error: 'Base URL not configured' });
      return;
    }

    await this.ensureLoaded();
    const ctrl = new AbortController();
    this.abort = ctrl;

    const userContent: ChatMessage['content'] = msg.images.length
      ? [
          ...(msg.text ? [{ type: 'text' as const, text: msg.text }] : []),
          ...msg.images.map((img) => ({
            type: 'image_url' as const,
            image_url: { url: `data:${img.mediaType};base64,${img.data}` },
          })),
        ]
      : msg.text;
    this.history.push({ role: 'user', content: userContent });

    const model = this.settings.model && this.settings.model !== 'default'
      ? this.settings.model
      : (this.deps.getDefaultModel()?.trim() || this.adapter.models()[0]?.id || 'gpt-4o-mini');

    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        if (ctrl.signal.aborted) break;

        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        const key = this.deps.getKey()?.trim();
        if (key) headers.Authorization = `Bearer ${key}`;

        const body: Record<string, unknown> = {
          model,
          stream: true,
          messages: [{ role: 'system', content: this.systemPrompt() }, ...this.history],
          tools: this.settings.mode === 'plan' ? READONLY_TOOLS : TOOLS,
        };

        const res = await this.http(`${base}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });

        if (!res.ok || !res.body) {
          const errText = await res.text().catch(() => res.statusText);
          throw new Error(`HTTP ${res.status}: ${errText.slice(0, 400)}`);
        }

        let assistantText = '';
        let thinkingId: string | null = null;
        let textId: string | null = null;
        const toolCalls = new Map<number, ToolCall>();

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';

          for (const raw of lines) {
            const line = raw.trim();
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (!data || data === '[DONE]') continue;

            let chunk: StreamChunk;
            try { chunk = JSON.parse(data) as StreamChunk; } catch { continue; }
            if (chunk.error?.message) throw new Error(chunk.error.message);

            if (chunk.usage) {
              const inp = chunk.usage.prompt_tokens ?? 0;
              const out = chunk.usage.completion_tokens ?? 0;
              if (inp > 0) {
                this.lastInputTokens = inp;
                this.h.context({ used: inp, total: DEFAULT_CONTEXT, percent: Math.min(100, (inp / DEFAULT_CONTEXT) * 100) });
              }
              if (inp > 0 || out > 0) this.adapter.recordUsage(inp, out);
            }

            const delta = chunk.choices?.[0]?.delta;
            if (!delta) continue;

            const reasoning = delta.reasoning_content ?? delta.reasoning;
            if (reasoning) {
              if (!thinkingId) thinkingId = randomUUID();
              this.h.event({ type: 'thinking-delta', id: thinkingId, text: reasoning });
            }

            if (delta.content) {
              if (!textId) textId = randomUUID();
              assistantText += delta.content;
              this.h.event({ type: 'text-delta', id: textId, text: delta.content });
            }

            if (delta.tool_calls?.length) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0;
                const existing = toolCalls.get(idx) ?? {
                  id: tc.id || `call_${idx}_${randomUUID().slice(0, 8)}`,
                  type: 'function' as const,
                  function: { name: '', arguments: '' },
                };
                if (tc.id) existing.id = tc.id;
                if (tc.function?.name) existing.function.name += tc.function.name;
                if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
                toolCalls.set(idx, existing);
              }
            }
          }
        }

        const calls = [...toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
        this.history.push({
          role: 'assistant',
          content: assistantText || null,
          ...(calls.length ? { tool_calls: calls } : {}),
        });

        if (!calls.length) break;

        for (const call of calls) {
          if (ctrl.signal.aborted) break;
          const result = await this.executeTool(call, ctrl.signal);
          this.history.push({ role: 'tool', tool_call_id: call.id, content: result });
        }
      }
      this.h.event({ type: 'turn-end', status: ctrl.signal.aborted ? 'interrupted' : 'done' });
    } catch (err) {
      if (!ctrl.signal.aborted) {
        const message = err instanceof Error ? err.message : String(err);
        this.h.event({ type: 'notice', level: 'error', text: message });
        this.h.event({ type: 'turn-end', status: 'error', error: message });
      } else {
        this.h.event({ type: 'turn-end', status: 'interrupted' });
      }
    } finally {
      this.abort = undefined;
      await this.saveHistory();
    }
  }
}
