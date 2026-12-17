import { randomUUID } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  AccountInfo, Capabilities, FileDiff, ModeInfo, ModelInfo, PermissionDecision, ProviderStatus, Question, QuotaInfo,
  QuotaWindow, SessionSettings, UserMessage,
} from '../../shared/protocol';
import { MCP_SERVER_NAME } from '../../shared/protocol';
import { binaryVersion, locateBinary } from '../../util/detect';
import { JsonRpcClient, spawnTransport, type LineTransport } from '../../util/jsonrpc';
import { BaseAdapter, type Learn } from '../base';
import type { Session, SessionHandlers, SessionOptions } from '../types';
import type { InitializeParams } from './protocol/InitializeParams';
import type { AccountLoginCompletedNotification } from './protocol/v2/AccountLoginCompletedNotification';
import type { AccountRateLimitsUpdatedNotification } from './protocol/v2/AccountRateLimitsUpdatedNotification';
import type { AgentMessageDeltaNotification } from './protocol/v2/AgentMessageDeltaNotification';
import type { ApprovalsReviewer } from './protocol/v2/ApprovalsReviewer';
import type { AskForApproval } from './protocol/v2/AskForApproval';
import type { CommandExecutionApprovalDecision } from './protocol/v2/CommandExecutionApprovalDecision';
import type { CommandExecutionRequestApprovalParams } from './protocol/v2/CommandExecutionRequestApprovalParams';
import type { FileChangeRequestApprovalParams } from './protocol/v2/FileChangeRequestApprovalParams';
import type { GetAccountRateLimitsResponse } from './protocol/v2/GetAccountRateLimitsResponse';
import type { McpServerElicitationRequestParams } from './protocol/v2/McpServerElicitationRequestParams';
import type { GetAccountResponse } from './protocol/v2/GetAccountResponse';
import type { ItemCompletedNotification } from './protocol/v2/ItemCompletedNotification';
import type { ItemStartedNotification } from './protocol/v2/ItemStartedNotification';
import type { LoginAccountResponse } from './protocol/v2/LoginAccountResponse';
import type { ModelListResponse } from './protocol/v2/ModelListResponse';
import type { RateLimitSnapshot } from './protocol/v2/RateLimitSnapshot';
import type { ReasoningSummaryTextDeltaNotification } from './protocol/v2/ReasoningSummaryTextDeltaNotification';
import type { SandboxMode } from './protocol/v2/SandboxMode';
import type { SandboxPolicy } from './protocol/v2/SandboxPolicy';
import type { ThreadItem } from './protocol/v2/ThreadItem';
import type { ThreadResumeParams } from './protocol/v2/ThreadResumeParams';
import type { ThreadStartParams } from './protocol/v2/ThreadStartParams';
import type { ThreadStartResponse } from './protocol/v2/ThreadStartResponse';
import type { ThreadTokenUsageUpdatedNotification } from './protocol/v2/ThreadTokenUsageUpdatedNotification';
import type { ToolRequestUserInputParams } from './protocol/v2/ToolRequestUserInputParams';
import type { ToolRequestUserInputResponse } from './protocol/v2/ToolRequestUserInputResponse';
import type { TurnCompletedNotification } from './protocol/v2/TurnCompletedNotification';
import type { TurnStartParams } from './protocol/v2/TurnStartParams';
import type { TurnStartResponse } from './protocol/v2/TurnStartResponse';
import type { TurnStartedNotification } from './protocol/v2/TurnStartedNotification';
import type { UserInput } from './protocol/v2/UserInput';

/**
 * Los modos de la UI son los del desplegable de permisos de la extensión oficial de Codex
 * (combinaciones de política de aprobación, sandbox y revisor), más Plan (`collaborationMode`).
 */
export const CODEX_MODES: (ModeInfo & { approval: AskForApproval; sandbox: SandboxMode; reviewer: ApprovalsReviewer; plan?: boolean })[] = [
  { id: 'default', label: 'Ask for approval', description: 'Always ask before editing files outside the project or using the internet', kind: 'ask', approval: 'on-request', sandbox: 'workspace-write', reviewer: 'user' },
  { id: 'auto-review', label: 'Approve for me', description: 'Only ask for actions flagged as potentially unsafe', kind: 'auto', approval: 'on-request', sandbox: 'workspace-write', reviewer: 'auto_review' },
  { id: 'read-only', label: 'Read only', description: 'Read files; ask before any change', kind: 'readonly', approval: 'on-request', sandbox: 'read-only', reviewer: 'user' },
  { id: 'plan', label: 'Plan', description: 'Make a plan before changing anything', kind: 'plan', approval: 'on-request', sandbox: 'workspace-write', reviewer: 'user', plan: true },
  { id: 'full', label: 'Full access', description: 'Unrestricted access to the internet and any file on your computer', kind: 'bypass', approval: 'never', sandbox: 'danger-full-access', reviewer: 'user' },
];

export type TransportFactory = (bin: string, cwd: string) => LineTransport;

const defaultTransport: TransportFactory = (bin, cwd) => spawnTransport(bin, ['app-server'], { cwd, env: process.env });

function codexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

export class CodexAdapter extends BaseAdapter {
  readonly id = 'codex' as const;
  private bin?: string;

  constructor(
    private readonly getConfiguredPath: () => string | undefined,
    private readonly transport: TransportFactory = defaultTransport,
  ) {
    super();
    this.knownModes = CODEX_MODES.map(({ approval: _a, sandbox: _s, reviewer: _r, plan: _p, ...m }) => m);
  }

  defaults() {
    const def = this.knownModels.find((m) => m.id === 'default');
    return { model: 'default', effort: def?.defaultEffort ?? 'medium', mode: 'default' };
  }

  async detect(): Promise<ProviderStatus> {
    this.bin = await locateBinary('codex', this.getConfiguredPath(), 'openai.chatgpt-', 'bin/linux-x86_64/codex');
    const version = this.bin ? await binaryVersion(this.bin) : undefined;
    return {
      id: 'codex', installed: !!this.bin, path: this.bin, version, available: true,
      loggedIn: this.bin ? existsSync(path.join(codexHome(), 'auth.json')) : undefined,
      installHint: 'Install the “Codex – OpenAI’s coding agent” (ChatGPT) extension for VS Code.',
    };
  }

  capabilities(model?: ModelInfo): Capabilities {
    return {
      modes: this.knownModes,
      effort: model ? model.efforts.length > 0 : true,
      thinking: false,
      subagents: false,
      injectMidTurn: true, // turn/steer
      images: true,
      context: true,
      messageSubagent: false,
      stopSubagent: false,
    };
  }

  start(opts: SessionOptions, handlers: SessionHandlers): Session {
    if (!this.bin) throw new Error('Codex was not found. Install the ChatGPT/Codex extension or set its path in the settings.');
    return new CodexSession(this.transport(this.bin, opts.cwd), opts, handlers, this.learn(handlers));
  }

  /** Cuotas sin conversación abierta: un app-server corto que solo lee los límites. */
  async quota(): Promise<QuotaInfo> {
    if (!this.bin) return { provider: 'codex', status: 'not-installed', windows: [] };
    return this.withAccountRpc(readQuota);
  }

  private get executable(): string {
    if (!this.bin) throw new Error('Codex was not found.');
    return this.bin;
  }

  private async withAccountRpc<T>(request: (rpc: JsonRpcClient) => Promise<T>): Promise<T> {
    const rpc = new JsonRpcClient(this.transport(this.executable, os.homedir()));
    try {
      await initialize(rpc);
      return await request(rpc);
    } finally {
      rpc.close();
    }
  }

  async account(): Promise<AccountInfo> {
    const { account } = await this.withAccountRpc((rpc) => rpc.request<GetAccountResponse>('account/read', {}));
    return { signedIn: !!account, email: account?.type === 'chatgpt' ? account.email ?? undefined : undefined };
  }

  async signIn(runInTerminal: (bin: string, args: string[]) => Promise<void>): Promise<void> {
    await runInTerminal(this.executable, ['login']);
  }

  async signOut(): Promise<void> {
    await this.withAccountRpc((rpc) => rpc.request('account/logout', {}));
  }
}

async function initialize(rpc: JsonRpcClient) {
  // experimentalApi: necesario para el modo Plan (lo activa también la extensión oficial).
  const params: InitializeParams = { clientInfo: { name: 'agents-code', title: 'Agents Code', version: '0.3.0' }, capabilities: { experimentalApi: true, requestAttestation: false } };
  await rpc.request('initialize', params);
  rpc.notify('initialized');
}

async function readQuota(rpc: JsonRpcClient): Promise<QuotaInfo> {
  try {
    const r = await rpc.request<GetAccountRateLimitsResponse>('account/rateLimits/read', {});
    return snapshotToQuota(r.rateLimits);
  } catch (err) {
    const msg = String((err as Error).message ?? err);
    if (/auth/i.test(msg)) return { provider: 'codex', status: 'signed-out', windows: [], message: 'Sign in to ChatGPT to see your limits.' };
    return { provider: 'codex', status: 'error', windows: [], message: msg };
  }
}

export function snapshotToQuota(s: RateLimitSnapshot): QuotaInfo {
  const windows: QuotaWindow[] = [];
  const add = (id: string, w: RateLimitSnapshot['primary']) => {
    if (!w) return;
    const mins = w.windowDurationMins ?? 0;
    const label = mins === 300 ? '5-hour' : mins === 10080 ? 'Weekly' : mins ? (mins % 1440 === 0 ? `${mins / 1440}-day` : `${Math.round(mins / 60)}-hour`) : id;
    // resetsAt llega en segundos (si viniera en ms, ya es > 1e12).
    const resetsAt = w.resetsAt ? (w.resetsAt < 1e12 ? w.resetsAt * 1000 : w.resetsAt) : undefined;
    windows.push({ id, label, utilization: Math.round(w.usedPercent), resetsAt });
  };
  add('primary', s.primary);
  add('secondary', s.secondary);
  return { provider: 'codex', status: windows.length ? 'ok' : 'no-data', windows, plan: s.planType ?? undefined, updatedAt: Date.now() };
}

type Pending =
  | { kind: 'command' | 'file'; resolve: (d: CommandExecutionApprovalDecision) => void }
  | { kind: 'question'; questions: ToolRequestUserInputParams['questions']; resolve: (r: ToolRequestUserInputResponse) => void };

export class CodexSession implements Session {
  private rpc: JsonRpcClient;
  private ready: Promise<void>;
  private settings: SessionSettings;
  private threadId?: string;
  /** Modelo real del hilo (cuando el elegido es "default"). */
  private resolvedModel?: string;
  private threadReady?: Promise<string>;
  private turnId?: string;
  private pending = new Map<string, Pending>();
  /** Elementos vistos (para los diffs de las aprobaciones de archivos). */
  private items = new Map<string, ThreadItem>();
  private streamed = new Set<string>();
  private lastSummaryIndex = new Map<string, number>();
  private tmpFiles: string[] = [];
  private disposed = false;

  constructor(
    transport: LineTransport,
    private readonly opts: SessionOptions,
    private readonly h: SessionHandlers,
    private readonly learn?: Learn,
  ) {
    this.settings = { ...opts.settings };
    this.rpc = new JsonRpcClient(transport, (err) => {
      if (!this.disposed) this.h.exit(err);
    });
    this.wire();
    this.ready = this.boot();
    this.ready.catch((err) => this.h.exit(String(err?.message ?? err)));
  }

  private async boot() {
    await initialize(this.rpc);
    const [account] = await Promise.all([
      this.rpc.request<GetAccountResponse>('account/read', {}).catch(() => null),
      this.loadModels(),
    ]);
    if (account && !account.account && account.requiresOpenaiAuth) {
      this.h.authChanged?.(false);
      this.h.event({ type: 'notice', level: 'warn', text: 'Codex is not signed in to ChatGPT.', action: 'login' });
    }
  }

  private async loadModels() {
    try {
      const r = await this.rpc.request<ModelListResponse>('model/list', {});
      const models: ModelInfo[] = r.data
        .filter((m) => !m.hidden)
        .map((m) => ({
          id: m.model,
          name: m.displayName,
          description: m.description,
          efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
          defaultEffort: m.defaultReasoningEffort,
          speeds: speedsOf(m),
        }));
      const def = r.data.find((m) => m.isDefault);
      if (def) {
        models.unshift({
          id: 'default', name: 'Default', description: def.displayName,
          efforts: def.supportedReasoningEfforts.map((e) => e.reasoningEffort), defaultEffort: def.defaultReasoningEffort,
          speeds: speedsOf(def),
        });
      }
      this.learn?.models(models);
    } catch {
      /* sin modelos: la UI muestra el actual */
    }
  }

  private mode() {
    return CODEX_MODES.find((m) => m.id === this.settings.mode) ?? CODEX_MODES[0];
  }

  private sandboxPolicy(mode: SandboxMode): SandboxPolicy {
    if (mode === 'read-only') return { type: 'readOnly', networkAccess: false };
    if (mode === 'danger-full-access') return { type: 'dangerFullAccess' };
    return { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
  }

  /** El hilo se crea con el primer mensaje, para no dejar hilos vacíos en el historial de Codex. */
  private thread(restoreUsage = false): Promise<string> {
    this.threadReady ??= (async () => {
      await this.ready;
      const m = this.mode();
      const model = this.settings.model !== 'default' ? this.settings.model : undefined;
      let r: ThreadStartResponse;
      if (this.opts.resume) {
        const p: ThreadResumeParams = { threadId: this.opts.resume, cwd: this.opts.cwd, approvalPolicy: m.approval, sandbox: m.sandbox, model, excludeTurns: !restoreUsage, config: this.mcpConfig() };
        r = await this.rpc.request<ThreadStartResponse>('thread/resume', p);
      } else {
        const p: ThreadStartParams = { cwd: this.opts.cwd, approvalPolicy: m.approval, sandbox: m.sandbox, model, config: this.mcpConfig() };
        r = await this.rpc.request<ThreadStartResponse>('thread/start', p);
      }
      this.threadId = r.thread.id;
      this.resolvedModel = r.model;
      this.h.nativeId(r.thread.id);
      return r.thread.id;
    })();
    this.threadReady.catch(() => (this.threadReady = undefined));
    return this.threadReady;
  }

  /** Servidor MCP de Agents Code (herramienta `delegate`), como en `[mcp_servers]` de config.toml. */
  private mcpConfig(): ThreadStartParams['config'] {
    if (!this.opts.mcp) return undefined;
    return {
      [`mcp_servers.${MCP_SERVER_NAME}`]: {
        url: this.opts.mcp.url,
        // Una delegación en primer plano espera a que acabe el subagente (por defecto, 60 s).
        tool_timeout_sec: 24 * 3600,
        startup_timeout_sec: 20,
      },
    };
  }

  private async input(msg: UserMessage): Promise<UserInput[]> {
    const out: UserInput[] = [];
    for (const img of msg.images) {
      const ext = img.mediaType.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png';
      const file = path.join(os.tmpdir(), `agents-code-${randomUUID()}.${ext}`);
      await fs.writeFile(file, Buffer.from(img.data, 'base64'));
      this.tmpFiles.push(file);
      out.push({ type: 'localImage', path: file });
    }
    if (msg.text) out.push({ type: 'text', text: msg.text, text_elements: [] });
    return out;
  }

  send(msg: UserMessage, opts?: { now?: boolean }): void {
    void (async () => {
      try {
        const threadId = await this.thread();
        const input = await this.input(msg);
        if (opts?.now && this.turnId) {
          await this.rpc.request('turn/steer', { threadId, input, expectedTurnId: this.turnId });
          return;
        }
        const m = this.mode();
        const model = this.settings.model !== 'default' ? this.settings.model : this.resolvedModel;
        const p: TurnStartParams = {
          threadId,
          input,
          cwd: this.opts.cwd,
          approvalPolicy: m.approval,
          approvalsReviewer: m.reviewer,
          sandboxPolicy: this.sandboxPolicy(m.sandbox),
          model: this.settings.model !== 'default' ? this.settings.model : undefined,
          effort: this.settings.effort || undefined,
          summary: 'auto',
          // "default" = velocidad estándar (así se desactiva Fast).
          serviceTier: this.settings.speed || 'default',
          // Plan es un modo de colaboración; null en developer_instructions = las instrucciones de Codex.
          collaborationMode: m.plan && model
            ? { mode: 'plan', settings: { model, reasoning_effort: this.settings.effort || null, developer_instructions: null } }
            : { mode: 'default', settings: { model: model ?? '', reasoning_effort: this.settings.effort || null, developer_instructions: null } },
        };
        if (!model) delete p.collaborationMode;
        const r = await this.rpc.request<TurnStartResponse>('turn/start', p);
        this.turnId = r.turn.id;
      } catch (err) {
        this.h.event({ type: 'turn-end', status: 'error', error: String((err as Error).message ?? err) });
      }
    })();
  }

  async interrupt(): Promise<void> {
    for (const [id, p] of this.pending) {
      if (p.kind === 'question') {
        p.resolve({ answers: {} });
        this.h.event({ type: 'question-answered', id, answers: null });
      } else {
        p.resolve('cancel');
        this.h.event({ type: 'permission-resolved', id, decision: 'deny' });
      }
    }
    this.pending.clear();
    if (this.threadId && this.turnId) {
      await this.rpc.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId });
    }
  }

  async applySettings(changed: Partial<SessionSettings>): Promise<void> {
    // Modelo, effort y modo viajan en cada turn/start: se aplican en el siguiente turno.
    this.settings = { ...this.settings, ...changed };
  }

  answerPermission(id: string, decision: PermissionDecision): void {
    const p = this.pending.get(id);
    if (!p || p.kind === 'question') return;
    this.pending.delete(id);
    p.resolve(decision === 'allow' ? 'accept' : decision === 'always' ? 'acceptForSession' : 'decline');
    this.h.event({ type: 'permission-resolved', id, decision });
  }

  answerQuestion(id: string, answers: Record<string, string> | null): void {
    const p = this.pending.get(id);
    if (!p || p.kind !== 'question') return;
    this.pending.delete(id);
    const out: ToolRequestUserInputResponse = { answers: {} };
    if (answers) {
      for (const q of p.questions) {
        const a = answers[q.question];
        if (a) out.answers[q.id] = { answers: a.split(', ').filter(Boolean) };
      }
    }
    p.resolve(out);
    this.h.event({ type: 'question-answered', id, answers });
  }

  async refreshContext(): Promise<void> {
    // Al incluir los turnos al retomar, el servidor puede reenviar thread/tokenUsage/updated.
    if (this.opts.resume) await this.thread(true);
  }

  async quota(): Promise<QuotaInfo | null> {
    await this.ready;
    return readQuota(this.rpc);
  }

  async login(): Promise<void> {
    await this.ready;
    const r = await this.rpc.request<LoginAccountResponse>('account/login/start', { type: 'chatgpt' });
    if (r.type === 'chatgpt') {
      this.h.openUrl?.(r.authUrl);
      this.h.event({ type: 'notice', level: 'info', text: 'Finish signing in to ChatGPT in your browser…' });
    }
  }

  async compact(): Promise<void> {
    const threadId = this.threadId;
    if (threadId) await this.rpc.request('thread/compact/start', { threadId });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const p of this.pending.values()) {
      if (p.kind === 'question') p.resolve({ answers: {} });
      else p.resolve('cancel');
    }
    this.pending.clear();
    this.rpc.close();
    for (const f of this.tmpFiles) void fs.rm(f, { force: true });
  }

  // ─────────────────────────── Notificaciones del servidor ───────────────────────────

  private wire() {
    const r = this.rpc;
    r.on('turn/started', (p) => {
      this.turnId = (p as TurnStartedNotification).turn.id;
    });
    r.on('item/agentMessage/delta', (p) => {
      const n = p as AgentMessageDeltaNotification;
      this.streamed.add(n.itemId);
      this.h.event({ type: 'text-delta', id: n.itemId, text: n.delta });
    });
    r.on('item/plan/delta', (p) => {
      const n = p as { itemId: string; delta: string };
      this.streamed.add(n.itemId);
      this.h.event({ type: 'text-delta', id: n.itemId, text: n.delta });
    });
    r.on('item/reasoning/summaryTextDelta', (p) => {
      const n = p as ReasoningSummaryTextDeltaNotification;
      const last = this.lastSummaryIndex.get(n.itemId);
      const sep = last !== undefined && last !== n.summaryIndex ? '\n\n' : '';
      this.lastSummaryIndex.set(n.itemId, n.summaryIndex);
      this.h.event({ type: 'thinking-delta', id: n.itemId, text: sep + n.delta });
    });
    r.on('item/started', (p) => this.itemStarted((p as ItemStartedNotification).item));
    r.on('item/completed', (p) => this.itemCompleted((p as ItemCompletedNotification).item));
    r.on('turn/completed', (p) => {
      const t = (p as TurnCompletedNotification).turn;
      this.turnId = undefined;
      if (t.status === 'interrupted') this.h.event({ type: 'turn-end', status: 'interrupted' });
      else if (t.status === 'failed') {
        const code = t.error?.codexErrorInfo;
        const reason = code === 'usageLimitExceeded' || code === 'rateLimitExceeded' ? 'quota' : undefined;
        this.h.event({ type: 'turn-end', status: 'error', error: t.error?.message ?? 'The turn failed', ...(reason && { reason }) });
      }
      else this.h.event({ type: 'turn-end', status: 'done' });
    });
    r.on('thread/tokenUsage/updated', (p) => {
      const { threadId, tokenUsage } = p as ThreadTokenUsageUpdatedNotification;
      const ownThread = this.threadId ?? this.opts.resume;
      if (ownThread && threadId !== ownThread) return;
      const total = tokenUsage.modelContextWindow ?? 0;
      const last = tokenUsage.last;
      const used = last.totalTokens;
      if (!total) return;
      const fresh = Math.max(0, last.inputTokens - last.cachedInputTokens);
      this.h.context({
        used,
        total,
        percent: (used / total) * 100,
        breakdown: [
          { name: 'Cached input (last request)', tokens: last.cachedInputTokens, kind: 'used' },
          { name: 'New input', tokens: fresh, kind: 'used' },
          { name: 'Output', tokens: Math.max(0, last.outputTokens - last.reasoningOutputTokens), kind: 'used' },
          { name: 'Reasoning', tokens: last.reasoningOutputTokens, kind: 'used' },
          { name: 'Free space', tokens: Math.max(0, total - used), kind: 'free' },
        ],
      });
    });
    r.on('account/rateLimits/updated', (p) => this.h.quota(snapshotToQuota((p as AccountRateLimitsUpdatedNotification).rateLimits)));
    r.on('account/login/completed', (p) => {
      const n = p as AccountLoginCompletedNotification;
      this.h.authChanged?.(n.success);
      this.h.event(
        n.success
          ? { type: 'notice', level: 'info', text: 'Signed in to ChatGPT.' }
          : { type: 'notice', level: 'error', text: `Sign-in failed${n.error ? `: ${n.error}` : '.'}`, action: 'login' },
      );
      if (n.success) void this.loadModels();
    });
    r.on('thread/compacted', () => this.h.event({ type: 'notice', level: 'info', text: 'Conversation compacted' }));
    r.onAny(() => {});

    // Peticiones del servidor
    r.handle('item/commandExecution/requestApproval', (p) => {
      const a = p as CommandExecutionRequestApprovalParams;
      const id = a.approvalId ?? `${a.itemId}:approval`;
      return new Promise<{ decision: CommandExecutionApprovalDecision }>((resolve) => {
        this.pending.set(id, { kind: 'command', resolve: (decision) => resolve({ decision }) });
        this.h.event({
          type: 'permission-request', id, tool: 'Bash',
          title: a.command ? `Run ${a.command.length > 80 ? a.command.slice(0, 79) + '…' : a.command}` : 'Run a command',
          detail: a.reason ?? '', input: { command: a.command ?? '', cwd: a.cwd },
        });
      });
    });
    r.handle('item/fileChange/requestApproval', (p) => {
      const a = p as FileChangeRequestApprovalParams;
      const id = `${a.itemId}:approval`;
      const item = this.items.get(a.itemId);
      const diffs = item?.type === 'fileChange' ? changesToDiffs(item.changes) : [];
      return new Promise<{ decision: CommandExecutionApprovalDecision }>((resolve) => {
        this.pending.set(id, { kind: 'file', resolve: (decision) => resolve({ decision }) });
        this.h.event({
          type: 'permission-request', id, tool: 'Patch',
          title: diffs.length === 1 ? `Edit ${diffs[0].path}` : `Edit ${diffs.length || 'some'} files`,
          detail: a.reason ?? '', input: { files: diffs.map((d) => d.path) }, diffs,
        });
      });
    });
    r.handle('item/tool/requestUserInput', (p) => {
      const a = p as ToolRequestUserInputParams;
      const id = `${a.itemId}:input`;
      const questions: Question[] = a.questions.map((q) => ({
        id: q.id, question: q.question, header: q.header, multiSelect: false,
        options: (q.options ?? []).map((o) => ({ label: o.label, description: o.description })),
      }));
      return new Promise<ToolRequestUserInputResponse>((resolve) => {
        this.pending.set(id, { kind: 'question', questions: a.questions, resolve });
        this.h.event({ type: 'question', id, questions });
      });
    });
    r.handle('mcpServer/elicitation/request', (p) => {
      const a = p as McpServerElicitationRequestParams;
      // La aprobación de `delegate` (nuestro servidor) no se pregunta: la sesión hija ya pide sus permisos.
      if (a.serverName === MCP_SERVER_NAME) return { action: 'accept', content: {}, _meta: null };
      // Otros servidores: si es una simple aprobación (formulario sin campos), como permiso en el panel.
      const schema = a.mode === 'form' ? (a.requestedSchema as { properties?: Record<string, unknown> } | undefined) : undefined;
      if (a.mode !== 'form' || Object.keys(schema?.properties ?? {}).length) return { action: 'decline', content: null, _meta: null };
      const id = `elicit:${randomUUID()}`;
      return new Promise<{ action: 'accept' | 'decline'; content: unknown; _meta: null }>((resolve) => {
        this.pending.set(id, { kind: 'command', resolve: (d) => resolve(d === 'decline' || d === 'cancel' ? { action: 'decline', content: null, _meta: null } : { action: 'accept', content: {}, _meta: null }) });
        this.h.event({ type: 'permission-request', id, tool: `mcp__${a.serverName}`, title: a.message || `Allow ${a.serverName}?`, detail: a.serverName, input: {} });
      });
    });
  }

  private itemStarted(item: ThreadItem) {
    this.items.set(item.id, item);
    switch (item.type) {
      case 'commandExecution':
        this.h.event({ type: 'tool-start', id: item.id, name: 'Bash', input: { command: item.command, cwd: item.cwd }, kind: 'execute' });
        return;
      case 'fileChange': {
        const diffs = changesToDiffs(item.changes);
        this.h.event({ type: 'tool-start', id: item.id, name: 'Patch', input: { files: diffs.map((d) => d.path) }, kind: 'edit', diffs });
        return;
      }
      case 'mcpToolCall':
        this.h.event({ type: 'tool-start', id: item.id, name: `mcp__${item.server}__${item.tool}`, input: item.arguments });
        return;
      case 'webSearch':
        this.h.event({ type: 'tool-start', id: item.id, name: 'WebSearch', input: { query: (item as { query?: string }).query ?? '' }, kind: 'fetch' });
        return;
      case 'collabAgentToolCall':
        if (item.tool === 'spawnAgent') {
          this.h.event({ type: 'subagent-start', id: item.id, title: firstLine(item.prompt ?? 'Subagent'), prompt: item.prompt ?? '', agentType: item.model ?? undefined });
        } else {
          this.h.event({ type: 'tool-start', id: item.id, name: 'Agent', input: {}, title: `Agents · ${item.tool}` });
        }
        return;
      case 'contextCompaction':
        this.h.event({ type: 'notice', level: 'info', text: 'Compacting conversation…' });
        return;
      default:
        return;
    }
  }

  private itemCompleted(item: ThreadItem) {
    this.items.set(item.id, item);
    switch (item.type) {
      case 'agentMessage':
      case 'plan':
        if (!this.streamed.has(item.id) && item.text) this.h.event({ type: 'text-delta', id: item.id, text: item.text });
        if (item.type === 'plan') {
          this.h.event({ type: 'notice', level: 'info', text: 'Plan ready.', action: 'implement-plan' });
        }
        return;
      case 'reasoning':
        if (!this.lastSummaryIndex.has(item.id) && item.summary.length) {
          this.h.event({ type: 'thinking-delta', id: item.id, text: item.summary.join('\n\n') });
        }
        return;
      case 'commandExecution':
        this.h.event({
          type: 'tool-end', id: item.id, output: item.aggregatedOutput ?? '',
          isError: item.status === 'failed' || item.status === 'declined' || (item.exitCode ?? 0) !== 0,
        });
        return;
      case 'fileChange':
        this.h.event({ type: 'tool-end', id: item.id, output: '', isError: item.status === 'failed' || item.status === 'declined', diffs: changesToDiffs(item.changes) });
        return;
      case 'mcpToolCall':
        this.h.event({
          type: 'tool-end', id: item.id, isError: item.status === 'failed',
          output: item.error?.message ?? (item.result?.content ?? []).map((c) => (c && typeof c === 'object' && 'text' in c ? String(c.text) : '')).join('\n'),
        });
        return;
      case 'webSearch':
        this.h.event({ type: 'tool-end', id: item.id, output: '', isError: false });
        return;
      case 'collabAgentToolCall':
        if (item.tool === 'spawnAgent') {
          const status = item.status === 'completed' ? 'completed' : item.status === 'interrupted' ? 'stopped' : 'failed';
          const msgs = Object.values(item.agentsStates ?? {}).map((s) => s?.message).filter(Boolean).join('\n\n');
          this.h.event({ type: 'subagent-end', id: item.id, status, result: msgs });
        } else {
          this.h.event({ type: 'tool-end', id: item.id, output: '', isError: item.status === 'failed' });
        }
        return;
      default:
        return;
    }
  }
}

function speedsOf(m: { serviceTiers: { id: string; name: string; description: string }[] }) {
  const s = m.serviceTiers.map((t) => ({ id: t.id, label: t.name, description: t.description }));
  return s.length ? s : undefined;
}

function changesToDiffs(changes: { path: string; diff: string }[]): FileDiff[] {
  return changes.map((c) => ({ path: c.path, unified: c.diff }));
}

function firstLine(t: string): string {
  const l = t.trim().split('\n')[0];
  return l.length > 80 ? l.slice(0, 79) + '…' : l;
}
