import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  Capabilities, FileDiff, ModeInfo, ModelInfo, PermissionDecision, ProviderStatus, QuotaInfo, SessionSettings, UserMessage,
} from '../shared/protocol';
import { GEMINI_KEY_URL, PROVIDER_NAMES } from '../shared/protocol';
import { BaseAdapter } from './base';
import type { McpLink, Session, SessionHandlers, SessionOptions } from './types';

// Gemini por la API de Google AI Studio (generativelanguage.googleapis.com) con API key.
// A diferencia del resto de IAs, aquí no hay ninguna CLI: el bucle del agente (llamadas a
// funciones para leer, editar, buscar y ejecutar comandos) lo implementa Agents Code.

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const FALLBACK_MODEL = 'gemini-2.5-flash';
const DEFAULT_CONTEXT = 1_048_576;
/** Máximo de rondas modelo → herramientas por mensaje del usuario. */
const MAX_STEPS = 150;
const MAX_TOOL_OUTPUT = 40_000;

export const GEMINI_MODES: ModeInfo[] = [
  { id: 'default', label: 'Ask before changes', description: 'Ask before editing files or running commands', kind: 'ask' },
  { id: 'acceptEdits', label: 'Accept edits', description: 'Edit files without asking; ask before running commands', kind: 'edits' },
  { id: 'plan', label: 'Plan', description: 'Read-only: explore and propose a plan, no changes', kind: 'plan' },
  { id: 'bypass', label: 'No permissions', description: 'Edit files and run commands without asking', kind: 'bypass' },
];

export interface GeminiApiDeps {
  /** API key (ajustes de Agents Code o variable de entorno). */
  getKey(): string | undefined;
  /** Carpeta donde se guarda el historial de cada sesión (para retomarla). */
  storageDir(): string;
  fetch?: typeof fetch;
}

// ─────────────────────────── Tipos de la API ───────────────────────────

interface Part {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
}
interface Content { role: 'user' | 'model'; parts: Part[] }
interface Usage { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; totalTokenCount?: number; cachedContentTokenCount?: number }
interface StreamChunk {
  candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
  usageMetadata?: Usage;
  promptFeedback?: { blockReason?: string };
  error?: { message?: string; status?: string; code?: number };
}
interface ApiModel {
  name: string;
  displayName?: string;
  description?: string;
  inputTokenLimit?: number;
  supportedGenerationMethods?: string[];
  thinking?: boolean;
}
interface FunctionDecl { name: string; description: string; parameters?: Record<string, unknown> }

export class GeminiApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

// ─────────────────────────── Modelos ───────────────────────────

/** Versión numérica del modelo (gemini-2.5-flash → 2.5). */
function modelVersion(id: string): number {
  const m = /gemini-(\d+(?:\.\d+)?)/.exec(id);
  return m ? parseFloat(m[1]) : 0;
}

/**
 * Niveles de razonamiento por modelo.
 * - Gemini 3+ usa `thinkingLevel` (`minimal`, `low`, `medium`, `high`, `xhigh`).
 * - Gemini 2.5 (y los alias `*-latest`) usa `thinkingBudget`.
 */
export function modelEfforts(id: string, thinking: boolean | undefined): string[] {
  if (thinking === false) return [];
  const v = modelVersion(id);
  if (v >= 4) {
    if (/(neon|hydrogen)/.test(id)) return ['low', 'medium', 'high', 'xhigh'];
    if (/flash-lite/.test(id)) return ['minimal', 'low', 'medium', 'high'];
    return ['low', 'medium', 'high'];
  }
  if (v >= 3) {
    if (/flash-lite/.test(id)) return ['minimal', 'low', 'medium', 'high'];
    if (/flash/.test(id)) return v >= 3.7 ? ['low', 'medium', 'high'] : ['minimal', 'low', 'medium', 'high'];
    // Gemini 3.0 Pro solo admite low/high; a partir de 3.1 Pro admite low/medium/high.
    return v === 3 ? ['low', 'high'] : ['low', 'medium', 'high'];
  }
  if (v >= 2.5) return /pro/.test(id) ? ['low', 'medium', 'high'] : ['none', 'low', 'medium', 'high'];
  if (v === 0 && thinking === true) return /pro/.test(id) ? ['low', 'medium', 'high'] : ['none', 'low', 'medium', 'high'];
  return [];
}

function defaultEffortFor(id: string, efforts: string[]): string | undefined {
  if (!efforts.length) return undefined;
  const v = modelVersion(id);
  if (/flash-lite/.test(id) && efforts.includes('minimal')) return 'minimal';
  if ((/(neon|hydrogen)/.test(id) || (v >= 3 && /pro/.test(id))) && efforts.includes('high')) return 'high';
  return efforts.includes('medium') ? 'medium' : efforts[0];
}

export function toModelInfo(m: ApiModel): ModelInfo | undefined {
  const id = m.name.replace(/^models\//, '');
  if (!/^gemini-/.test(id)) return undefined;
  if (!(m.supportedGenerationMethods ?? []).includes('generateContent')) return undefined;
  if (/(embedding|tts|image|live|audio|robotics|computer-use|aqa|learnlm)/.test(id)) return undefined;
  const efforts = modelEfforts(id, m.thinking);
  const v = modelVersion(id);
  return {
    id,
    name: m.displayName || id,
    description: m.description?.split('\n')[0]?.slice(0, 140),
    efforts,
    defaultEffort: defaultEffortFor(id, efforts),
    older: v > 0 && v < 2.5,
  };
}

/** Modelo por defecto: el Flash estable más reciente (rápido y con buena capa gratuita). */
export function pickDefaultModel(models: ModelInfo[]): string {
  const current = models.filter((m) => !m.older);
  const byVersion = (a: ModelInfo, b: ModelInfo) => modelVersion(b.id) - modelVersion(a.id);
  const stableFlash = current.filter((m) => /^gemini-[\d.]+-flash$/.test(m.id)).sort(byVersion)[0];
  const anyFlash = current.filter((m) => /^gemini-[\d.]+-flash(?!-lite)/.test(m.id)).sort(byVersion)[0];
  return stableFlash?.id ?? anyFlash?.id ?? current[0]?.id ?? models[0]?.id ?? FALLBACK_MODEL;
}

// ─────────────────────────── Adaptador ───────────────────────────

export class GeminiApiAdapter extends BaseAdapter {
  readonly id = 'gemini' as const;
  private limits = new Map<string, number>();
  private keyError?: string;
  private daily = { date: '', requests: 0, input: 0, output: 0, cached: 0 };

  constructor(private readonly deps: GeminiApiDeps) {
    super();
  }

  private get http(): typeof fetch {
    return this.deps.fetch ?? fetch;
  }

  modes(): ModeInfo[] {
    return GEMINI_MODES;
  }

  restore(c: import('./types').AdapterCache): void {
    super.restore(c);
    // Recalcula los efforts por si la caché se guardó con una versión anterior.
    this.knownModels = this.knownModels.map((m) => {
      const efforts = modelEfforts(m.id, m.efforts.length > 0 ? true : undefined);
      return { ...m, efforts, defaultEffort: defaultEffortFor(m.id, efforts) };
    });
  }

  defaults() {
    const model = pickDefaultModel(this.knownModels);
    const info = this.knownModels.find((m) => m.id === model);
    return { model, effort: info?.defaultEffort ?? '', mode: 'default' };
  }

  capabilities(model?: ModelInfo): Capabilities {
    const efforts = model?.efforts ?? modelEfforts(model?.id ?? '', undefined);
    return {
      modes: GEMINI_MODES,
      effort: efforts.length > 0,
      thinking: true,
      subagents: true,
      injectMidTurn: false,
      images: true,
      context: true,
      messageSubagent: false,
      stopSubagent: false,
    };
  }

  async detect(): Promise<ProviderStatus> {
    const key = this.deps.getKey();
    const base: ProviderStatus = {
      id: this.id,
      installed: !!key,
      available: true,
      installHint: `Add your Gemini API key in Agents Code → Settings (get one at ${GEMINI_KEY_URL}).`,
    };
    if (!key) return base;
    try {
      await this.loadModels(key);
      this.keyError = undefined;
      return { ...base, loggedIn: true };
    } catch (err) {
      const e = err as GeminiApiError;
      if (e.status === 400 || e.status === 401 || e.status === 403) {
        this.keyError = e.message;
        return { ...base, loggedIn: false };
      }
      return base; // sin red: se usan los modelos en caché
    }
  }

  /** Pide la lista de modelos de la cuenta (solo los que sirven para chatear con herramientas). */
  async loadModels(key: string): Promise<ModelInfo[]> {
    const out: ModelInfo[] = [];
    let pageToken = '';
    for (let i = 0; i < 5; i++) {
      const url = `${GEMINI_API_BASE}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const r = await this.http(url, { headers: { 'x-goog-api-key': key } });
      if (!r.ok) throw await apiError(r);
      const j = (await r.json()) as { models?: ApiModel[]; nextPageToken?: string };
      for (const m of j.models ?? []) {
        const info = toModelInfo(m);
        if (!info) continue;
        if (m.inputTokenLimit) this.limits.set(info.id, m.inputTokenLimit);
        out.push(info);
      }
      if (!j.nextPageToken) break;
      pageToken = j.nextPageToken;
    }
    out.sort((a, b) => Number(!!a.older) - Number(!!b.older) || modelVersion(b.id) - modelVersion(a.id) || a.id.localeCompare(b.id));
    if (out.length) this.knownModels = out;
    return out;
  }

  contextLimit(model: string): number {
    return this.limits.get(model) ?? DEFAULT_CONTEXT;
  }

  private recordUsage(u: Usage) {
    const today = new Date().toISOString().slice(0, 10);
    if (this.daily.date !== today) this.daily = { date: today, requests: 0, input: 0, output: 0, cached: 0 };
    this.daily.requests++;
    this.daily.input += u.promptTokenCount ?? 0;
    this.daily.output += (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
    this.daily.cached += u.cachedContentTokenCount ?? 0;
  }

  async quota(): Promise<QuotaInfo> {
    if (!this.deps.getKey()) return { provider: this.id, status: 'not-installed', windows: [] };
    if (this.keyError) return { provider: this.id, status: 'signed-out', windows: [], message: `Invalid API key: ${this.keyError}` };
    const today = new Date().toISOString().slice(0, 10);
    if (this.daily.date === today && this.daily.requests > 0) {
      const fmt = (n: number) => n.toLocaleString('en-US');
      return {
        provider: this.id,
        status: 'no-data',
        windows: [],
        plan: 'API key',
        message: `Today: ${fmt(this.daily.input)} in · ${fmt(this.daily.output)} out (${this.daily.requests} req). Tier limits & billing in Google AI Studio.`,
        updatedAt: Date.now(),
      };
    }
    return { provider: this.id, status: 'no-data', windows: [], plan: 'API key', message: 'API key billing & tier limits are managed in Google AI Studio.' };
  }

  start(opts: SessionOptions, handlers: SessionHandlers): Session {
    const key = this.deps.getKey();
    if (!key) throw new Error(`${PROVIDER_NAMES.gemini} has no API key. Add it in Agents Code → Settings (get one at ${GEMINI_KEY_URL}).`);
    return new GeminiApiSession(key, opts, handlers, {
      http: this.http,
      storageDir: this.deps.storageDir(),
      contextLimit: (m) => this.contextLimit(m),
      models: () => this.knownModels,
      onUsage: (u) => this.recordUsage(u),
    });
  }
}

// ─────────────────────────── Sesión ───────────────────────────

interface SessionEnv {
  http: typeof fetch;
  storageDir: string;
  contextLimit(model: string): number;
  models(): ModelInfo[];
  onUsage?(u: Usage): void;
}

interface Saved { version: 1; model: string; history: Content[]; context?: { used: number; total: number } }

type ToolResult = { output: string; isError?: boolean; diffs?: FileDiff[] };

export class GeminiApiSession implements Session {
  private settings: SessionSettings;
  private history: Content[] = [];
  private readonly id: string;
  private ready: Promise<void>;
  private chain: Promise<void> = Promise.resolve();
  private abort?: AbortController;
  private pending = new Map<string, (d: PermissionDecision) => void>();
  private allowed = new Set<string>();
  private turn = 0;
  private seg = 0;
  private lastKind: 'text' | 'thought' | '' = '';
  private toolSeq = 0;
  private mcpTools?: Promise<FunctionDecl[]>;
  private mcpSeq = 0;
  private lastContext?: { used: number; total: number };
  private disposed = false;

  constructor(
    private readonly key: string,
    private readonly opts: SessionOptions,
    private readonly h: SessionHandlers,
    private readonly env: SessionEnv,
  ) {
    this.settings = { ...opts.settings };
    this.id = opts.resume ?? randomUUID();
    this.ready = this.boot();
  }

  private get file(): string {
    return path.join(this.env.storageDir, 'gemini-api', `${this.id.replace(/[^\w-]/g, '_')}.json`);
  }

  private async boot() {
    if (this.opts.resume) {
      try {
        const saved = JSON.parse(await fs.readFile(this.file, 'utf8')) as Saved;
        this.history = Array.isArray(saved.history) ? saved.history : [];
        this.lastContext = saved.context;
      } catch {
        this.h.event({ type: 'notice', level: 'warn', text: 'The saved Gemini API context for this conversation was not found; it continues without previous messages.' });
      }
    }
    this.h.nativeId(this.id);
    if (!this.settings.model || this.settings.model === 'default') {
      const model = pickDefaultModel(this.env.models());
      this.settings.model = model;
      this.h.settingsChanged?.({ model });
    }
  }

  private async save() {
    const data: Saved = { version: 1, model: this.settings.model, history: this.history, context: this.lastContext };
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(data));
  }

  // ─────────────────────────── Envío ───────────────────────────

  send(msg: UserMessage): void {
    this.chain = this.chain.then(() => this.runTurn(msg)).catch(() => {});
  }

  private async runTurn(msg: UserMessage) {
    await this.ready;
    if (this.disposed) return;
    const abort = new AbortController();
    this.abort = abort;
    this.turn++;
    this.seg = 0;
    this.lastKind = '';
    const parts: Part[] = msg.images.map((img) => ({ inlineData: { mimeType: img.mediaType, data: img.data } }));
    if (msg.text) parts.push({ text: msg.text });
    if (!parts.length) parts.push({ text: '(empty message)' });
    this.history.push({ role: 'user', parts });
    try {
      let finish = '';
      for (let step = 0; step < MAX_STEPS; step++) {
        const res = await this.generate(abort.signal);
        finish = res.finishReason;
        const modelParts = res.parts.length ? res.parts : [{ text: '' }];
        this.history.push({ role: 'model', parts: modelParts });
        const calls = res.parts.filter((p) => p.functionCall);
        if (!calls.length) break;
        const responses: Part[] = [];
        for (const c of calls) {
          const fc = c.functionCall!;
          if (abort.signal.aborted) {
            responses.push({ functionResponse: { id: fc.id, name: fc.name, response: { error: 'Interrupted by the user.' } } });
            continue;
          }
          const r = await this.callTool(fc.name, fc.args ?? {}, abort.signal);
          responses.push({
            functionResponse: { id: fc.id, name: fc.name, response: r.isError ? { error: r.output } : { output: r.output } },
          });
        }
        this.history.push({ role: 'user', parts: responses });
        if (abort.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (step === MAX_STEPS - 1) this.h.event({ type: 'notice', level: 'warn', text: `${PROVIDER_NAMES.gemini} stopped after ${MAX_STEPS} tool rounds.` });
      }
      if (finish === 'MAX_TOKENS') this.h.event({ type: 'notice', level: 'warn', text: `${PROVIDER_NAMES.gemini} stopped early (max output tokens).` });
      else if (finish && !['STOP', 'FINISH_REASON_UNSPECIFIED', 'MAX_TOKENS'].includes(finish)) {
        this.h.event({ type: 'notice', level: 'warn', text: `${PROVIDER_NAMES.gemini} stopped: ${finish.toLowerCase().replace(/_/g, ' ')}.` });
      }
      this.h.event({ type: 'turn-end', status: 'done' });
    } catch (err) {
      const last = this.history.at(-1);
      // El historial debe acabar en una respuesta del modelo para poder seguir la conversación.
      if (last?.role === 'user') this.history.push({ role: 'model', parts: [{ text: '(interrupted)' }] });
      if (abort.signal.aborted || (err as Error)?.name === 'AbortError') {
        this.h.event({ type: 'turn-end', status: 'interrupted' });
      } else {
        const e = err as GeminiApiError;
        if (e.status === 400 && /api key/i.test(e.message)) this.h.authChanged?.(false);
        this.h.event({
          type: 'turn-end', status: 'error',
          error: e.status === 400 && /api key/i.test(e.message) ? `Invalid Gemini API key. Update it in Agents Code → Settings. (${e.message})` : String(e?.message ?? err),
          reason: e.status === 429 ? 'quota' : undefined,
        });
      }
    } finally {
      if (this.abort === abort) this.abort = undefined;
      await this.save().catch(() => {});
    }
  }

  /** Una llamada a streamGenerateContent: emite el texto y el razonamiento según llegan. */
  private async generate(signal: AbortSignal): Promise<{ parts: Part[]; finishReason: string }> {
    const model = this.settings.model && this.settings.model !== 'default' ? this.settings.model : pickDefaultModel(this.env.models());
    const modelInfo = this.env.models().find((m) => m.id === model);
    const tc = thinkingConfig(model, this.settings, modelInfo?.efforts);
    const tools = [...BUILTIN_TOOLS, ...(await this.delegateTools())];
    const body = {
      systemInstruction: { parts: [{ text: systemPrompt(this.opts.cwd, this.settings.mode, tools.some((t) => t.name === 'delegate')) }] },
      contents: this.history,
      tools: [{ functionDeclarations: tools }],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
      generationConfig: tc ? { thinkingConfig: tc } : undefined,
    };
    const r = await this.env.http(`${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.key },
      body: JSON.stringify(body),
      signal,
    });
    if (!r.ok) throw await apiError(r);
    const raw: Part[] = [];
    let finishReason = '';
    let usage: Usage | undefined;
    for await (const chunk of sse(r, signal)) {
      if (chunk.error) throw new GeminiApiError(chunk.error.message ?? 'Gemini API error', chunk.error.code ?? 500, chunk.error.status);
      if (chunk.promptFeedback?.blockReason) throw new GeminiApiError(`The prompt was blocked (${chunk.promptFeedback.blockReason}).`, 400);
      if (chunk.usageMetadata) usage = chunk.usageMetadata;
      const cand = chunk.candidates?.[0];
      if (cand?.finishReason) finishReason = cand.finishReason;
      for (const p of cand?.content?.parts ?? []) {
        raw.push(p);
        if (typeof p.text === 'string' && p.text && !p.functionCall) this.emitText(p.text, !!p.thought);
      }
    }
    if (usage) this.reportUsage(model, usage);
    return { parts: mergeParts(raw), finishReason };
  }

  private emitText(text: string, thought: boolean) {
    const kind = thought ? 'thought' : 'text';
    if (this.lastKind !== kind) this.seg++;
    this.lastKind = kind;
    const id = `${this.id}:${this.turn}:${this.seg}`;
    this.h.event({ type: thought ? 'thinking-delta' : 'text-delta', id, text });
  }

  private reportUsage(model: string, u: Usage) {
    this.env.onUsage?.(u);
    const used = u.totalTokenCount ?? (u.promptTokenCount ?? 0) + (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
    const total = this.env.contextLimit(model);
    this.lastContext = { used, total };
    this.h.context({
      used, total, percent: (used / total) * 100,
      cacheReadTokens: u.cachedContentTokenCount,
      breakdown: [
        { name: 'Used', tokens: used, kind: 'used' },
        { name: 'Free space', tokens: Math.max(0, total - used), kind: 'free' },
      ],
    });
  }

  // ─────────────────────────── Herramientas ───────────────────────────

  private async callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    this.lastKind = '';
    const id = `${this.id}:${this.turn}:t${++this.toolSeq}`;
    const cwd = this.opts.cwd;
    const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
    const abs = (p: unknown) => resolvePath(cwd, str(p) || '.');
    const mode = this.settings.mode;
    const readOnly = mode === 'plan';
    try {
      switch (name) {
        case 'read_file': {
          const file = abs(args.path);
          this.h.event({ type: 'tool-start', id, name: 'Read', kind: 'read', input: { file_path: file } });
          return this.end(id, await readFileTool(file, num(args.offset), num(args.limit)));
        }
        case 'list_directory': {
          const dir = abs(args.path);
          this.h.event({ type: 'tool-start', id, name: 'LS', kind: 'read', title: `List ${path.relative(cwd, dir) || '.'}`, input: { path: dir } });
          return this.end(id, await listDirTool(dir));
        }
        case 'glob': {
          const pattern = str(args.pattern);
          this.h.event({ type: 'tool-start', id, name: 'Glob', kind: 'search', input: { pattern, path: args.path } });
          return this.end(id, await globTool(abs(args.path), pattern, signal));
        }
        case 'grep': {
          const pattern = str(args.pattern);
          this.h.event({ type: 'tool-start', id, name: 'Grep', kind: 'search', input: { pattern, path: args.path, glob: args.glob } });
          return this.end(id, await grepTool(abs(args.path), pattern, str(args.glob), !!args.case_insensitive, signal));
        }
        case 'write_file': {
          const file = abs(args.path);
          const content = str(args.content);
          const before = await fs.readFile(file, 'utf8').catch(() => '');
          const diffs = [{ path: file, before, after: content }];
          const input = { file_path: file, content };
          this.h.event({ type: 'tool-start', id, name: 'Write', kind: 'edit', input, diffs });
          if (readOnly) return this.end(id, planBlocked());
          if (!(await this.permit(id, 'edit', mode, { tool: 'Write', title: `Write ${path.relative(cwd, file)}`, input, diffs }))) return this.end(id, denied());
          await fs.mkdir(path.dirname(file), { recursive: true });
          await fs.writeFile(file, content);
          return this.end(id, { output: `Wrote ${content.split('\n').length} lines to ${file}.`, diffs });
        }
        case 'edit_file': {
          const file = abs(args.path);
          const oldS = str(args.old_string);
          const newS = str(args.new_string);
          const input = { file_path: file, old_string: oldS, new_string: newS };
          const before = await fs.readFile(file, 'utf8').catch(() => undefined);
          this.h.event({ type: 'tool-start', id, name: 'Edit', kind: 'edit', input });
          if (before === undefined) return this.end(id, { output: `File not found: ${file}`, isError: true });
          const res = applyEdit(before, oldS, newS, !!args.replace_all);
          if ('error' in res) return this.end(id, { output: res.error, isError: true });
          const diffs = [{ path: file, before, after: res.text }];
          this.h.event({ type: 'tool-start', id, name: 'Edit', kind: 'edit', input, diffs });
          if (readOnly) return this.end(id, planBlocked());
          if (!(await this.permit(id, 'edit', mode, { tool: 'Edit', title: `Edit ${path.relative(cwd, file)}`, input, diffs }))) return this.end(id, denied());
          await fs.writeFile(file, res.text);
          return this.end(id, { output: `Edited ${file} (${res.count} replacement${res.count === 1 ? '' : 's'}).`, diffs });
        }
        case 'run_shell_command': {
          const command = str(args.command);
          const input = { command, description: str(args.description) || undefined };
          this.h.event({ type: 'tool-start', id, name: 'Bash', kind: 'execute', input });
          if (readOnly) return this.end(id, planBlocked());
          if (!(await this.permit(id, 'shell', mode, { tool: 'Bash', title: str(args.description) || command, input }))) return this.end(id, denied());
          const timeout = Math.min(Math.max(num(args.timeout_seconds) ?? 120, 1), 600) * 1000;
          return this.end(id, await shellTool(command, abs(args.directory), timeout, signal));
        }
        case 'delegate': {
          this.h.event({ type: 'tool-start', id, name: 'delegate', input: args });
          return this.end(id, await this.mcpCall(name, args, signal));
        }
        default:
          return { output: `Unknown tool: ${name}`, isError: true };
      }
    } catch (err) {
      if (signal.aborted) return this.end(id, { output: 'Interrupted by the user.', isError: true });
      return this.end(id, { output: String((err as Error)?.message ?? err), isError: true });
    }
  }

  private end(id: string, r: ToolResult): ToolResult {
    this.h.event({ type: 'tool-end', id, output: r.output.length > 8000 ? r.output.slice(0, 8000) + '\n…' : r.output, isError: !!r.isError, diffs: r.diffs });
    return { ...r, output: clip(r.output) };
  }

  /** Pide permiso según el modo. `always` vale para el resto de la sesión y ese tipo de herramienta. */
  private permit(id: string, kind: 'edit' | 'shell', mode: string, req: { tool: string; title: string; input: unknown; diffs?: FileDiff[] }): Promise<boolean> {
    if (mode === 'bypass' || this.allowed.has(kind) || (mode === 'acceptEdits' && kind === 'edit')) return Promise.resolve(true);
    const pid = `${id}:perm`;
    return new Promise((resolve) => {
      this.pending.set(pid, (d) => {
        if (d === 'always') this.allowed.add(kind);
        resolve(d !== 'deny');
      });
      this.h.event({ type: 'permission-request', id: pid, tool: req.tool, title: req.title, detail: '', input: req.input, diffs: req.diffs });
    });
  }

  answerPermission(id: string, decision: PermissionDecision): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    this.h.event({ type: 'permission-resolved', id, decision });
    p(decision);
  }

  answerQuestion(): void {
    /* sin preguntas estructuradas */
  }

  // ─────────────────────────── MCP (herramienta delegate) ───────────────────────────

  private delegateTools(): Promise<FunctionDecl[]> {
    const mcp = this.opts.mcp;
    if (!mcp?.url) return Promise.resolve([]);
    this.mcpTools ??= (async () => {
      await mcpRpc(this.env.http, mcp, ++this.mcpSeq, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agents-code-gemini-api', version: '0.4.0' } });
      const r = (await mcpRpc(this.env.http, mcp, ++this.mcpSeq, 'tools/list', {})) as { tools?: { name: string; description?: string; inputSchema?: Record<string, unknown> }[] };
      return (r.tools ?? []).map((t) => ({ name: t.name, description: t.description ?? t.name, parameters: cleanSchema(t.inputSchema ?? { type: 'object', properties: {} }) }));
    })().catch(() => {
      this.mcpTools = undefined;
      return [];
    });
    return this.mcpTools;
  }

  private async mcpCall(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    if (!this.opts.mcp?.url) return { output: 'Subagents are not available.', isError: true };
    const r = (await mcpRpc(this.env.http, this.opts.mcp, ++this.mcpSeq, 'tools/call', { name, arguments: args }, signal)) as { content?: { type: string; text?: string }[]; isError?: boolean };
    return { output: (r.content ?? []).map((c) => c.text ?? '').join('\n'), isError: !!r.isError };
  }

  // ─────────────────────────── Resto de la interfaz ───────────────────────────

  async interrupt(): Promise<void> {
    for (const [id, p] of this.pending) {
      this.h.event({ type: 'permission-resolved', id, decision: 'deny' });
      p('deny');
    }
    this.pending.clear();
    this.abort?.abort();
  }

  async applySettings(changed: Partial<SessionSettings>): Promise<void> {
    this.settings = { ...this.settings, ...changed };
  }

  async refreshContext(): Promise<void> {
    await this.ready;
    const c = this.lastContext;
    if (c && c.total > 0) {
      this.h.context({ used: c.used, total: c.total, percent: (c.used / c.total) * 100, breakdown: [
        { name: 'Used', tokens: c.used, kind: 'used' },
        { name: 'Free space', tokens: Math.max(0, c.total - c.used), kind: 'free' },
      ] });
    }
  }

  async quota(): Promise<QuotaInfo | null> {
    return null;
  }

  /** Resume la conversación con el propio modelo y sustituye el historial por el resumen. */
  async compact(): Promise<void> {
    await this.ready;
    if (!this.history.length) return;
    const run = async () => {
      this.h.event({ type: 'notice', level: 'info', text: 'Compacting conversation…' });
      const model = this.settings.model || pickDefaultModel(this.env.models());
      const r = await this.env.http(`${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.key },
        body: JSON.stringify({
          contents: [...this.history, { role: 'user', parts: [{ text: COMPACT_PROMPT }] }],
          tools: [{ functionDeclarations: BUILTIN_TOOLS }],
          toolConfig: { functionCallingConfig: { mode: 'NONE' } },
        }),
      });
      if (!r.ok) throw await apiError(r);
      const j = (await r.json()) as StreamChunk;
      const summary = (j.candidates?.[0]?.content?.parts ?? []).filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim();
      if (!summary) throw new Error('Gemini returned an empty summary.');
      this.history = [
        { role: 'user', parts: [{ text: `This conversation was compacted. Summary of everything so far:\n\n${summary}` }] },
        { role: 'model', parts: [{ text: 'Understood. I will continue from this summary.' }] },
      ];
      this.lastContext = undefined;
      await this.save();
      this.h.event({ type: 'notice', level: 'info', text: 'Conversation compacted.' });
    };
    const p = this.chain.then(run);
    this.chain = p.catch(() => {});
    await p;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    void this.interrupt();
  }
}

// ─────────────────────────── Utilidades de la API ───────────────────────────

async function apiError(r: Response): Promise<GeminiApiError> {
  let msg = `${r.status} ${r.statusText}`;
  let code: string | undefined;
  try {
    const j = (await r.json()) as { error?: { message?: string; status?: string } } | { error?: { message?: string; status?: string } }[];
    const e = Array.isArray(j) ? j[0]?.error : j.error;
    if (e?.message) msg = e.message;
    code = e?.status;
  } catch { /* cuerpo no JSON */ }
  return new GeminiApiError(msg, r.status, code);
}

/** Lee una respuesta `text/event-stream` y devuelve cada `data:` como JSON. */
async function* sse(r: Response, signal: AbortSignal): AsyncGenerator<StreamChunk> {
  if (!r.body) return;
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const onAbort = () => void reader.cancel().catch(() => {});
  signal.addEventListener('abort', onAbort);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(buf[i] === '\r' ? i + 4 : i + 2);
        const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
        if (data) yield JSON.parse(data) as StreamChunk;
      }
    }
    const rest = buf.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
    if (rest.trim()) yield JSON.parse(rest) as StreamChunk;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Junta los trozos de texto consecutivos del mismo tipo (respuesta o razonamiento) para el
 * historial, conservando las firmas de razonamiento que Gemini exige recibir de vuelta.
 */
export function mergeParts(raw: Part[]): Part[] {
  const out: Part[] = [];
  for (const p of raw) {
    const prev = out.at(-1);
    const isText = typeof p.text === 'string' && !p.functionCall && !p.inlineData;
    const prevText = prev && typeof prev.text === 'string' && !prev.functionCall && !prev.inlineData;
    if (isText && prevText && !!prev!.thought === !!p.thought && !(prev!.thoughtSignature && p.text)) {
      prev!.text += p.text!;
      if (p.thoughtSignature) prev!.thoughtSignature = p.thoughtSignature;
      continue;
    }
    if (isText && !p.text && !p.thoughtSignature) continue;
    out.push({ ...p });
  }
  return out;
}

function thinkingConfig(model: string, s: SessionSettings, knownEfforts?: string[]): Record<string, unknown> | undefined {
  const efforts = knownEfforts ?? modelEfforts(model, undefined);
  const cfg: Record<string, unknown> = { includeThoughts: s.thinking };
  if (!efforts.length) return undefined;
  const effort = efforts.includes(s.effort) ? s.effort : undefined;
  if (modelVersion(model) >= 3) {
    if (effort) cfg.thinkingLevel = effort;
  } else if (effort) {
    const pro = /pro/.test(model);
    cfg.thinkingBudget = { none: 0, low: 1024, medium: 8192, high: pro ? 32768 : 24576 }[effort] ?? -1;
    if (cfg.thinkingBudget === 0) cfg.includeThoughts = false;
  }
  return cfg;
}

async function mcpRpc(http: typeof fetch, mcp: McpLink, id: number, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const r = await http(mcp.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    signal,
  });
  const j = (await r.json()) as { result?: unknown; error?: { message?: string } };
  if (j.error) throw new Error(j.error.message ?? 'MCP error');
  return j.result;
}

const SCHEMA_KEYS = new Set(['type', 'format', 'description', 'nullable', 'enum', 'maxItems', 'minItems', 'properties', 'required', 'items', 'anyOf', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'title']);

/** Deja solo lo que admite el esquema OpenAPI de las function declarations de Gemini. */
export function cleanSchema(s: unknown): Record<string, unknown> {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s as Record<string, unknown>)) {
    if (!SCHEMA_KEYS.has(k)) continue;
    if (k === 'properties' && v && typeof v === 'object') {
      out.properties = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [pk, cleanSchema(pv)]));
    } else if (k === 'items') out.items = cleanSchema(v);
    else if (k === 'anyOf' && Array.isArray(v)) out.anyOf = v.map(cleanSchema);
    else if (k === 'type' && Array.isArray(v)) {
      const t = v.filter((x) => x !== 'null');
      out.type = t[0] ?? 'string';
      if (v.includes('null')) out.nullable = true;
    } else out[k] = v;
  }
  return out;
}

// ─────────────────────────── Herramientas locales ───────────────────────────

const BUILTIN_TOOLS: FunctionDecl[] = [
  {
    name: 'read_file',
    description: 'Read a text file. Returns lines prefixed with their line number. Use offset/limit for large files.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path, absolute or relative to the project root.' },
        offset: { type: 'integer', description: 'First line to read (1-based). Optional.' },
        limit: { type: 'integer', description: 'Maximum number of lines (default 2000). Optional.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_directory',
    description: 'List the entries of a directory (directories end with /).',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Directory path (default: project root).' } } },
  },
  {
    name: 'glob',
    description: 'Find files by glob pattern, e.g. "src/**/*.ts" or "**/package.json". Skips node_modules, .git and build folders.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern relative to the search directory.' },
        path: { type: 'string', description: 'Directory to search in (default: project root).' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'grep',
    description: 'Search file contents with a regular expression. Returns matching lines as path:line:text.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regular expression to search for.' },
        path: { type: 'string', description: 'File or directory to search (default: project root).' },
        glob: { type: 'string', description: 'Only search files matching this glob, e.g. "*.ts". Optional.' },
        case_insensitive: { type: 'boolean', description: 'Ignore case. Optional.' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'edit_file',
    description: 'Replace an exact string in a file. old_string must match the file exactly (including indentation) and be unique unless replace_all is true. Read the file first. To create a file use write_file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path.' },
        old_string: { type: 'string', description: 'Exact text to replace.' },
        new_string: { type: 'string', description: 'Replacement text.' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence. Optional.' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a file or overwrite it completely with the given content. Prefer edit_file for changes to existing files.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path.' },
        content: { type: 'string', description: 'Full file content.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'run_shell_command',
    description: 'Run a shell command (bash on Linux/macOS, cmd on Windows) in the project. Returns stdout, stderr and the exit code. Do not start interactive programs or servers that never exit.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command to run.' },
        description: { type: 'string', description: 'Short description of what it does (shown to the user).' },
        directory: { type: 'string', description: 'Working directory (default: project root). Optional.' },
        timeout_seconds: { type: 'integer', description: 'Timeout in seconds (default 120, max 600). Optional.' },
      },
      required: ['command'],
    },
  },
];

const COMPACT_PROMPT = 'Summarize this conversation so it can continue from the summary alone: the user\'s goals and requests, decisions made, files read or changed (with paths), commands run and their results, the current state and any pending next steps. Be thorough but concise. Reply with the summary only.';

function systemPrompt(cwd: string, mode: string, delegate: boolean): string {
  const lines = [
    'You are Gemini, an expert software engineer working as a coding agent inside the user\'s editor (Agents Code for VS Code).',
    `Project root (working directory): ${cwd}`,
    `Platform: ${process.platform} (${os.release()}). Date: ${new Date().toISOString().slice(0, 10)}.`,
    '',
    'Guidelines:',
    '- Use the tools to inspect the project before answering questions about it or changing it. Do not guess file contents.',
    '- Read a file before editing it. Prefer edit_file with a unique old_string for changes; use write_file for new files.',
    '- Keep changes focused on what the user asked. Follow the existing code style and conventions.',
    '- After making changes, run the relevant build, lint or tests with run_shell_command when it makes sense.',
    '- Be concise. Use Markdown. Refer to files with their relative paths.',
    '- If a tool call is denied by the user, do not retry it the same way; adjust or ask.',
  ];
  if (mode === 'plan') lines.push('', 'PLAN MODE: you are in read-only mode. Explore with read/search tools only and finish with a clear, step-by-step implementation plan. Do not try to edit files or run commands.');
  if (delegate) lines.push('', 'You can hand self-contained tasks to other AI coding agents with the `delegate` tool (subagents). Use it when it clearly helps; otherwise do the work yourself.');
  return lines.join('\n');
}

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', 'target', '.venv', 'venv', '__pycache__', '.next', '.cache']);

export function resolvePath(cwd: string, p: string): string {
  const t = p.trim();
  if (t === '~' || t.startsWith('~/')) return path.join(os.homedir(), t.slice(2));
  return path.resolve(cwd, t);
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.floor(n) : undefined;
}

function clip(s: string, max = MAX_TOOL_OUTPUT): string {
  if (s.length <= max) return s;
  const half = Math.floor(max / 2);
  return `${s.slice(0, half)}\n\n… (${s.length - max} characters omitted) …\n\n${s.slice(-half)}`;
}

function denied(): ToolResult {
  return { output: 'The user denied this action.', isError: true };
}
function planBlocked(): ToolResult {
  return { output: 'Plan mode is read-only: this action is not allowed. Present your plan to the user instead.', isError: true };
}

async function readFileTool(file: string, offset?: number, limit?: number): Promise<ToolResult> {
  const stat = await fs.stat(file);
  if (stat.isDirectory()) return { output: `${file} is a directory. Use list_directory.`, isError: true };
  const buf = await fs.readFile(file);
  if (buf.subarray(0, 8000).includes(0)) return { output: `${file} is a binary file (${stat.size} bytes).`, isError: true };
  const lines = buf.toString('utf8').split('\n');
  const start = Math.max(1, offset ?? 1);
  const count = Math.max(1, limit ?? 2000);
  const slice = lines.slice(start - 1, start - 1 + count);
  const body = slice.map((l, i) => `${start + i}\t${l.length > 2000 ? l.slice(0, 2000) + '…' : l}`).join('\n');
  const more = start - 1 + count < lines.length ? `\n\n(${lines.length} lines in total; use offset to read more)` : '';
  return { output: (body || '(empty file)') + more };
}

async function listDirTool(dir: string): Promise<ToolResult> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const names = entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort((a, b) => Number(b.endsWith('/')) - Number(a.endsWith('/')) || a.localeCompare(b));
  return { output: names.length ? names.slice(0, 1000).join('\n') + (names.length > 1000 ? `\n… (${names.length - 1000} more)` : '') : '(empty directory)' };
}

export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const close = glob.indexOf('}', i);
      if (close > i) {
        re += `(?:${glob.slice(i + 1, close).split(',').map((x) => x.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`;
        i = close;
      } else re += '\\{';
    } else re += /[.+^$()|[\]\\]/.test(c) ? `\\${c}` : c;
  }
  return new RegExp(`^${re}$`);
}

async function walk(root: string, visit: (rel: string) => boolean | void, signal?: AbortSignal): Promise<void> {
  const stack = [''];
  while (stack.length) {
    if (signal?.aborted) return;
    const rel = stack.pop()!;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!IGNORED_DIRS.has(e.name)) stack.push(r);
      } else if (visit(r) === false) return;
    }
  }
}

async function globTool(root: string, pattern: string, signal: AbortSignal): Promise<ToolResult> {
  if (!pattern) return { output: 'pattern is required.', isError: true };
  const re = globToRegExp(pattern.replace(/^\.\//, ''));
  const base = !pattern.includes('/') ? globToRegExp(pattern) : undefined;
  const found: string[] = [];
  await walk(root, (rel) => {
    if (re.test(rel) || (base && base.test(path.basename(rel)))) found.push(rel);
    return found.length < 500;
  }, signal);
  found.sort();
  return { output: found.length ? found.join('\n') + (found.length >= 500 ? '\n… (limited to 500 results)' : '') : 'No files found.' };
}

async function grepTool(target: string, pattern: string, glob: string, ci: boolean, signal: AbortSignal): Promise<ToolResult> {
  if (!pattern) return { output: 'pattern is required.', isError: true };
  let re: RegExp;
  try {
    re = new RegExp(pattern, ci ? 'i' : '');
  } catch (err) {
    return { output: `Invalid regular expression: ${(err as Error).message}`, isError: true };
  }
  const filter = glob ? globToRegExp(glob) : undefined;
  const out: string[] = [];
  const stat = await fs.stat(target);
  const files: string[] = [];
  if (stat.isFile()) files.push(target);
  else {
    await walk(target, (rel) => {
      if (!filter || filter.test(rel) || filter.test(path.basename(rel))) files.push(path.join(target, rel));
      return files.length < 20_000;
    }, signal);
  }
  for (const f of files) {
    if (signal.aborted || out.length >= 300) break;
    let buf: Buffer;
    try {
      const s = await fs.stat(f);
      if (s.size > 2_000_000) continue;
      buf = await fs.readFile(f);
    } catch {
      continue;
    }
    if (buf.subarray(0, 8000).includes(0)) continue;
    const lines = buf.toString('utf8').split('\n');
    const rel = path.relative(stat.isFile() ? path.dirname(target) : target, f) || path.basename(f);
    for (let i = 0; i < lines.length && out.length < 300; i++) {
      if (re.test(lines[i])) out.push(`${rel}:${i + 1}:${lines[i].length > 300 ? lines[i].slice(0, 300) + '…' : lines[i]}`);
    }
  }
  return { output: out.length ? out.join('\n') + (out.length >= 300 ? '\n… (limited to 300 matches)' : '') : 'No matches found.' };
}

export function applyEdit(text: string, oldS: string, newS: string, all: boolean): { text: string; count: number } | { error: string } {
  if (!oldS) return { error: 'old_string is empty. Use write_file to create or overwrite a file.' };
  if (oldS === newS) return { error: 'old_string and new_string are identical.' };
  let count = text.split(oldS).length - 1;
  let source = text;
  let o = oldS;
  let n = newS;
  // Archivos con CRLF: el modelo suele escribir solo \n.
  if (!count && text.includes('\r\n') && !oldS.includes('\r\n')) {
    o = oldS.replace(/\n/g, '\r\n');
    n = newS.replace(/\n/g, '\r\n');
    count = source.split(o).length - 1;
  }
  if (!count) return { error: 'old_string was not found in the file. Read the file again and copy the exact text, including whitespace.' };
  if (count > 1 && !all) return { error: `old_string appears ${count} times. Add more surrounding context to make it unique, or set replace_all.` };
  source = all ? source.split(o).join(n) : source.replace(o, () => n);
  return { text: source, count: all ? count : 1 };
}

function shellTool(command: string, cwd: string, timeout: number, signal: AbortSignal): Promise<ToolResult> {
  return new Promise((resolve) => {
    const win = process.platform === 'win32';
    const p = win
      ? spawn('cmd.exe', ['/d', '/s', '/c', command], { cwd, windowsHide: true })
      : spawn(process.env.SHELL && /bash|zsh/.test(process.env.SHELL) ? process.env.SHELL : '/bin/bash', ['-c', command], { cwd, detached: true });
    let out = '';
    let killed = '';
    const add = (d: Buffer) => {
      out += d.toString('utf8');
      if (out.length > 4 * MAX_TOOL_OUTPUT) out = out.slice(0, MAX_TOOL_OUTPUT) + '\n…\n' + out.slice(-MAX_TOOL_OUTPUT);
    };
    p.stdout?.on('data', add);
    p.stderr?.on('data', add);
    p.stdin?.end();
    const kill = (why: string) => {
      killed = why;
      try {
        if (!win && p.pid) process.kill(-p.pid, 'SIGTERM');
        else p.kill();
      } catch { p.kill(); }
    };
    const timer = setTimeout(() => kill(`Timed out after ${timeout / 1000}s.`), timeout);
    const onAbort = () => kill('Interrupted by the user.');
    signal.addEventListener('abort', onAbort);
    let finished = false;
    const done = (code: number | null, err?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      const text = out.trim() || '(no output)';
      if (err) return resolve({ output: `Failed to run: ${err.message}`, isError: true });
      resolve({ output: `${text}${killed ? `\n\n${killed}` : ''}\n\nExit code: ${code ?? 'killed'}`, isError: !!killed || code !== 0 });
    };
    p.on('error', (err) => done(null, err));
    p.on('close', (code) => done(code));
  });
}
