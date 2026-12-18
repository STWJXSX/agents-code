import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type {
  CanUseTool, Options, PermissionMode, PermissionResult, PermissionUpdate, Query, SDKMessage, SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  AccountInfo, Capabilities, ModeInfo, ModelInfo, PermissionDecision, ProviderStatus, Question,
  QuotaInfo, QuotaWindow, SessionSettings, SlashCommand, UserMessage,
} from '../shared/protocol';
import { MCP_SERVER_NAME } from '../shared/protocol';
import { AsyncQueue } from '../util/async-queue';
import { binaryVersion, locateBinary } from '../util/detect';
import { BaseAdapter, fmtReset, type Learn } from './base';
import type { Session, SessionHandlers, SessionOptions } from './types';

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => Query;
const exec = promisify(execFile);

export const CLAUDE_MODES: ModeInfo[] = [
  { id: 'default', label: 'Ask', description: 'Ask before editing files or running commands', kind: 'ask' },
  { id: 'acceptEdits', label: 'Accept edits', description: 'Edit files freely, ask before commands', kind: 'edits' },
  { id: 'auto', label: 'Auto', description: 'A classifier approves safe actions and asks when unsure', kind: 'auto' },
  { id: 'plan', label: 'Plan', description: 'Read only, then propose a plan', kind: 'plan' },
  { id: 'bypassPermissions', label: 'No permissions', description: 'Do everything without asking', kind: 'bypass' },
];

const WINDOW_LABELS: Record<string, string> = {
  five_hour: '5-hour session', seven_day: 'Weekly', seven_day_opus: 'Weekly · Opus',
  seven_day_sonnet: 'Weekly · Sonnet', overage: 'Extra usage',
};

export class ClaudeAdapter extends BaseAdapter {
  readonly id = 'claude' as const;
  private bin?: string;
  private version?: string;
  private live = new Set<ClaudeSession>();

  constructor(
    private readonly getConfiguredPath: () => string | undefined,
    private readonly loadQuery: () => Promise<QueryFn>,
  ) {
    super();
    this.knownModes = CLAUDE_MODES;
  }

  defaults() {
    return { model: 'default', effort: 'medium', mode: 'default' };
  }

  async detect(): Promise<ProviderStatus> {
    this.bin = await locateBinary(
      'claude',
      this.getConfiguredPath(),
      'anthropic.claude-code-',
      'resources/native-binary/claude',
    );
    const version = this.bin ? await binaryVersion(this.bin) : undefined;
    this.version = version;
    return {
      id: 'claude', installed: !!this.bin, path: this.bin, version, available: true,
      installHint: 'Install the “Claude Code” extension for VS Code, then sign in once with /login.',
    };
  }

  capabilities(model?: ModelInfo): Capabilities {
    return {
      modes: model && model.supportsAutoMode === false ? CLAUDE_MODES.filter((m) => m.id !== 'auto') : CLAUDE_MODES,
      effort: model ? model.efforts.length > 0 : true,
      thinking: true,
      subagents: true,
      injectMidTurn: true,
      images: true,
      context: true,
      messageSubagent: false, // el SDK no permite escribir a un subagente concreto (verificado en 0.3.327)
      stopSubagent: true,
    };
  }

  start(opts: SessionOptions, handlers: SessionHandlers): Session {
    if (!this.bin) throw new Error('Claude Code was not found. Install the Claude Code extension or set its path in the settings.');
    const s = new ClaudeSession(this.bin, opts, handlers, this.loadQuery, this.learn(handlers), atLeast(this.version, SDK_CLAUDE_CODE));
    this.live.add(s);
    s.onDispose = () => this.live.delete(s);
    return s;
  }

  private get executable(): string {
    if (!this.bin) throw new Error('Claude Code was not found.');
    return this.bin;
  }

  async account(): Promise<AccountInfo> {
    const { stdout } = await exec(this.executable, ['auth', 'status', '--json'], { timeout: 8000, env: cleanEnv() })
      .catch((err) => {
        if (err.code === 1 && err.stdout) return { stdout: String(err.stdout) };
        throw err;
      });
    const status = JSON.parse(stdout) as { loggedIn?: boolean; email?: string };
    if (typeof status.loggedIn !== 'boolean') throw new Error('Claude Code did not report its sign-in status.');
    return { signedIn: status.loggedIn, email: status.loggedIn ? status.email : undefined };
  }

  async signOut(): Promise<void> {
    await exec(this.executable, ['auth', 'logout'], { timeout: 8000, env: cleanEnv() });
  }

  /** Cuotas: con una sesión abierta si la hay; si no, con un proceso corto que no envía ningún mensaje. */
  async quota(): Promise<QuotaInfo> {
    if (!this.bin) return { provider: 'claude', status: 'not-installed', windows: [] };
    for (const s of this.live) {
      const q = await s.quota().catch(() => null);
      if (q) return q;
    }
    const idle = new AsyncQueue<SDKUserMessage>();
    const query = await this.loadQuery();
    const q = query({ prompt: idle, options: { pathToClaudeCodeExecutable: this.bin, env: cleanEnv(), stderr: () => {} } });
    try {
      const res = await usageToQuota(q);
      if (res.status === 'no-data') {
        const acc = await this.account().catch(() => null);
        if (acc && !acc.signedIn) {
          return { provider: 'claude', status: 'signed-out', windows: [], message: 'Not signed in.', updatedAt: Date.now() };
        }
      }
      return res;
    } catch (err) {
      return { provider: 'claude', status: 'error', windows: [], message: String((err as Error).message ?? err) };
    } finally {
      idle.end();
      q.close();
    }
  }
}

function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  // Nunca usar API key: siempre la sesión de la suscripción.
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return env;
}

/** API experimental del SDK (verificada en 0.3.327). Si cambia, la cuota queda en "no data". */
async function usageToQuota(q: Query): Promise<QuotaInfo> {
  const u = await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
  if (!u.rate_limits_available || !u.rate_limits) {
    return {
      provider: 'claude',
      status: 'no-data',
      windows: [],
      plan: u.subscription_type ?? undefined,
      message: 'No rate limit data yet (updates after a Claude reply).',
      updatedAt: Date.now(),
    };
  }
  const windows: QuotaWindow[] = [];
  for (const [id, w] of Object.entries(u.rate_limits)) {
    if (!w || typeof w !== 'object' || !(id in WINDOW_LABELS)) continue;
    const win = w as { utilization?: number | null; resets_at?: string | null };
    if (win.utilization == null) continue;
    windows.push({
      id, label: WINDOW_LABELS[id], utilization: Math.round(win.utilization),
      resetsAt: win.resets_at ? Date.parse(win.resets_at) : undefined,
    });
  }
  return { provider: 'claude', status: windows.length ? 'ok' : 'no-data', windows, plan: u.subscription_type ?? undefined, updatedAt: Date.now() };
}

interface PendingPermission {
  resolve: (r: PermissionResult) => void;
  input: Record<string, unknown>;
  suggestions?: PermissionUpdate[];
}

export class ClaudeSession implements Session {
  private input = new AsyncQueue<SDKUserMessage>();
  private q?: Query;
  private ready: Promise<Query>;
  private settings: SessionSettings;
  private pending = new Map<string, PendingPermission>();
  private questions = new Map<string, (answers: Record<string, string> | null) => void>();
  /** Bloques en streaming del mensaje actual: índice → id del elemento. */
  private blocks = new Map<number, string>();
  private currentMsg = '';
  private streamedMsgs = new Set<string>();
  /** task_id → tool_use_id (las tarjetas se identifican por tool_use_id). */
  private taskToTool = new Map<string, string>();
  private bgTitles = new Map<string, string>();
  private interrupting = false;
  private quotaRejection?: string;
  private disposed = false;
  onDispose?: () => void;

  constructor(
    bin: string,
    opts: SessionOptions,
    private readonly h: SessionHandlers,
    loadQuery: () => Promise<QueryFn>,
    private readonly learn?: Learn,
    /** El Claude Code instalado lee los servidores MCP por stdin (no en la línea de comandos). */
    private readonly mcpByStdin = false,
  ) {
    this.settings = { ...opts.settings };
    this.ready = loadQuery().then((query) => {
      const q = query({ prompt: this.input, options: this.buildOptions(bin, opts) });
      this.q = q;
      if (this.disposed) {
        q.close();
        return q;
      }
      void this.loop(q);
      void this.loadModels(q);
      void Promise.resolve().then(() => q.supportedCommands()).then((c) => this.h.commands?.(c.map(toCommand)), () => {});
      return q;
    });
    this.ready.catch((err) => this.h.exit(String(err?.message ?? err)));
  }

  private buildOptions(bin: string, opts: SessionOptions): Options {
    const s = opts.settings;
    return {
      pathToClaudeCodeExecutable: bin,
      cwd: opts.cwd,
      env: cleanEnv(),
      resume: opts.resume,
      model: s.model && s.model !== 'default' ? s.model : undefined,
      effort: s.effort as Options['effort'],
      thinking: s.thinking ? { type: 'adaptive', display: 'summarized' } : { type: 'disabled' },
      // Fast mode y ultracode son ajustes de sesión (la extensión oficial los pone igual).
      settings: { fastMode: s.speed === 'fast', ultracode: s.ultracode },
      permissionMode: s.mode as PermissionMode,
      allowDangerouslySkipPermissions: true,
      disallowedTools: s.subagents ? undefined : ['Agent', 'Task', DELEGATE_TOOL],
      // Herramienta `delegate` de Agents Code (subagentes de otras IAs); llamarla no pide permiso,
      // la sesión hija tiene los mismos permisos que esta.
      mcpServers: opts.mcp ? { [MCP_SERVER_NAME]: { type: 'http', url: opts.mcp.url } } : undefined,
      // La URL lleva el token de la conversación: mejor por stdin que visible en `ps` (si la versión lo admite).
      mcpServersDelivery: opts.mcp ? (this.mcpByStdin ? 'initialize' : 'argv') : undefined,
      allowedTools: opts.mcp ? [DELEGATE_TOOL] : undefined,
      includePartialMessages: true,
      agentProgressSummaries: true,
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      settingSources: ['user', 'project', 'local'],
      canUseTool: this.canUseTool,
      stderr: () => {},
    };
  }

  private async loadModels(q: Query) {
    try {
      const raw = await q.supportedModels();
      const models: ModelInfo[] = raw.map((m) => ({
        id: m.value,
        name: m.displayName,
        description: m.description,
        efforts: m.supportedEffortLevels ?? [],
        supportsAutoMode: m.supportsAutoMode ?? false,
        speeds: m.supportsFastMode ? [{ id: 'fast', label: 'Fast', description: 'Faster output, uses more of your plan' }] : undefined,
        ultracode: m.supportsEffort === true,
        older: /^claude-.*-\d/.test(m.value) && !/^(default|opus|sonnet|haiku|fable)$/.test(m.value),
      }));
      this.learn?.models(models);
    } catch {
      /* sin lista de modelos: la UI muestra el actual */
    }
  }

  // ─────────────────────────── Envío ───────────────────────────

  send(msg: UserMessage, opts?: { now?: boolean }): void {
    if (!opts?.now) this.quotaRejection = undefined;
    const content: Record<string, unknown>[] = [];
    for (const img of msg.images) {
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: img.mediaType as 'image/png', data: img.data },
      });
    }
    if (msg.text) content.push({ type: 'text', text: msg.text });
    this.interrupting = false;
    this.input.push({
      type: 'user',
      message: { role: 'user', content } as unknown as SDKUserMessage['message'],
      parent_tool_use_id: null,
      priority: opts?.now ? 'now' : undefined,
    });
  }

  async interrupt(): Promise<void> {
    this.interrupting = true;
    // Los permisos pendientes se deniegan para que el turno pueda cerrarse.
    for (const [id, p] of this.pending) {
      p.resolve({ behavior: 'deny', message: 'Interrupted by the user', interrupt: true });
      this.h.event({ type: 'permission-resolved', id, decision: 'deny' });
    }
    this.pending.clear();
    for (const [id, r] of this.questions) {
      r(null);
      this.h.event({ type: 'question-answered', id, answers: null });
    }
    this.questions.clear();
    const q = await this.ready;
    await q.interrupt();
  }

  async applySettings(changed: Partial<SessionSettings>): Promise<void> {
    const q = await this.ready;
    const prev = this.settings;
    this.settings = { ...prev, ...changed };
    if (changed.model !== undefined && changed.model !== prev.model) {
      await q.setModel(changed.model === 'default' ? undefined : changed.model);
    }
    if (changed.mode !== undefined && changed.mode !== prev.mode) {
      await q.setPermissionMode(changed.mode as PermissionMode);
    }
    if (changed.effort !== undefined && changed.effort !== prev.effort) {
      // Un effortLevel sin la clave `ultracode` apaga ultracode: se envían juntas.
      await q.applyFlagSettings({ effortLevel: changed.effort as Options['effort'], ...(this.settings.ultracode ? { ultracode: true } : {}) });
    }
    if (changed.thinking !== undefined && changed.thinking !== prev.thinking) {
      // Única vía para cambiarlo en caliente (deprecada, pero vigente en 0.3.327).
      await q.setMaxThinkingTokens(changed.thinking ? null : 0, changed.thinking ? 'summarized' : undefined);
    }
    if (changed.subagents !== undefined && changed.subagents !== prev.subagents) {
      await q.applyFlagSettings({ permissions: changed.subagents ? null : { deny: ['Agent', 'Task', DELEGATE_TOOL] } });
    }
    if (changed.speed !== undefined && changed.speed !== prev.speed) {
      await q.applyFlagSettings({ fastMode: changed.speed === 'fast' });
    }
    if (changed.ultracode !== undefined && changed.ultracode !== prev.ultracode) {
      await q.applyFlagSettings({ ultracode: changed.ultracode });
    }
  }

  // ─────────────────────────── Permisos ───────────────────────────

  private canUseTool: CanUseTool = (toolName, input, opts) =>
    new Promise<PermissionResult>((resolve) => {
      const id = opts.toolUseID || randomUUID();
      const onAbort = () => {
        if (this.pending.delete(id)) this.h.event({ type: 'permission-resolved', id, decision: 'deny' });
        if (this.questions.delete(id)) this.h.event({ type: 'question-answered', id, answers: null });
        resolve({ behavior: 'deny', message: 'Cancelled' });
      };
      opts.signal.addEventListener('abort', onAbort, { once: true });

      if (toolName === 'AskUserQuestion') {
        const questions = ((input.questions ?? []) as Question[]).map((q) => ({
          question: q.question,
          header: q.header,
          multiSelect: !!q.multiSelect,
          options: (q.options ?? []).map((o) => ({ label: o.label, description: o.description })),
        }));
        this.questions.set(id, (answers) => {
          opts.signal.removeEventListener('abort', onAbort);
          resolve(
            answers
              ? { behavior: 'allow', updatedInput: { ...input, answers } }
              : { behavior: 'deny', message: 'The user did not answer the question.' },
          );
        });
        this.h.event({ type: 'question', id, questions });
        return;
      }

      this.pending.set(id, {
        input,
        suggestions: opts.suggestions,
        resolve: (r) => {
          opts.signal.removeEventListener('abort', onAbort);
          resolve(r);
        },
      });
      this.h.event({
        type: 'permission-request',
        id,
        tool: toolName,
        title: opts.title ?? opts.displayName ?? toolName,
        detail: opts.description ?? opts.decisionReason ?? '',
        input,
      });
    });

  answerPermission(id: string, decision: PermissionDecision): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    if (decision === 'deny') {
      p.resolve({ behavior: 'deny', message: 'The user denied this permission.', toolUseID: id, decisionClassification: 'user_reject' });
    } else {
      p.resolve({
        behavior: 'allow',
        updatedInput: p.input,
        updatedPermissions: decision === 'always' ? p.suggestions : undefined,
        toolUseID: id,
        decisionClassification: decision === 'always' ? 'user_permanent' : 'user_temporary',
      });
    }
    this.h.event({ type: 'permission-resolved', id, decision });
  }

  answerQuestion(id: string, answers: Record<string, string> | null): void {
    const r = this.questions.get(id);
    if (!r) return;
    this.questions.delete(id);
    r(answers);
    this.h.event({ type: 'question-answered', id, answers });
  }

  async stopSubagent(id: string): Promise<void> {
    const q = await this.ready;
    for (const [task, tool] of this.taskToTool) {
      if (tool === id || task === id) return q.stopTask(task);
    }
  }

  async stopTask(id: string): Promise<void> {
    const q = await this.ready;
    await q.stopTask(id);
  }

  async refreshContext(): Promise<void> {
    try {
      const q = await this.ready;
      if (this.disposed) return;
      const c = await q.getContextUsage({ detail: 'summary' });
      if (this.disposed) return;
      const total = c.rawMaxTokens || c.maxTokens;
      this.h.context({
        used: c.totalTokens,
        total,
        cacheReadTokens: c.apiUsage?.cache_read_input_tokens,
        // `percentage` viene redondeado a entero; con los tokens se obtiene el decimal ("2,5 %").
        percent: total > 0 ? (c.totalTokens / total) * 100 : c.percentage,
        breakdown: c.categories.map((x) => ({ name: x.name, tokens: x.tokens, kind: x.kind })),
      });
    } catch {
      /* sin datos de contexto */
    }
  }

  async quota(): Promise<QuotaInfo | null> {
    if (this.disposed) return null;
    const q = await this.ready;
    return usageToQuota(q);
  }

  async compact(): Promise<void> {
    this.send({ text: '/compact', images: [] });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onDispose?.();
    this.input.end();
    for (const p of this.pending.values()) p.resolve({ behavior: 'deny', message: 'Session closed' });
    this.pending.clear();
    this.q?.close();
  }

  // ─────────────────────────── Bucle de mensajes ───────────────────────────

  private async loop(q: Query) {
    try {
      for await (const m of q) {
        if (this.disposed) break;
        this.handle(m);
      }
      if (!this.disposed) this.h.exit(this.quotaRejection);
    } catch (err) {
      if (!this.disposed) this.h.exit(this.quotaRejection ?? String((err as Error)?.message ?? err));
    }
  }

  /** Público para poder probarlo con mensajes simulados. */
  handle(m: SDKMessage): void {
    switch (m.type) {
      case 'system':
        return this.handleSystem(m);

      case 'stream_event': {
        if (m.parent_tool_use_id) return;
        const ev = m.event;
        if (ev.type === 'message_start') {
          this.currentMsg = ev.message.id;
          this.streamedMsgs.add(ev.message.id);
          this.blocks.clear();
        } else if (ev.type === 'content_block_start') {
          const b = ev.content_block;
          if (b.type === 'text' || b.type === 'thinking') {
            this.blocks.set(ev.index, `${this.currentMsg}:${ev.index}`);
          } else if (b.type === 'tool_use') {
            this.blocks.set(ev.index, b.id);
            this.h.event({ type: 'tool-start', id: b.id, name: b.name, input: {} });
          }
        } else if (ev.type === 'content_block_delta') {
          const id = this.blocks.get(ev.index) ?? `${this.currentMsg}:${ev.index}`;
          if (ev.delta.type === 'text_delta') this.h.event({ type: 'text-delta', id, text: ev.delta.text });
          else if (ev.delta.type === 'thinking_delta') this.h.event({ type: 'thinking-delta', id, text: ev.delta.thinking });
        }
        return;
      }

      case 'assistant': {
        const parent = m.parent_tool_use_id;
        if (!parent && m.error === 'rate_limit') {
          this.quotaRejection ??= "You've hit your usage limit.";
        }
        const msg = m.message;
        const streamed = this.streamedMsgs.has(msg.id);
        msg.content.forEach((b, i) => {
          if (b.type === 'tool_use') {
            this.h.event({ type: 'tool-start', id: b.id, name: b.name, input: b.input, parent: parent ?? undefined });
          } else if (b.type === 'text' && b.text.trim()) {
            if (parent) this.h.event({ type: 'subagent-update', id: parent, line: firstLine(b.text) });
            else if (!streamed) this.h.event({ type: 'text-delta', id: `${msg.id}:f${i}`, text: b.text });
          }
        });
        return;
      }

      case 'user': {
        if (m.parent_tool_use_id) return;
        const content = m.message.content;
        if (typeof content === 'string') return;
        for (const b of content) {
          if (b.type === 'tool_result') {
            this.h.event({ type: 'tool-end', id: b.tool_use_id, output: resultText(b.content), isError: !!b.is_error });
          }
        }
        return;
      }

      case 'result': {
        const interrupted = this.interrupting;
        const quota = this.quotaRejection;
        this.interrupting = false;
        this.quotaRejection = undefined;
        if (interrupted) this.h.event({ type: 'turn-end', status: 'interrupted' });
        else if (quota) this.h.event({ type: 'turn-end', status: 'error', reason: 'quota', error: quota });
        else if (m.subtype === 'success' && !m.is_error) this.h.event({ type: 'turn-end', status: 'done' });
        else {
          const err = m.subtype === 'success' ? m.result : (m.errors?.join('\n') ?? m.subtype);
          this.h.event({ type: 'turn-end', status: 'error', error: err || 'Unknown error' });
        }
        void this.refreshContext();
        return;
      }

      case 'rate_limit_event': {
        const info = m.rate_limit_info as typeof m.rate_limit_info & {
          unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number }>;
        };
        // `unifiedWindows` (0-1) trae todas las ventanas; si no, solo la del evento.
        const raw = info.unifiedWindows ?? (info.rateLimitType ? { [info.rateLimitType]: { utilization: info.utilization, resetsAt: info.resetsAt } } : {});
        const windows: QuotaWindow[] = Object.entries(raw)
          .filter(([id]) => id in WINDOW_LABELS)
          .map(([id, w]) => ({
            id,
            label: WINDOW_LABELS[id],
            utilization: typeof w.utilization === 'number' ? Math.round(w.utilization <= 1 ? w.utilization * 100 : w.utilization) : null,
            resetsAt: w.resetsAt ? w.resetsAt * 1000 : undefined,
          }));
        if (windows.length) this.h.quota({ provider: 'claude', status: 'ok', windows, updatedAt: Date.now() });
        if (info.status === 'rejected') {
          const at = fmtReset(info.resetsAt ? info.resetsAt * 1000 : undefined);
          this.quotaRejection = `You've hit your usage limit.${at ? ` It resets at ${at}.` : ''}`;
        }
        return;
      }

      default:
        return;
    }
  }

  private handleSystem(m: Extract<SDKMessage, { type: 'system' }>) {
    switch (m.subtype) {
      case 'init':
        this.h.nativeId(m.session_id);
        if (m.apiKeySource !== 'none') {
          this.h.event({ type: 'notice', level: 'warn', text: `Claude is using a credential (${m.apiKeySource}) instead of your subscription session.` });
        }
        if (m.permissionMode && m.permissionMode !== this.settings.mode) {
          this.settings.mode = m.permissionMode;
          this.h.settingsChanged?.({ mode: m.permissionMode });
        }
        return;
      case 'task_started': {
        if (m.skip_transcript || m.ambient) return;
        if (m.task_type && m.task_type !== 'local_agent' && !m.subagent_type) return;
        const id = m.tool_use_id ?? m.task_id;
        this.taskToTool.set(m.task_id, id);
        this.h.event({ type: 'subagent-start', id, title: m.description, prompt: m.prompt ?? '', agentType: m.subagent_type });
        return;
      }
      case 'task_progress': {
        const id = this.taskToTool.get(m.task_id);
        if (!id) return;
        this.h.event({ type: 'subagent-update', id, summary: m.summary });
        return;
      }
      case 'task_notification': {
        const id = this.taskToTool.get(m.task_id);
        if (id) {
          this.h.event({ type: 'subagent-end', id, status: m.status, result: m.summary });
          return;
        }
        // Un comando o subagente en segundo plano: después, Claude abre un turno él solo para revisarlo.
        const title = this.bgTitles.get(m.task_id) ?? m.summary ?? 'Background task';
        this.h.event({ type: 'background-done', id: m.task_id, title, status: m.status });
        return;
      }
      case 'background_tasks_changed': {
        for (const t of m.tasks) this.bgTitles.set(t.task_id, t.description);
        this.h.event({ type: 'background-tasks', tasks: m.tasks.filter((t) => !this.taskToTool.has(t.task_id)).map((t) => ({ id: t.task_id, title: t.description })) });
        return;
      }
      case 'commands_changed':
        this.h.commands?.(m.commands.map(toCommand));
        return;
      case 'compact_boundary':
        this.h.event({ type: 'notice', level: 'info', text: 'Conversation compacted' });
        return;
      default:
        return;
    }
  }
}

const DELEGATE_TOOL = `mcp__${MCP_SERVER_NAME}__delegate`;
/** Claude Code incluido en el SDK (package.json → claudeCodeVersion): desde él admite `mcpServersDelivery: 'initialize'`. */
const SDK_CLAUDE_CODE = '2.1.327';

export function atLeast(version: string | undefined, min: string): boolean {
  const a = /(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
  if (!a) return false;
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const x = Number(a[i + 1]);
    if (x !== b[i]) return x > b[i];
  }
  return true;
}

function toCommand(c: { name: string; description?: string; argumentHint?: string }): SlashCommand {
  return { name: c.name, description: c.description, hint: c.argumentHint || undefined };
}

function firstLine(t: string): string {
  const l = t.trim().split('\n')[0];
  return l.length > 140 ? l.slice(0, 139) + '…' : l;
}

function resultText(c: unknown): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((b) => (b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : b?.type === 'image' ? '[image]' : ''))
      .join('\n');
  }
  return c == null ? '' : JSON.stringify(c);
}
