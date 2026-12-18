import { spawn } from 'node:child_process';
import * as os from 'node:os';
import { Readable, Writable } from 'node:stream';
import {
  client, methods, ndJsonStream, type ClientConnection, type ContentBlock, type RequestPermissionRequest,
  type RequestPermissionResponse, type SessionConfigOption, type SessionNotification, type Stream,
  type ToolCallContent,
} from '@agentclientprotocol/sdk';
import type {
  AccountInfo, Capabilities, FileDiff, ModeInfo, PermissionDecision, ProviderId, ProviderStatus, Question, QuotaInfo,
  SessionSettings, UserMessage,
} from '../shared/protocol';
import { guessModeKind, MCP_SERVER_NAME, PROVIDER_NAMES } from '../shared/protocol';
import { binaryVersion, locateBinary } from '../util/detect';
import { agyPort, agyQuota, agyUserStatus, type VibeAccount, vibeAccountToQuota } from './acp-quota';
import { BaseAdapter, type Learn } from './base';
import type { Session, SessionHandlers, SessionOptions } from './types';

/** Cómo encontrar y lanzar cada herramienta que habla ACP. */
export interface AcpAgentSpec {
  id: ProviderId;
  name: string;
  /** Nombre del ejecutable en el PATH / ~/.local/bin. */
  bin: string;
  args: string[];
  /** Binario dentro de una extensión de VS Code (opcional). */
  extension?: { prefix: string; rel: string };
  installHint: string;
  loginHint: string;
  /** Sin binario no se ejecuta `--version` (algunos ACP no lo tienen). */
  versionArgs?: boolean;
  /** Flags de arranque para un modo "sin permisos" que el agente no publica por ACP. */
  bypassArgs?: string[];
  /** Cómo leer la cuota de la cuenta (ACP no lo trae): ver `acp-quota.ts`. */
  quota?: 'agy' | 'vibe';
}

/** Silencio tras el que se da por terminado un turno que abrió el agente por su cuenta. */
export const AUTO_TURN_QUIET_MS = 6000;

/** Id del modo "sin permisos" que se añade cuando el agente solo lo ofrece como flag de arranque. */
export const BYPASS_MODE = '__bypass';

export const AGY_SPEC: AcpAgentSpec = {
  id: 'agy',
  name: PROVIDER_NAMES.agy,
  bin: 'agy',
  args: ['acp'],
  bypassArgs: ['--dangerously-skip-permissions'],
  quota: 'agy',
  installHint: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
  loginHint: 'Run `agy` once in a terminal (or `agy acp --login`) to sign in with your Google account.',
  versionArgs: true,
};

export const VIBE_SPEC: AcpAgentSpec = {
  id: 'vibe',
  name: 'Mistral',
  bin: 'vibe-acp',
  args: [],
  extension: { prefix: 'mistralai.mistral-vibe-code-', rel: 'bin/vibe-acp' },
  quota: 'vibe',
  installHint: 'Install the “Mistral Vibe” extension for VS Code.',
  loginHint: 'Sign in through Mistral AI Studio.',
};

export const OPENCODE_SPEC: AcpAgentSpec = {
  id: 'opencode',
  name: PROVIDER_NAMES.opencode,
  bin: 'opencode',
  args: ['acp'],
  installHint: 'curl -fsSL https://opencode.ai/v2/install | bash',
  loginHint: 'Run `opencode auth login` in a terminal to connect your provider.',
  versionArgs: true,
};

export const GEMINI_CLI_SPEC: AcpAgentSpec = {
  id: 'geminicli',
  name: PROVIDER_NAMES.geminicli,
  bin: 'gemini',
  args: ['--experimental-acp'],
  bypassArgs: ['--yolo'],
  installHint: 'npm install -g @google/gemini-cli',
  loginHint: 'Run `gemini` once in a terminal to sign in with your Google account.',
  versionArgs: true,
};

export const QWEN_SPEC: AcpAgentSpec = {
  id: 'qwen',
  name: PROVIDER_NAMES.qwen,
  bin: 'qwen',
  args: ['--acp'],
  bypassArgs: ['--yolo'],
  installHint: 'npm install -g @qwen-code/qwen-code',
  loginHint: 'Run `qwen` once in a terminal to sign in with your Qwen account.',
  versionArgs: true,
};

export type StreamFactory = (
  bin: string,
  args: string[],
  cwd: string,
  env?: Record<string, string>,
) => { stream: Stream; kill(): void; onExit(fn: (err?: string) => void): void; pid?: number };

const defaultStream: StreamFactory = (bin, args, cwd, env) => {
  const p = spawn(bin, args, { cwd, env: env ? { ...process.env, ...env } : process.env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  p.stderr.on('data', (d) => (stderr = (stderr + String(d)).slice(-4000)));
  const exits: ((e?: string) => void)[] = [];
  p.on('exit', (code, sig) => {
    const err = code === 0 || sig === 'SIGTERM' ? undefined : `${bin} exited (${code ?? sig}). ${stderr.trim().split('\n').slice(-3).join(' ')}`;
    for (const f of exits) f(err);
  });
  p.on('error', (e) => exits.forEach((f) => f(e.message)));
  return {
    stream: ndJsonStream(Writable.toWeb(p.stdin) as WritableStream<Uint8Array>, Readable.toWeb(p.stdout) as ReadableStream<Uint8Array>),
    kill: () => p.kill('SIGTERM'),
    pid: p.pid,
    onExit: (fn) => exits.push(fn),
  };
};

export class AcpAdapter extends BaseAdapter {
  readonly id: ProviderId;
  readonly account?: () => Promise<AccountInfo>;
  readonly signIn?: () => Promise<void>;
  readonly signOut?: () => Promise<void>;
  private bin?: string;
  private live = new Set<AcpSession>();

  constructor(
    readonly spec: AcpAgentSpec,
    private readonly getConfiguredPath: () => string | undefined,
    private readonly streams: StreamFactory = defaultStream,
    private readonly getEnv?: () => Record<string, string> | undefined,
  ) {
    super();
    this.id = spec.id;
    if (spec.quota === 'vibe') {
      this.signIn = () => this.withAccountProcess(async (conn) => {
        await conn.agent.request(methods.agent.authenticate, { methodId: 'browser-auth' });
      });
    }
    if (spec.quota === 'agy' || spec.quota === 'vibe') {
      this.account = () => this.readAccount();
      this.signOut = () => this.performSignOut();
    }
  }

  defaults() {
    return { model: 'default', effort: this.knownEfforts.includes('medium') ? 'medium' : (this.knownEfforts[0] ?? ''), mode: '' };
  }

  async detect(): Promise<ProviderStatus> {
    this.bin = await locateBinary(this.spec.bin, this.getConfiguredPath(), this.spec.extension?.prefix, this.spec.extension?.rel);
    let version: string | undefined;
    if (this.bin && this.spec.versionArgs) version = await binaryVersion(this.bin);
    else if (this.bin && this.spec.extension) version = /-(\d+\.\d+\.\d+)/.exec(this.bin)?.[1];
    return { id: this.id, installed: !!this.bin, path: this.bin, version, available: true, installHint: this.spec.installHint };
  }

  /** Los modos del agente más, si existe, el de arranque sin permisos. */
  modes(): ModeInfo[] {
    if (!this.spec.bypassArgs || !this.knownModes.length) return this.knownModes;
    return [...this.knownModes, { id: BYPASS_MODE, label: 'No permissions', description: 'Restart without any permission checks', kind: 'bypass' }];
  }

  restartFor(prev: SessionSettings, next: SessionSettings): boolean {
    return !!this.spec.bypassArgs && (prev.mode === BYPASS_MODE) !== (next.mode === BYPASS_MODE);
  }

  capabilities(): Capabilities {
    return {
      modes: this.modes(),
      effort: this.knownEfforts.length > 0,
      efforts: this.knownEfforts,
      thinking: false,
      // Sin subagentes propios por ACP, pero sí la herramienta `delegate` de Agents Code.
      subagents: true,
      injectMidTurn: false,
      images: true,
      context: true,
      messageSubagent: false,
      stopSubagent: false,
    };
  }

  start(opts: SessionOptions, handlers: SessionHandlers): Session {
    if (!this.bin) throw new Error(`${this.spec.name} was not found. ${this.spec.installHint}`);
    const bypass = opts.settings.mode === BYPASS_MODE ? this.spec.bypassArgs : undefined;
    const s = this.spawnProcess(opts.cwd, bypass);
    const session = new AcpSession(s, this.spec, opts, handlers, this.learn(handlers));
    this.live.add(session);
    session.onDispose = () => this.live.delete(session);
    return session;
  }

  private spawnProcess(cwd: string, extraArgs: string[] = []) {
    return this.streams(this.bin!, [...this.spec.args, ...extraArgs], cwd, this.getEnv?.());
  }

  private async withAccountProcess<T>(fn: (conn: ClientConnection, pid?: number) => Promise<T>): Promise<T> {
    if (!this.bin) throw new Error(`${this.spec.name} was not found.`);
    const process = this.spawnProcess(os.homedir());
    const conn = client({ name: 'agents-code' }).connect(process.stream);
    try {
      await conn.agent.request(methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
      return await fn(conn, process.pid);
    } finally {
      conn.close();
      process.kill();
    }
  }

  private async readAccount(): Promise<AccountInfo> {
    try {
      return await this.withAccountProcess(async (conn, pid) => {
        if (this.spec.quota === 'vibe') {
          const status = await conn.agent.request<{ authenticated: boolean; signOutAvailable?: boolean }>('_auth/status', {});
          return { signedIn: status.authenticated, signOutAvailable: status.signOutAvailable };
        }
        await conn.agent.request(methods.agent.session.list, {});
        const port = pid && await agyPort(pid);
        if (!port) throw new Error('Gemini did not start its local server.');
        const status = await agyUserStatus(port);
        return { signedIn: true, email: status?.email };
      });
    } catch (err) {
      if (isAuthError(err)) return { signedIn: false };
      throw err;
    }
  }

  private async performSignOut(): Promise<void> {
    await this.withAccountProcess(async (conn) => {
      if (this.spec.quota === 'vibe') await conn.agent.request('_auth/signOut', {});
      else await conn.agent.request(methods.agent.logout, {});
    });
  }

  /** Cuotas: con una sesión abierta si la hay; si no, con un proceso corto que no envía ningún mensaje. */
  async quota(): Promise<QuotaInfo> {
    if (!this.bin) return { provider: this.id, status: 'not-installed', windows: [] };
    if (!this.spec.quota) return { provider: this.id, status: 'no-data', windows: [] };
    for (const s of this.live) {
      const q = await s.quota().catch(() => null);
      if (q) return q;
    }
    return this.quotaWithTempProcess();
  }

  private async quotaWithTempProcess(): Promise<QuotaInfo> {
    const p = this.spawnProcess(os.homedir());
    const conn = client({ name: 'agents-code' }).connect(p.stream);
    try {
      await conn.agent.request(methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
      if (this.spec.quota === 'agy') {
        // El servidor local arranca con la primera petición de sesiones; `session/list` basta y no
        // crea una conversación vacía (session/new sí). Su puerto sale en el log al escuchar.
        await conn.agent.request(methods.agent.session.list, {}).catch((err) => {
          if (isAuthError(err)) throw err;
        });
        for (let i = 0; i < 40 && p.pid; i++) {
          const port = await agyPort(p.pid);
          if (port) return await agyQuota(port, this.id);
          await new Promise((r) => setTimeout(r, 250));
        }
        throw new Error(`${this.spec.name} did not start its local server.`);
      }
      const { sessionId } = await conn.agent.request(methods.agent.session.new, { cwd: os.homedir(), mcpServers: [] });
      return vibeAccountToQuota(await conn.agent.request<VibeAccount>('_account/read', { sessionId }), this.id);
    } catch (err) {
      if (isAuthError(err)) return { provider: this.id, status: 'signed-out', windows: [], message: this.spec.loginHint };
      return { provider: this.id, status: 'error', windows: [], message: String((err as Error).message ?? err) };
    } finally {
      conn.close();
      p.kill();
    }
  }
}

type PendingPermission = { options: RequestPermissionRequest['options']; resolve: (r: RequestPermissionResponse) => void };

export class AcpSession implements Session {
  private conn: ClientConnection;
  private ready: Promise<void>;
  private canLoad = false;
  private signingIn?: Promise<void>;
  private sessionId?: string;
  private settings: SessionSettings;
  private configOptions: SessionConfigOption[] = [];
  /** Sin configOptions, los modos llegan en `modes` y se cambian con session/set_mode. */
  private legacyModes = false;
  private authMethods: { id: string; name: string }[] = [];
  private imagesOk = true;
  private pending = new Map<string, PendingPermission>();
  /** Mientras se cargan sesiones anteriores, el agente repite el historial: se ignora. */
  private replaying = false;
  private turn = 0;
  private seg = 0;
  private lastKind: 'text' | 'thought' | 'tool' | '' = '';
  private prompting = false;
  /** Preguntas de `ask_question` (agy): id de la llamada → preguntas, y turno en que se hicieron. */
  private asks = new Map<string, Question[]>();
  private askTurn = -1;
  private cancelled = false;
  /** Turno que abre el agente sin prompt (agy, al acabar un comando en segundo plano). */
  private autoTurn = false;
  private autoTimer?: NodeJS.Timeout;
  private lastTurnEnd = 0;
  private disposed = false;
  onDispose?: () => void;

  constructor(
    private readonly proc: ReturnType<StreamFactory>,
    private readonly spec: AcpAgentSpec,
    private readonly opts: SessionOptions,
    private readonly h: SessionHandlers,
    private readonly learn?: Learn,
  ) {
    this.settings = { ...opts.settings };
    this.conn = client({ name: 'agents-code' })
      .onNotification(methods.client.session.update, ({ params }) => this.update(params))
      .onRequest(methods.client.session.requestPermission, ({ params }) => this.askPermission(params))
      .connect(proc.stream);
    proc.onExit((err) => {
      if (!this.disposed) this.h.exit(err);
    });
    this.ready = this.boot();
    this.ready.catch((err) => {
      if (this.disposed) return;
      if (isAuthError(err)) {
        this.h.authChanged?.(false);
        this.h.event({ type: 'notice', level: 'warn', text: `${spec.name} is not signed in. ${spec.loginHint}`, action: this.authMethods.length ? 'login' : undefined });
      } else {
        this.h.exit(String((err as Error)?.message ?? err));
      }
    });
  }

  private async boot() {
    const a = this.conn.agent;
    const init = await a.request(methods.agent.initialize, {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'agents-code', title: 'Agents Code', version: '0.3.0' },
    });
    this.authMethods = (init.authMethods ?? []).map((m) => ({ id: m.id, name: m.name }));
    this.imagesOk = init.agentCapabilities?.promptCapabilities?.image ?? false;
    this.canLoad = !!init.agentCapabilities?.loadSession;
    await this.openSession(this.canLoad);
  }

  private async openSession(canLoad: boolean) {
    const a = this.conn.agent;
    let res: { sessionId?: string; configOptions?: SessionConfigOption[] | null; modes?: { currentModeId: string; availableModes: { id: string; name: string; description?: string | null }[] } | null };
    if (this.opts.resume && canLoad) {
      this.replaying = true;
      try {
        res = await a.request(methods.agent.session.load, { sessionId: this.opts.resume, cwd: this.opts.cwd, mcpServers: this.mcpServers() });
        res = { ...res, sessionId: this.opts.resume };
      } finally {
        this.replaying = false;
      }
    } else {
      res = await a.request(methods.agent.session.new, { cwd: this.opts.cwd, mcpServers: this.mcpServers() });
    }
    this.sessionId = res.sessionId;
    if (res.sessionId) this.h.nativeId(res.sessionId);
    if (res.configOptions?.length) this.readConfig(res.configOptions);
    else if (res.modes) {
      this.legacyModes = true;
      this.learn?.modes(res.modes.availableModes.map((m) => ({ id: m.id, label: m.name, description: m.description ?? undefined, kind: guessModeKind(m.id) })));
      this.adopt({ mode: res.modes.currentModeId });
    }
    await this.applyInitial();
  }

  /** Servidor MCP de Agents Code por stdio (ni agy ni Vibe anuncian MCP por HTTP): el puente. */
  private mcpServers() {
    const m = this.opts.mcp;
    if (!m?.bridge.command) return [];
    return [{
      name: MCP_SERVER_NAME,
      command: m.bridge.command,
      args: m.bridge.args,
      env: Object.entries(m.bridge.env).map(([name, value]) => ({ name, value })),
    }];
  }

  /** Lee las opciones que publica el agente: modo, modelo y nivel de razonamiento. */
  private readConfig(opts: SessionConfigOption[]) {
    this.configOptions = opts;
    const mode = this.option('mode');
    const model = this.option('model');
    const effort = this.option('thought_level');
    if (mode) {
      this.learn?.modes(selectValues(mode).map((o) => ({ id: o.value, label: o.name, description: o.description ?? undefined, kind: guessModeKind(o.value) })));
    }
    if (model) {
      this.learn?.models(selectValues(model).map((o) => ({ id: o.value, name: o.name, description: o.description ?? undefined, efforts: [] })));
    }
    this.learn?.efforts(effort ? selectValues(effort).map((o) => o.value) : []);
    const cur: Partial<SessionSettings> = {};
    if (mode) cur.mode = String(mode.currentValue);
    if (model) cur.model = String(model.currentValue);
    if (effort) cur.effort = String(effort.currentValue);
    this.adopt(cur);
  }

  private option(category: string): SessionConfigOption | undefined {
    return this.configOptions.find((o) => o.category === category)
      ?? (category === 'thought_level' ? this.configOptions.find((o) => /^(thinking|thought|effort|reasoning)/i.test(o.id)) : undefined);
  }

  /** Los ajustes vacíos o "default" toman el valor actual del agente. */
  private adopt(cur: Partial<SessionSettings>) {
    const patch: Partial<SessionSettings> = {};
    for (const k of ['mode', 'model', 'effort'] as const) {
      const v = cur[k];
      if (v && (!this.settings[k] || this.settings[k] === 'default')) patch[k] = v;
    }
    if (Object.keys(patch).length) {
      this.settings = { ...this.settings, ...patch };
      this.h.settingsChanged?.(patch);
    }
  }

  /** Aplica los ajustes elegidos en la UI que difieren de los del agente. */
  private async applyInitial() {
    const want: Partial<SessionSettings> = {};
    for (const k of ['mode', 'model', 'effort'] as const) {
      const opt = k === 'mode' ? this.option('mode') : k === 'model' ? this.option('model') : this.option('thought_level');
      if (opt && this.settings[k] && String(opt.currentValue) !== this.settings[k]) want[k] = this.settings[k];
    }
    if (Object.keys(want).length) await this.setOptions(want).catch(() => {});
  }

  private async setOptions(changed: Partial<SessionSettings>) {
    if (!this.sessionId) return;
    const a = this.conn.agent;
    const pairs: [keyof SessionSettings, string][] = [['mode', 'mode'], ['model', 'model'], ['effort', 'thought_level']];
    for (const [key, cat] of pairs) {
      const v = changed[key];
      if (typeof v !== 'string' || !v || v === 'default') continue;
      if (key === 'mode' && this.legacyModes) {
        await a.request(methods.agent.session.setMode, { sessionId: this.sessionId, modeId: v });
        continue;
      }
      const opt = this.option(cat);
      if (!opt || !selectValues(opt).some((o) => o.value === v)) continue;
      const r = await a.request(methods.agent.session.setConfigOption, { sessionId: this.sessionId, configId: opt.id, value: v } as never);
      const next = (r as { configOptions?: SessionConfigOption[] }).configOptions;
      if (next?.length) this.configOptions = next;
    }
  }

  // ─────────────────────────── Envío ───────────────────────────

  send(msg: UserMessage): void {
    void (async () => {
      try {
        await this.ready;
        if (!this.sessionId) throw new Error(`${this.spec.name} has no open session.`);
        const prompt: ContentBlock[] = [];
        if (this.imagesOk) for (const img of msg.images) prompt.push({ type: 'image', mimeType: img.mediaType, data: img.data });
        else if (msg.images.length) this.h.event({ type: 'notice', level: 'warn', text: `${this.spec.name} does not accept images; they were not sent.` });
        if (msg.text) prompt.push({ type: 'text', text: msg.text });
        // Un mensaje normal con preguntas sin contestar: agy lo toma como respuesta.
        for (const id of this.asks.keys()) this.h.event({ type: 'question-answered', id, answers: null });
        this.asks.clear();
        this.turn++;
        this.seg = 0;
        this.lastKind = '';
        this.endAutoTurn(false);
        this.prompting = true;
        this.cancelled = false;
        const r = await this.conn.agent.request(methods.agent.session.prompt, { sessionId: this.sessionId, prompt });
        this.prompting = false;
        this.lastTurnEnd = Date.now();
        if (r.stopReason === 'cancelled' || this.cancelled) this.h.event({ type: 'turn-end', status: 'interrupted' });
        else if (r.stopReason === 'refusal') this.h.event({ type: 'turn-end', status: 'error', error: `${this.spec.name} refused to continue.` });
        else {
          if (r.stopReason === 'max_tokens' || r.stopReason === 'max_turn_requests') {
            this.h.event({ type: 'notice', level: 'warn', text: `${this.spec.name} stopped early (${r.stopReason.replace(/_/g, ' ')}).` });
          }
          this.h.event({ type: 'turn-end', status: 'done' });
        }
      } catch (err) {
        this.prompting = false;
        this.lastTurnEnd = Date.now();
        if (isAuthError(err)) {
          this.h.authChanged?.(false);
          this.h.event({ type: 'turn-end', status: 'error', error: `${this.spec.name} is not signed in. ${this.spec.loginHint}` });
          if (this.authMethods.length) this.h.event({ type: 'notice', level: 'warn', text: 'Sign in to continue.', action: 'login' });
        } else {
          this.h.event({ type: 'turn-end', status: this.cancelled ? 'interrupted' : 'error', error: String((err as Error)?.message ?? err) });
        }
      }
    })();
  }

  async interrupt(): Promise<void> {
    this.cancelled = true;
    for (const [id, p] of this.pending) {
      p.resolve({ outcome: { outcome: 'cancelled' } });
      this.h.event({ type: 'permission-resolved', id, decision: 'deny' });
    }
    this.pending.clear();
    if (this.sessionId && this.prompting) await this.conn.agent.notify(methods.agent.session.cancel, { sessionId: this.sessionId });
  }

  async applySettings(changed: Partial<SessionSettings>): Promise<void> {
    this.settings = { ...this.settings, ...changed };
    await this.ready.catch(() => {});
    await this.setOptions(changed);
  }

  private askPermission(p: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    return new Promise((resolve) => {
      const tc = p.toolCall;
      const id = `${tc.toolCallId}:perm`;
      this.pending.set(id, { options: p.options, resolve });
      this.h.event({
        type: 'permission-request', id,
        tool: tc.kind === 'execute' ? 'Bash' : ((tc._meta as { tool_name?: string } | undefined)?.tool_name ?? tc.kind ?? 'tool'),
        title: tc.title ?? 'Use a tool',
        detail: '',
        input: normInput(tc.rawInput, tc.kind),
        diffs: contentDiffs(tc.content),
        noAlways: !p.options.some((o) => o.kind === 'allow_always'),
      });
    });
  }

  answerPermission(id: string, decision: PermissionDecision): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    const want = decision === 'always' ? ['allow_always', 'allow_once'] : decision === 'allow' ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
    const opt = want.map((k) => p.options.find((o) => o.kind === k)).find(Boolean);
    p.resolve(opt ? { outcome: { outcome: 'selected', optionId: opt.optionId } } : { outcome: { outcome: 'cancelled' } });
    this.h.event({ type: 'permission-resolved', id, decision });
  }

  /**
   * ACP no tiene preguntas estructuradas, pero agy llama a su herramienta `ask_question`
   * (con las preguntas en `rawInput`), termina el turno y toma el siguiente prompt como
   * respuesta. Se muestra la tarjeta de preguntas y la respuesta se envía como prompt.
   */
  answerQuestion(id: string, answers: Record<string, string> | null): string | void {
    const qs = this.asks.get(id);
    if (!qs) return;
    this.asks.delete(id);
    this.h.event({ type: 'question-answered', id, answers });
    // Si se omite, la pregunta sigue pendiente en agy y el próximo mensaje la responde.
    if (!answers) return;
    return qs.map((q) => `${q.question}\n→ ${answers[q.question] || '(no answer)'}`).join('\n\n');
  }

  /** ¿Es la herramienta `ask_question` de agy? Si es nueva, muestra la tarjeta. */
  private askQuestion(u: { toolCallId: string; rawInput?: unknown; title?: string | null; _meta?: unknown } & Record<string, unknown>): boolean {
    const name = (u.name as string | undefined) ?? (u._meta as { tool_name?: string } | undefined)?.tool_name;
    if (this.asks.has(u.toolCallId)) return true;
    if (name !== 'ask_question') return false;
    const raw = (u.rawInput ?? u.args) as { questions?: { question?: string; options?: string[]; is_multi_select?: boolean }[] } | undefined;
    const list = raw?.questions?.filter((q) => q.question) ?? [];
    if (!list.length) return false;
    const questions: Question[] = list.map((q, i) => ({
      question: q.question!,
      header: list.length > 1 ? `Question ${i + 1}` : 'Question',
      multiSelect: !!q.is_multi_select,
      options: (q.options ?? []).map((o) => {
        const rec = /^\s*\(recommended\)\s*/i.exec(o);
        return rec ? { label: o.slice(rec[0].length), description: 'Recommended' } : { label: o, description: '' };
      }),
    }));
    this.asks.set(u.toolCallId, questions);
    this.askTurn = this.turn;
    this.lastKind = 'tool';
    this.h.event({ type: 'question', id: u.toolCallId, questions });
    return true;
  }

  async refreshContext(): Promise<void> {
    /* llega sola con usage_update */
  }

  async compact(): Promise<void> {
    if (this.spec.quota !== 'agy') return;
    this.h.event({ type: 'notice', level: 'info', text: 'Compacting conversation…' });
    this.send({ text: '/compact', images: [] });
  }

  /** Cuota con esta sesión: el servidor local de este `agy`, o `_account/read` de Vibe. */
  async quota(): Promise<QuotaInfo | null> {
    if (this.disposed) return null;
    if (this.spec.quota === 'agy') {
      await this.ready;
      const port = this.proc.pid && await agyPort(this.proc.pid);
      return port ? agyQuota(port, this.spec.id) : null;
    }
    if (this.spec.quota === 'vibe') {
      await this.ready;
      if (!this.sessionId) return null;
      return vibeAccountToQuota(await this.conn.agent.request<VibeAccount>('_account/read', { sessionId: this.sessionId }), this.spec.id);
    }
    return null;
  }

  login(): Promise<void> {
    this.signingIn ??= this.authenticate().finally(() => { this.signingIn = undefined; });
    return this.signingIn;
  }

  private async authenticate(): Promise<void> {
    await this.ready.catch((err) => {
      if (!isAuthError(err)) throw err;
    });
    const m = this.authMethods[0];
    if (!m) {
      this.h.event({ type: 'notice', level: 'info', text: this.spec.loginHint });
      return;
    }
    this.h.event({ type: 'notice', level: 'info', text: `${m.name}… (finish in your browser)` });
    await this.conn.agent.request(methods.agent.authenticate, { methodId: m.id });
    if (!this.sessionId) {
      this.ready = this.openSession(this.canLoad);
      await this.ready;
    }
    this.h.authChanged?.(true);
    this.h.event({ type: 'notice', level: 'info', text: `Signed in to ${this.spec.name}.` });
  }

  dispose(): void {
    if (this.disposed) return;
    clearTimeout(this.autoTimer);
    this.disposed = true;
    this.onDispose?.();
    for (const p of this.pending.values()) p.resolve({ outcome: { outcome: 'cancelled' } });
    this.pending.clear();
    this.conn.close();
    this.proc.kill();
  }

  // ─────────────────────────── Turnos autónomos ───────────────────────────

  /**
   * Actividad sin `session/prompt` en curso: el agente ha abierto un turno por su cuenta (agy lo hace
   * al acabar un comando en segundo plano). ACP no anuncia su fin, así que se cierra tras un silencio.
   */
  private outOfTurn(u: SessionNotification['update']) {
    const kind = u.sessionUpdate;
    // Lo que llega justo tras cerrar un turno (p. ej. al interrumpir) pertenece a ese turno.
    if (!this.autoTurn && Date.now() - this.lastTurnEnd < 1500) return;
    if (kind !== 'agent_message_chunk' && kind !== 'agent_thought_chunk' && kind !== 'tool_call' && kind !== 'tool_call_update') return;
    if (kind === 'tool_call_update' && (u.status === 'completed' || u.status === 'failed')) {
      this.h.event({ type: 'background-done', id: u.toolCallId, title: u.title ?? 'Background command', status: u.status === 'completed' ? 'completed' : 'failed' });
    }
    if (!this.autoTurn) {
      this.autoTurn = true;
      this.turn++;
      this.seg = 0;
      this.lastKind = '';
    }
    clearTimeout(this.autoTimer);
    this.autoTimer = setTimeout(() => this.endAutoTurn(true), AUTO_TURN_QUIET_MS);
  }

  private endAutoTurn(emit: boolean) {
    clearTimeout(this.autoTimer);
    if (!this.autoTurn) return;
    this.autoTurn = false;
    if (emit && !this.disposed) this.h.event({ type: 'turn-end', status: 'done' });
  }

  // ─────────────────────────── session/update ───────────────────────────

  /** Público para poder probarlo con notificaciones simuladas. */
  update(n: SessionNotification): void {
    if (this.disposed) return;
    const u = n.update;
    if (u.sessionUpdate === 'available_commands_update') {
      this.h.commands?.(u.availableCommands.map((c) => ({ name: c.name, description: c.description, hint: c.input?.hint ?? undefined })));
      return;
    }
    // Al reabrir, solo se recupera la medición; la transcripción ya está en el historial.
    if (u.sessionUpdate === 'usage_update') {
      const { used, size: total } = u;
      if (total > 0) this.h.context({
        used, total, percent: (used / total) * 100,
        breakdown: [
          { name: 'Used', tokens: used, kind: 'used' },
          { name: 'Free space', tokens: Math.max(0, total - used), kind: 'free' },
        ],
      });
      return;
    }
    if (this.replaying) return;
    if (!this.prompting) this.outOfTurn(u);
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        if (u.content.type !== 'text') return;
        // agy repite como texto las preguntas que ya se muestran en la tarjeta.
        if (u.sessionUpdate === 'agent_message_chunk' && this.askTurn === this.turn) return;
        const kind = u.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thought';
        if (this.lastKind !== kind) this.seg++;
        this.lastKind = kind;
        const id = `${this.sessionId}:${this.turn}:${this.seg}`;
        this.h.event({ type: kind === 'text' ? 'text-delta' : 'thinking-delta', id, text: u.content.text });
        return;
      }
      case 'tool_call': {
        if (this.askQuestion(u)) return;
        this.lastKind = 'tool';
        this.h.event({
          type: 'tool-start', id: u.toolCallId,
          name: (u._meta as { tool_name?: string } | undefined)?.tool_name ?? u.kind ?? 'tool',
          title: u.title, kind: u.kind ?? undefined, input: normInput(u.rawInput, u.kind), diffs: contentDiffs(u.content),
        });
        if (u.status === 'completed' || u.status === 'failed') this.toolEnd(u.toolCallId, u.status, u.content, u.rawOutput);
        return;
      }
      case 'tool_call_update': {
        if (this.askQuestion(u)) return;
        this.lastKind = 'tool';
        if (u.title || u.rawInput) {
          this.h.event({ type: 'tool-start', id: u.toolCallId, name: u.kind ?? 'tool', title: u.title ?? undefined, kind: u.kind ?? undefined, input: normInput(u.rawInput, u.kind), diffs: contentDiffs(u.content) });
        }
        if (u.status === 'completed' || u.status === 'failed') this.toolEnd(u.toolCallId, u.status, u.content, u.rawOutput);
        return;
      }
      case 'current_mode_update':
        if (this.settings.mode === BYPASS_MODE) return; // el modo real lo fija el flag de arranque
        this.settings.mode = u.currentModeId;
        this.h.settingsChanged?.({ mode: u.currentModeId });
        return;
      case 'config_option_update':
        this.readConfig(u.configOptions);
        return;
      default:
        return;
    }
  }

  private toolEnd(id: string, status: string, content: ToolCallContent[] | null | undefined, raw: unknown) {
    const text = (content ?? [])
      .map((c) => (c.type === 'content' && c.content.type === 'text' ? c.content.text : ''))
      .filter(Boolean)
      .join('\n');
    const output = text || (raw && typeof raw === 'object' && 'output' in raw ? String((raw as { output: unknown }).output ?? '') : '');
    this.h.event({ type: 'tool-end', id, output, isError: status === 'failed', diffs: contentDiffs(content) });
  }
}

/** Unifica la entrada de las herramientas de shell (agy usa `CommandLine`) para pintarla como un comando. */
function normInput(raw: unknown, kind?: string | null): unknown {
  if (!raw || typeof raw !== 'object') return raw ?? {};
  const r = raw as Record<string, unknown>;
  if (kind === 'execute' && typeof r.command !== 'string') {
    const cmd = r.CommandLine ?? r.commandLine ?? r.cmd;
    if (typeof cmd === 'string') return { ...r, command: cmd };
  }
  return r;
}

function selectValues(o: SessionConfigOption): { value: string; name: string; description?: string | null }[] {
  if (o.type !== 'select') return [];
  const out: { value: string; name: string; description?: string | null }[] = [];
  for (const x of o.options as unknown[]) {
    const g = x as { value?: string; name: string; description?: string | null; options?: { value: string; name: string; description?: string | null }[] };
    if (g.options) out.push(...g.options);
    else if (g.value !== undefined) out.push({ value: g.value, name: g.name, description: g.description });
  }
  return out;
}

function contentDiffs(content: ToolCallContent[] | null | undefined): FileDiff[] | undefined {
  const d = (content ?? []).filter((c) => c.type === 'diff').map((c) => {
    const x = c as Extract<ToolCallContent, { type: 'diff' }>;
    return { path: x.path, before: x.oldText ?? '', after: x.newText };
  });
  return d.length ? d : undefined;
}

function isAuthError(err: unknown): boolean {
  const e = err as { code?: number; message?: string };
  return e?.code === -32000 || /auth/i.test(e?.message ?? '');
}

