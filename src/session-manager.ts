import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import type { AgentAdapter, McpLink, Session } from './adapters/types';
import type { McpServer, McpTool, McpToolResult } from './delegate/mcp-server';
import { CheckpointTracker } from './checkpoints';
import type { HistoryStore } from './history';
import { buildHistoryPrompt, isQuotaError } from './quota-handoff';
import type {
  AccountState, ActiveProviderId, AgentEvent, Capabilities, ChatPaneId, ContextInfo, ConversationMeta, HostToView, ModelInfo, ProviderConfig, ProviderId,
  ProviderStatus, QueuedMessage, QuotaInfo, SessionSettings, SlashCommand, TaskInfo, TranscriptItem, UserMessage, ViewState, ViewToHost,
} from './shared/protocol';
import { NO_CAPABILITIES, PROVIDER_NAMES, PROVIDERS } from './shared/protocol';
import { applyEvent, isDelegateTool, toolSummary } from './shared/transcript';
import { deleteSkill, listSkills, saveSkill, toggleSkillProvider } from './skills';

export interface ManagerHost {
  post(msg: HostToView): void;
  cwd(): string;
  /** Ajustes guardados (los últimos usados), globales y por IA. */
  defaults(): SessionSettings;
  providerDefaults(p: ProviderId): Partial<SessionSettings> | undefined;
  saveDefaults(s: SessionSettings): void;
  /** Guardar lo que cada IA ha publicado (modelos, modos) para el próximo arranque. */
  saveAdapterCache(p: ProviderId): void;
  saveQuota(q: QuotaInfo): void;
  savedQuotas(): QuotaInfo[];
  /** Confirmación del modo sin permisos (una vez por carpeta). */
  confirmBypass(cwd: string): Promise<boolean>;
  accent(): string;
  openFile(p: string, line?: number): void;
  openDiff?(title: string, before: string | null, afterAbsPath: string, deleted?: boolean): void;
  openUrl(url: string): void;
  copy(text: string): void;
  openInEditor(): void;
  /** Abrir una terminal con el comando de instalación. */
  install(p: ProviderId, command: string): void;
  runAccountLogin?(provider: ProviderId, bin: string, args: string[]): Promise<void>;
  /** Notificación de VS Code; "Open" lleva a esa conversación. */
  notify?(text: string, conversationId: string, level?: 'info' | 'warn'): void;
  /** Cómo lanzar el puente MCP stdio → HTTP (para las IAs que solo hablan MCP por stdio). */
  mcpBridge?(): McpLink['bridge'] | undefined;
  /** Archivos del proyecto que coinciden con lo escrito tras `@`. */
  findFiles?(query: string): Promise<string[]>;
  /** Avisos de cuota ya dados (persisten entre reinicios para no repetirlos). */
  quotaWarnings?(): string[];
  saveQuotaWarnings?(keys: string[]): void;
  /** Proveedores habilitados y rutas personalizadas. */
  providerConfig?(): ProviderConfig;
  saveProviderConfig?(patch: Partial<ProviderConfig>): Promise<void> | void;
  openSettings?(): void;
}

/** Nombre de cada IA en la herramienta `delegate`. */
const DELEGATE_NAMES: Record<ActiveProviderId, string> = {
  claude: 'claude', codex: 'codex', agy: 'gemini', gemini: 'gemini-api', geminicli: 'gemini-cli', qwen: 'qwen', openai: 'openai', vibe: 'mistral', opencode: 'opencode',
};
/** Prefijo de los ids de permisos/preguntas de una sesión hija mostrados en la conversación principal. */
const CHILD_PREFIX = 'child:';
const QUOTA_WARN_LEVELS = [95, 80];
/**
 * Lo que puede esperar cada IA a una herramienta MCP. Vibe corta a los 60 s (verificado el
 * 19-11-2026; no acepta otro límite por ACP): pasado esto, la tarea sigue en segundo plano.
 */
export const MAX_FOREGROUND_MS: Partial<Record<ProviderId, number>> = { vibe: 50_000 };

interface DelegateTask {
  id: string;
  parent: Conversation;
  child: Conversation;
  title: string;
  background: boolean;
  startedAt: number;
  /** Índice de la transcripción hija donde empieza la tarea. */
  start: number;
  done: boolean;
  resolve?: (r: McpToolResult) => void;
  onSettled?: () => void;
  /** Ids de herramientas ya contadas en la tarjeta (ACP repite tool_call_update). */
  seen: Set<string>;
  text: { id: string; value: string };
}

const QUOTA_TTL = 60_000;

export class Conversation {
  items: TranscriptItem[] = [];
  queue: QueuedMessage[] = [];
  busy = false;
  session?: Session;
  sessionVersion = 0;
  historyInFlight = false;
  context: ContextInfo | null = null;
  startedAt = Date.now();
  commands: SlashCommand[] = [];
  /** Tareas en segundo plano propias de la IA (Claude). */
  background: { id: string; title: string; startedAt: number }[] = [];
  /** La IA va a abrir un turno por su cuenta (Claude, tras acabar una tarea en segundo plano). */
  expectAutoTurn = false;
  readonly checkpoints: CheckpointTracker;
  private saveTimer?: NodeJS.Timeout;
  private deleted = false;

  constructor(public meta: ConversationMeta, public settings: SessionSettings) {
    this.checkpoints = new CheckpointTracker(meta.cwd);
  }

  scheduleSave(store: HistoryStore, immediate = false) {
    if (this.deleted || !this.items.some((i) => i.kind === 'user')) return;
    clearTimeout(this.saveTimer);
    const run = () => {
      this.saveTimer = undefined;
      store.save(this.meta, this.items, this.context ?? undefined, this.queue).catch((err) => console.error('[agents-code] could not save', err));
    };
    if (immediate) run();
    else this.saveTimer = setTimeout(run, 800);
  }

  flushSave(store: HistoryStore) {
    if (this.saveTimer) this.scheduleSave(store, true);
  }

  stopSaving() {
    this.deleted = true;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
  }

  closeSession() {
    const session = this.session;
    this.sessionVersion++;
    this.session = undefined;
    session?.dispose();
  }
}

export class SessionManager {
  private conversations = new Map<string, Conversation>();
  private readonly panes: { primary: Conversation; secondary?: Conversation };
  private readonly openRequests = { primary: 0, secondary: 0 };
  private providers: ProviderStatus[] = [];
  private quotas = new Map<ProviderId, QuotaInfo>();
  private quotaLoading?: Promise<void>;
  private quotaWarned = new Set<string>();
  private readonly accounts = new Map<ProviderId, AccountState>();
  private tasks = new Map<string, DelegateTask>();
  private childTasks = new Map<Conversation, DelegateTask>();
  private mcpLinks = new Map<string, { url: string; dispose(): void }>();

  constructor(
    private readonly adapters: Map<ProviderId, AgentAdapter>,
    private readonly store: HistoryStore,
    private readonly host: ManagerHost,
    private readonly mcp?: McpServer,
  ) {
    for (const q of host.savedQuotas()) this.quotas.set(q.provider, q);
    for (const k of host.quotaWarnings?.() ?? []) this.quotaWarned.add(k);
    this.panes = { primary: this.create() };
  }

  async init(): Promise<void> {
    await this.mcp?.start().catch((err) => console.error('[agents-code] MCP server', err));
    await this.store.load();
    await this.detect();
    // El proveedor guardado puede no estar habilitado o instalado.
    const cur = this.panes.primary.settings.provider;
    const p = this.providers.find((x) => x.id === cur);
    if (!this.isEnabled(cur) || !p?.installed) {
      const enabled = this.enabledProviders();
      const first = this.providers.find((x) => enabled.includes(x.id as ActiveProviderId) && x.installed && x.available)
        ?? (enabled[0] ? this.providers.find((x) => x.id === enabled[0]) : undefined);
      if (first) this.selectConversation('primary', this.create(this.settingsFor(first.id)));
    }
  }

  private providerConfig(): ProviderConfig {
    const cfg = this.host.providerConfig?.();
    if (!cfg) return { enabled: [...PROVIDERS], paths: {}, setupDone: true };
    const enabled = cfg.enabled.filter((id): id is ActiveProviderId => PROVIDERS.includes(id));
    return { ...cfg, enabled };
  }

  private enabledProviders(): ActiveProviderId[] {
    return this.providerConfig().enabled;
  }

  private isEnabled(id: ProviderId): boolean {
    return this.enabledProviders().includes(id as ActiveProviderId);
  }

  private async detect() {
    this.providers = await Promise.all(
      PROVIDERS.map(async (id) => {
        const a = this.adapters.get(id);
        if (!a) return { id, installed: false, available: false };
        const status = await a.detect();
        if (a.models().length) this.host.saveAdapterCache(id);
        return status;
      }),
    );
  }

  get activeConversation(): Conversation {
    return this.panes.primary;
  }

  /** Ajustes para empezar con una IA: los últimos usados con ella, o los suyos por defecto. */
  private settingsFor(provider: ProviderId, base = this.host.defaults()): SessionSettings {
    const a = this.adapters.get(provider);
    return { ...base, provider, ...a?.defaults(), ...this.host.providerDefaults(provider) };
  }

  private create(settings = this.host.defaults(), cwd = this.host.cwd()): Conversation {
    if (settings.provider === 'agy2') settings = this.settingsFor('agy', settings);
    const now = Date.now();
    const c = new Conversation(
      {
        id: randomUUID(),
        title: 'New conversation',
        provider: settings.provider,
        cwd,
        project: path.basename(cwd) || cwd,
        createdAt: now,
        updatedAt: now,
        favorite: false,
        model: settings.model,
      },
      { ...settings },
    );
    this.conversations.set(c.meta.id, c);
    // Ajustes guardados por versiones anteriores pueden no traer estos campos.
    c.settings.speed ??= '';
    c.settings.ultracode ??= false;
    this.fixSettings(c);
    return c;
  }

  // ─────────────────────────── Estado para la vista ───────────────────────────

  private adapter(c: Conversation): AgentAdapter | undefined {
    return this.adapters.get(c.settings.provider);
  }

  private models(c: Conversation): ModelInfo[] {
    return this.adapter(c)?.models() ?? [];
  }

  private capabilities(c: Conversation): Capabilities {
    const a = this.adapter(c);
    const model = this.models(c).find((m) => m.id === c.settings.model);
    return a ? a.capabilities(model) : NO_CAPABILITIES;
  }

  state(c = this.panes.primary): ViewState {
    return {
      conversation: c.meta,
      items: c.items,
      settings: c.settings,
      providers: this.providers,
      capabilities: this.capabilities(c),
      models: this.models(c),
      busy: c.busy,
      queue: c.queue,
      context: c.context,
      startedAt: c.startedAt,
      projects: this.store.projects(),
      currentProject: c.meta.project,
      accent: this.host.accent(),
      commands: c.commands,
      tasks: this.taskList(),
      recovery: c.meta.recovery,
      config: this.providerConfig(),
    };
  }

  private postToPane(pane: ChatPaneId, msg: HostToView, reply = this.host.post) {
    reply(pane === 'primary' ? msg : { ...msg, pane });
  }

  private panesFor(c: Conversation): ChatPaneId[] {
    const panes: ChatPaneId[] = [];
    if (this.panes.primary === c) panes.push('primary');
    if (this.panes.secondary === c) panes.push('secondary');
    return panes;
  }

  private postConversation(c: Conversation, msg: HostToView) {
    for (const pane of this.panesFor(c)) this.postToPane(pane, msg);
  }

  private postState(c: Conversation) {
    if (this.panesFor(c).length) {
      this.postConversation(c, { type: 'state', state: this.state(c) });
      this.postConversation(c, { type: 'changes', changes: c.checkpoints.list() });
    }
  }

  private postSettings(c: Conversation) {
    this.postConversation(c, { type: 'settings', settings: c.settings, capabilities: this.capabilities(c), models: this.models(c) });
  }

  refreshViews() {
    for (const c of new Set(Object.values(this.panes))) this.postState(c);
    this.postQuotas(!!this.quotaLoading);
  }

  private selectConversation(pane: ChatPaneId, next: Conversation) {
    const previous = this.panes[pane];
    this.panes[pane] = next;
    if (previous && previous !== next) this.retire(previous);
  }

  private postQuotas(loading = false) {
    const list = this.enabledProviders().map((id) => {
      const p = this.providers.find((x) => x.id === id);
      if (!p?.installed) return { provider: id, status: 'not-installed', windows: [], message: p?.installHint } as QuotaInfo;
      return this.quotas.get(id) ?? ({ provider: id, status: 'no-data', windows: [] } as QuotaInfo);
    });
    this.host.post({ type: 'quotas', quotas: list, loading });
  }

  private setQuota(q: QuotaInfo) {
    // Un "sin datos" no borra datos buenos anteriores.
    const prev = this.quotas.get(q.provider);
    if (q.status !== 'ok' && prev?.status === 'ok' && q.status !== 'signed-out') return;
    const merged = prev?.status === 'ok' && q.status === 'ok' && q.windows.length < prev.windows.length
      ? { ...prev, ...q, windows: mergeWindows(prev.windows, q.windows) }
      : q;
    this.quotas.set(q.provider, merged);
    this.host.saveQuota(merged);
    this.warnQuota(q);
  }

  /** Pide las cuotas a todas las IAs instaladas (como mucho una vez por minuto, salvo que se fuerce). */
  refreshQuotas(force = false): Promise<void> {
    if (this.quotaLoading) return this.quotaLoading;
    this.postQuotas(true);
    this.quotaLoading = (async () => {
      await Promise.all(
        this.providers
          .filter((p) => this.isEnabled(p.id) && p.installed && p.available)
          .map(async (p) => {
            const prev = this.quotas.get(p.id);
            if (!force && prev?.updatedAt && Date.now() - prev.updatedAt < QUOTA_TTL) return;
            const a = this.adapters.get(p.id);
            if (!a?.quota || this.changingAccount(p.id)) return;
            try {
              const q = await withTimeout(a.quota(), 20_000);
              if (!this.changingAccount(p.id)) this.setQuota({ ...q, updatedAt: Date.now() });
            } catch (err) {
              if (!this.changingAccount(p.id)) this.setQuota({ provider: p.id, status: 'error', windows: [], message: String((err as Error).message ?? err), updatedAt: Date.now() });
            }
          }),
      );
    })().finally(() => {
      this.quotaLoading = undefined;
      this.postQuotas(false);
    });
    return this.quotaLoading;
  }

  private changingAccount(provider: ProviderId): boolean {
    const pending = this.accounts.get(provider)?.pending;
    return pending === 'sign-in' || pending === 'sign-out';
  }

  private postAccounts(): void {
    this.host.post({ type: 'accounts', accounts: [...this.accounts.values()] });
  }

  private async checkAccount(provider: ActiveProviderId, error?: string): Promise<void> {
    const adapter = this.adapters.get(provider);
    const status = this.providers.find((p) => p.id === provider);
    if (!adapter?.account || !status?.installed) return;
    const previous = this.accounts.get(provider)?.account;
    const canSignIn = !!adapter.signIn;
    this.accounts.set(provider, { provider, canSignIn, account: previous, pending: 'check' });
    this.postAccounts();
    try {
      const account = await withTimeout(adapter.account(), 15_000);
      this.accounts.set(provider, { provider, canSignIn, account, error });
      status.loggedIn = account.signedIn;
      this.host.post({ type: 'providers', providers: this.providers });
      if (!account.signedIn) {
        this.setQuota({ provider, status: 'signed-out', windows: [], updatedAt: Date.now() });
        this.postQuotas(!!this.quotaLoading);
      }
    } catch (err) {
      this.accounts.set(provider, { provider, canSignIn, account: previous, error: error ?? String((err as Error).message ?? err) });
    }
    this.postAccounts();
  }

  private async changeAccount(provider: ActiveProviderId, action: 'sign-in' | 'sign-out'): Promise<void> {
    if (!PROVIDERS.includes(provider) || this.accounts.get(provider)?.pending) return;
    const adapter = this.adapters.get(provider);
    if (!adapter?.account || !this.providers.find((p) => p.id === provider)?.installed) return;
    const canSignIn = !!adapter.signIn;
    if (action === 'sign-in' && !canSignIn) return;
    const previous = this.accounts.get(provider)?.account;
    if (action === 'sign-out' && previous?.signOutAvailable === false) return;
    const chats = [...this.conversations.values()].filter((c) => c.settings.provider === provider);
    if (chats.some((c) => c.busy || c.background.length || this.childTasks.has(c))
      || [...this.tasks.values()].some((t) => t.parent.settings.provider === provider)) {
      this.accounts.set(provider, { provider, canSignIn, account: previous, error: 'Finish or stop running tasks before changing the account.' });
      this.postAccounts();
      return;
    }
    this.accounts.set(provider, { provider, canSignIn, account: previous, pending: action });
    this.postAccounts();
    for (const chat of chats) {
      chat.flushSave(this.store);
      chat.closeSession();
    }
    await this.quotaLoading;
    let error: string | undefined;
    try {
      if (action === 'sign-out' && adapter.signOut) {
        await adapter.signOut();
      } else if (action === 'sign-in' && adapter.signIn) {
        await adapter.signIn((bin, args) => {
          if (!this.host.runAccountLogin) throw new Error('The sign-in terminal is unavailable.');
          return this.host.runAccountLogin(provider, bin, args);
        });
      } else {
        throw new Error('This provider does not support this account action.');
      }
      const empty: QuotaInfo = { provider, status: action === 'sign-out' ? 'signed-out' : 'no-data', windows: [] };
      this.quotas.set(provider, empty);
      this.host.saveQuota(empty);
      // Si falla la comprobación posterior, no se vuelve a mostrar la identidad anterior.
      this.accounts.set(provider, { provider, canSignIn, pending: action });
      this.postQuotas();
    } catch (err) {
      error = String((err as Error).message ?? err);
    }
    await this.checkAccount(provider, error);
    if (this.accounts.get(provider)?.account?.signedIn) {
      for (const c of new Set(Object.values(this.panes))) {
        if (c.settings.provider === provider) this.warmUp(c);
      }
      if (!error) void this.refreshQuotas(true);
    }
  }

  // ─────────────────────────── Sesiones ───────────────────────────

  private ensureSession(c: Conversation): Session | undefined {
    if (c.settings.provider === 'agy2' || this.changingAccount(c.settings.provider)) return undefined;
    if (c.session) return c.session;
    const a = this.adapter(c);
    const status = this.providers.find((p) => p.id === c.settings.provider);
    if (!a || !status?.installed) {
      this.emit(c, { type: 'notice', level: 'error', text: `${PROVIDER_NAMES[c.settings.provider]} is not installed. ${status?.installHint ?? ''}`.trim() });
      return undefined;
    }
    try {
      const version = ++c.sessionVersion;
      const current = () => c.sessionVersion === version;
      c.session = a.start(
        { cwd: c.meta.cwd, settings: c.settings, resume: c.meta.nativeId, mcp: this.mcpLink(c) },
        {
          event: (e) => { if (current()) this.onEvent(c, scopeEvent(e, c.meta.transcriptPrefix)); },
          nativeId: (id) => {
            if (!current()) return;
            c.meta.nativeId = id;
            c.scheduleSave(this.store);
          },
          context: (ctx) => {
            if (!current()) return;
            if (!Number.isFinite(ctx.used) || ctx.used < 0 || !Number.isFinite(ctx.total) || ctx.total <= 0) return;
            c.context = { ...ctx, reportedAt: Date.now() };
            c.scheduleSave(this.store);
            this.postConversation(c, { type: 'context', context: c.context });
          },
          quota: (q) => {
            if (!current()) return;
            this.setQuota({ ...q, updatedAt: Date.now() });
            this.postQuotas();
          },
          optionsChanged: () => {
            if (!current()) return;
            this.host.saveAdapterCache(c.settings.provider);
            this.fixSettings(c);
            this.postSettings(c);
          },
          settingsChanged: (patch) => {
            if (!current()) return;
            c.settings = { ...c.settings, ...patch };
            if (patch.model) c.meta.model = patch.model;
            if (patch.mode !== undefined && c.meta.mode !== undefined) {
              c.meta.mode = patch.mode;
              c.scheduleSave(this.store);
            }
            if (!c.meta.parentId) this.host.saveDefaults(c.settings);
            this.postSettings(c);
          },
          authChanged: (loggedIn) => {
            if (!current()) return;
            const p = this.providers.find((x) => x.id === c.settings.provider);
            if (p) p.loggedIn = loggedIn;
            this.host.post({ type: 'providers', providers: this.providers });
            if (loggedIn) void this.refreshQuotas(true);
          },
          openUrl: (url) => { if (current()) this.host.openUrl(url); },
          commands: (list) => {
            if (!current()) return;
            c.commands = list;
            this.postConversation(c, { type: 'commands', commands: list });
          },
          exit: (error) => {
            if (!current()) return;
            c.closeSession();
            if (c.busy) this.onEvent(c, { type: 'turn-end', status: 'error', error: error ?? 'The AI process has closed.' });
            else if (error) this.emit(c, { type: 'notice', level: 'error', text: error });
          },
        },
      );
    } catch (err) {
      this.emit(c, { type: 'notice', level: 'error', text: String((err as Error).message ?? err) });
      return undefined;
    }
    return c.session;
  }

  /** Arranca la sesión para tener modelos y respuesta rápida. */
  private warmUp(c: Conversation): void {
    const p = this.providers.find((x) => x.id === c.settings.provider);
    if (c.session || c.meta.recovery || !p?.installed || !p.available) return;
    const resume = c.meta.nativeId;
    const session = this.ensureSession(c);
    if (resume && !c.context) void session?.refreshContext().catch(() => {});
  }

  private emit(c: Conversation, e: AgentEvent) {
    applyEvent(c.items, e);
    this.postConversation(c, { type: 'event', conversationId: c.meta.id, event: e });
  }

  private onEvent(c: Conversation, e: AgentEvent) {
    if (e.type === 'background-tasks') {
      c.background = e.tasks.map((t) => ({ ...t, startedAt: c.background.find((b) => b.id === t.id)?.startedAt ?? Date.now() }));
      this.postTasks();
      return;
    }
    if (e.type === 'background-done') {
      // Claude abre después un turno por su cuenta para revisar el resultado.
      c.expectAutoTurn = true;
      const word = e.status === 'completed' ? 'finished' : e.status;
      this.emit(c, { type: 'notice', level: 'info', text: `Background task ${word}: ${e.title}` });
      this.host.notify?.(`${PROVIDER_NAMES[c.settings.provider]} · background task ${word}: ${e.title}`, c.meta.id);
      return;
    }
    // Turno que abre la propia IA sin mensaje del usuario: la conversación pasa a "trabajando".
    if (!c.busy && c.expectAutoTurn && (e.type === 'text-delta' || e.type === 'thinking-delta' || e.type === 'tool-start')) {
      c.expectAutoTurn = false;
      c.busy = true;
      this.postConversation(c, { type: 'busy', busy: true });
    }
    this.emit(c, e);
    const task = this.childTasks.get(c);
    if (task) this.forward(task, e);
    c.meta.updatedAt = Date.now();
    if (e.type === 'turn-end') {
      const previous = c.meta.recovery;
      if (e.status === 'done' && c.historyInFlight) c.meta.historyPending = false;
      c.historyInFlight = false;
      if (c.busy && !c.meta.parentId && c.items.some((i) => i.kind === 'user') && e.status === 'error'
          && (e.reason === 'quota' || isQuotaError(e.error ?? ''))) {
        const mode = this.capabilities(c).modes.find((m) => m.id === c.settings.mode)?.kind;
        c.meta.recovery = { kind: 'quota', mode: previous?.mode ?? (mode === 'plan' || mode === 'readonly' ? mode : undefined) };
      } else if (e.status === 'done' && c.busy) {
        delete c.meta.recovery;
      }
      if (previous !== c.meta.recovery) this.postConversation(c, { type: 'recovery', recovery: c.meta.recovery });
      if (c.meta.recovery) c.expectAutoTurn = false;
      c.busy = false;
      this.postConversation(c, { type: 'busy', busy: false });
      void c.checkpoints.endTurn().then((changes) => {
        this.postConversation(c, { type: 'changes', changes });
      });
      c.scheduleSave(this.store, true);
      // Tras un turno normal se envía lo siguiente de la cola; tras interrumpir, la cola espera.
      const signedOut = this.providers.some((p) => p.id === c.settings.provider && p.loggedIn === false);
      if (e.status === 'done' && !c.meta.recovery && !signedOut && c.queue.length) {
        const next = c.queue.shift()!;
        this.postQueue(c);
        this.dispatch(c, next);
      }
      // Sesión hija: la tarea acaba cuando termina su turno y no queda nada pendiente.
      if (task && !c.busy) this.finishTask(task, e.status === 'done' ? 'completed' : e.status === 'interrupted' ? 'stopped' : 'failed', e.error);
      // Si la IA principal se para, sus subagentes en primer plano también.
      if (e.status !== 'done') {
        for (const t of this.tasks.values()) if (t.parent === c && !t.background) void this.stopTask(t);
      }
    } else {
      c.scheduleSave(this.store);
    }
  }

  private dispatch(c: Conversation, msg: UserMessage & { notice?: string }, now = false, silent = false) {
    const s = this.ensureSession(c);
    if (!s) return;
    const command = msg.text.startsWith('/') && c.commands.some((cmd) => `/${cmd.name}` === msg.text.split(/\s/u, 1)[0]);
    const withHistory = c.meta.historyPending && !c.busy && !command;
    const prompt = withHistory ? buildHistoryPrompt(c.items, msg, this.capabilities(c).images) : msg;
    if (withHistory) c.historyInFlight = true;
    if (!this.conversations.has(c.meta.id)) this.conversations.set(c.meta.id, c);
    if (!c.items.some((i) => i.kind === 'user')) {
      c.meta.title = makeTitle(msg.text) || 'Image';
    }
    // Los mensajes del sistema (p. ej. el resultado de una tarea en segundo plano) se ven como aviso.
    if (msg.notice) this.emit(c, { type: 'notice', level: 'info', text: msg.notice });
    else if (!silent) this.emit(c, { type: 'user', id: randomUUID(), text: msg.text, images: msg.images });
    if (!c.busy) {
      c.busy = true;
      this.postConversation(c, { type: 'busy', busy: true });
      void c.checkpoints.beginTurn();
    }
    c.meta.updatedAt = Date.now();
    c.scheduleSave(this.store, true);
    try {
      s.send({ text: prompt.text, images: prompt.images }, { now });
    } catch (err) {
      this.onEvent(c, { type: 'turn-end', status: 'error', error: String((err as Error)?.message ?? err) });
    }
  }

  private postQueue(c: Conversation) {
    this.postConversation(c, { type: 'queue', queue: c.queue });
    c.scheduleSave(this.store);
  }

  private cutTurn(c: Conversation) {
    c.closeSession();
    c.expectAutoTurn = false;
    if (c.background.length) {
      c.background = [];
      this.postTasks();
    }
    if (c.busy) this.onEvent(c, { type: 'turn-end', status: 'interrupted' });
  }

  private switchProvider(c: Conversation, provider: ActiveProviderId): Conversation | undefined {
    const recovery = c.meta.recovery;
    if (!PROVIDERS.includes(provider) || c.settings.provider === 'agy2') return;
    const status = this.providers.find((p) => p.id === provider);
    const adapter = this.adapters.get(provider);
    if (!adapter || !status?.installed || !status.available || this.changingAccount(provider)) {
      this.emit(c, { type: 'notice', level: 'warn', text: `${PROVIDER_NAMES[provider]} is unavailable. Check its installation and account.` });
      return;
    }
    if (this.childTasks.has(c)) {
      this.emit(c, { type: 'notice', level: 'warn', text: 'Stop this subagent before changing its provider.' });
      return;
    }

    const hasHistory = c.items.some((i) => i.kind === 'user');
    const sourceMode = this.capabilities(c).modes.find((m) => m.id === c.settings.mode)?.kind;
    const readOnly = recovery?.mode ?? (sourceMode === 'plan' || sourceMode === 'readonly' ? sourceMode : undefined);
    const settings = this.settingsFor(provider, c.settings);
    const modes = adapter.modes();
    const restrictedMode = readOnly && (modes.find((m) => m.kind === readOnly)
      ?? (readOnly === 'plan' ? modes.find((m) => m.kind === 'readonly') : undefined));
    if (hasHistory && readOnly && !restrictedMode) {
      this.emit(c, { type: 'notice', level: 'warn', text: `${PROVIDER_NAMES[provider]} has no known read-only mode for this handoff.` });
      return;
    }
    if (hasHistory) {
      settings.mode = (restrictedMode || modes.find((m) => m.kind === 'ask'))?.id ?? adapter.defaults().mode;
      settings.subagents = settings.subagents && c.settings.subagents && !readOnly;
      settings.speed = '';
      settings.ultracode = false;
    }

    this.cutTurn(c);
    for (const task of this.tasks.values()) if (task.parent === c) void this.stopTask(task);
    this.mcpLinks.get(c.meta.id)?.dispose();
    this.mcpLinks.delete(c.meta.id);
    c.settings = settings;
    this.fixSettings(c);
    c.meta.provider = provider;
    c.meta.model = c.settings.model;
    if (hasHistory) {
      c.meta.mode = c.settings.mode;
      c.meta.transcriptPrefix = `${randomUUID()}:`;
    } else {
      c.items = c.items.filter((item) => item.kind !== 'notice');
    }
    delete c.meta.recovery;
    c.meta.historyPending = hasHistory;
    delete c.meta.nativeId;
    c.context = null;
    c.commands = [];
    c.expectAutoTurn = false;
    this.host.saveDefaults(c.settings);
    this.postState(c);
    c.scheduleSave(this.store, true);
    this.warmUp(c);
    return c;
  }

  private editMessage(pane: ChatPaneId, c: Conversation, id: string, text: string) {
    if (c.settings.provider === 'agy2' || this.childTasks.has(c) || this.changingAccount(c.settings.provider)) return;
    const index = c.items.findIndex((item) => item.id === id && item.kind === 'user');
    const item = c.items[index];
    if (item?.kind !== 'user' || text === item.text || (!text.trim() && !item.images.length)) return;

    const next = this.create(c.settings, c.meta.cwd);
    next.meta.mode = next.settings.mode;
    next.meta.transcriptPrefix = `${randomUUID()}:`;
    if (!this.ensureSession(next)) {
      const error = next.items.findLast((entry) => entry.kind === 'notice');
      this.retire(next);
      if (error?.kind === 'notice') this.emit(c, { type: 'notice', level: error.level, text: error.text });
      return;
    }

    if (c.busy) this.cutTurn(c);
    next.items = structuredClone(c.items.slice(0, index));
    next.meta.historyPending = next.items.some((entry) => entry.kind === 'user');
    if (next.meta.historyPending) next.meta.title = c.meta.title;
    this.selectConversation(pane, next);
    this.postState(next);
    this.dispatch(next, { text, images: item.images });
  }

  // ─────────────────────────── Mensajes de la vista ───────────────────────────

  async handle(msg: ViewToHost, reply = this.host.post): Promise<void> {
    const pane = msg.pane ?? 'primary';
    if (msg.type === 'ready') {
      if (pane === 'secondary' && !this.panes.secondary) {
        const primary = this.panes.primary.settings;
        const other = this.providers.find((p) => p.id !== primary.provider && this.isEnabled(p.id) && p.installed && p.available && p.loggedIn !== false);
        this.panes.secondary = this.create(this.settingsFor(other?.id ?? primary.provider));
      }
      const c = this.panes[pane];
      if (!c) return;
      this.postToPane(pane, { type: 'state', state: this.state(c) }, reply);
      this.postQuotas(!!this.quotaLoading);
      this.warmUp(c);
      return;
    }

    const c = this.panes[pane];
    if (!c) return;
    switch (msg.type) {
      case 'accounts-refresh':
        this.postAccounts();
        await Promise.all(this.enabledProviders().filter((p) => !this.accounts.get(p)?.pending).map((provider) => this.checkAccount(provider)));
        return;
      case 'account-action':
        await this.changeAccount(msg.provider, msg.action);
        return;
      case 'save-config': {
        await this.host.saveProviderConfig?.(msg.config);
        // Con otra API key, las sesiones de Gemini API se reabren (retoman el mismo historial).
        if (msg.config.geminiApiKey !== undefined) {
          for (const conv of this.conversations.values()) {
            if (conv.settings.provider !== 'gemini' || conv.busy || !conv.session) continue;
            conv.flushSave(this.store);
            conv.closeSession();
          }
        }
        await this.detect();
        const cfg = this.providerConfig();
        this.host.post({ type: 'providers', providers: this.providers });
        this.host.post({ type: 'config', config: cfg });
        const fallback = this.providers.find((x) => this.isEnabled(x.id) && x.installed && x.available)
          ?? (cfg.enabled[0] ? this.providers.find((x) => x.id === cfg.enabled[0]) : undefined);
        for (const pName of ['primary', 'secondary'] as const) {
          const conv = this.panes[pName];
          if (!conv) continue;
          if (!this.isEnabled(conv.settings.provider) && !conv.items.some((i) => i.kind === 'user') && fallback) {
            const next = this.create(this.settingsFor(fallback.id), conv.meta.cwd);
            this.selectConversation(pName, next);
            this.postState(next);
            this.warmUp(next);
          } else {
            this.fixSettings(conv);
            this.postSettings(conv);
            this.warmUp(conv);
          }
        }
        this.postQuotas(!!this.quotaLoading);
        return;
      }
      case 'redetect':
        await this.redetect();
        this.postQuotas(!!this.quotaLoading);
        return;
      case 'open-vscode-settings':
        this.host.openSettings?.();
        return;
      case 'skills-list':
        this.host.post({ type: 'skills', skills: await listSkills() });
        return;
      case 'skill-save':
        this.host.post({ type: 'skills', skills: await saveSkill(msg) });
        return;
      case 'skill-toggle':
        this.host.post({ type: 'skills', skills: await toggleSkillProvider(msg.id, msg.provider, msg.enabled) });
        return;
      case 'skill-delete':
        this.host.post({ type: 'skills', skills: await deleteSkill(msg.id) });
        return;
      case 'change-undo':
        this.postConversation(c, { type: 'changes', changes: await c.checkpoints.undo(msg.path) });
        return;
      case 'change-undo-all':
        this.postConversation(c, { type: 'changes', changes: await c.checkpoints.undoAll() });
        return;
      case 'change-keep':
        this.postConversation(c, { type: 'changes', changes: c.checkpoints.keep(msg.path) });
        return;
      case 'change-keep-all':
        this.postConversation(c, { type: 'changes', changes: c.checkpoints.keepAll() });
        return;
      case 'change-open': {
        const entry = c.checkpoints.getBefore(msg.path);
        if (!entry) return;
        if (this.host.openDiff && entry.before !== null) {
          this.host.openDiff(msg.path, entry.before.toString('utf8'), entry.absPath, entry.status === 'deleted');
        } else {
          this.host.openFile(entry.absPath);
        }
        return;
      }
      case 'edit-message':
        if (msg.conversationId === c.meta.id) this.editMessage(pane, c, msg.id, msg.text);
        return;
      case 'send': {
        if (c.settings.provider === 'agy2' || this.changingAccount(c.settings.provider)) return;
        if (!msg.message.text.trim() && !msg.message.images.length) return;
        if (c.busy && msg.interrupt) {
          if (this.childTasks.has(c)) return;
          this.cutTurn(c);
          c.meta.transcriptPrefix = `${randomUUID()}:`;
          c.meta.historyPending = !c.meta.nativeId || c.meta.historyPending === true;
        }
        if (c.busy) {
          c.queue.push({ ...msg.message, id: randomUUID() });
          this.postQueue(c);
        } else {
          this.dispatch(c, msg.message);
        }
        return;
      }

      case 'send-now': {
        const i = c.queue.findIndex((q) => q.id === msg.id);
        if (i < 0) return;
        const [m] = c.queue.splice(i, 1);
        this.postQueue(c);
        const inject = c.busy && this.capabilities(c).injectMidTurn;
        if (c.busy && !inject) {
          c.queue.unshift(m); // no se puede inyectar: vuelve el primero de la cola
          this.postQueue(c);
          return;
        }
        this.dispatch(c, { text: m.text, images: m.images }, inject);
        return;
      }

      case 'queue-edit': {
        const q = c.queue.find((x) => x.id === msg.id);
        if (q) q.text = msg.text;
        this.postQueue(c);
        return;
      }
      case 'queue-remove':
        c.queue = c.queue.filter((x) => x.id !== msg.id);
        this.postQueue(c);
        return;
      case 'queue-move': {
        const i = c.queue.findIndex((x) => x.id === msg.id);
        if (i < 0) return;
        const [m] = c.queue.splice(i, 1);
        c.queue.splice(Math.max(0, Math.min(msg.to, c.queue.length)), 0, m);
        this.postQueue(c);
        return;
      }

      case 'interrupt':
        if (c.busy) await c.session?.interrupt().catch(() => {});
        return;

      case 'permission': {
        // Permiso de una sesión hija (subagente de otra IA) mostrado aquí.
        const child = this.childRef(msg.id);
        if (child) child.conv.session?.answerPermission(child.id, msg.decision);
        else {
          const id = nativeItemId(c, msg.id);
          if (id !== undefined) c.session?.answerPermission(id, msg.decision);
        }
        return;
      }
      case 'answer': {
        const child = this.childRef(msg.id);
        const target = child?.conv ?? c;
        const id = child?.id ?? nativeItemId(c, msg.id);
        if (id === undefined) return;
        const reply = target.session?.answerQuestion(id, msg.answers);
        if (!reply) return;
        // La tarjeta ya muestra las respuestas: se envían sin burbuja de usuario.
        if (target.busy) { target.queue.unshift({ id: randomUUID(), text: reply, images: [] }); this.postQueue(target); }
        else this.dispatch(target, { text: reply, images: [] }, false, true);
        return;
      }

      case 'subagent-stop': {
        const t = this.tasks.get(msg.id);
        if (t) await this.stopTask(t);
        else {
          const id = nativeItemId(c, msg.id);
          if (id !== undefined) await c.session?.stopSubagent?.(id).catch(() => {});
        }
        return;
      }
      case 'task-stop': {
        const t = this.tasks.get(msg.id);
        if (t) { await this.stopTask(t); return; }
        const owner = this.conversations.get(msg.conversationId);
        await owner?.session?.stopTask?.(msg.id).catch(() => {});
        return;
      }
      case 'implement-plan':
        await this.implementPlan(pane, c);
        return;
      case 'file-search': {
        const files = (await this.host.findFiles?.(msg.query).catch(() => [])) ?? [];
        this.postToPane(pane, { type: 'files', requestId: msg.requestId, files }, reply);
        return;
      }
      case 'subagent-message': {
        // Subagente de otra IA: la corrección va directa a su sesión.
        const t = this.tasks.get(msg.id);
        if (t) {
          this.deliver(t.child, { text: msg.text, images: [] });
          this.emit(t.parent, { type: 'subagent-update', id: t.id, line: `↳ You: ${firstLine(msg.text)}` });
          return;
        }
        const card = c.items.find((i) => i.id === msg.id && i.kind === 'subagent');
        const title = card && card.kind === 'subagent' ? card.title : msg.id;
        // Ninguna IA soportada permite escribir al subagente directamente: va al agente principal.
        const text = `[Correction for the subagent “${title}”] ${msg.text}`;
        if (c.busy && this.capabilities(c).injectMidTurn) this.dispatch(c, { text, images: [] }, true);
        else if (c.busy) { c.queue.unshift({ id: randomUUID(), text, images: [] }); this.postQueue(c); }
        else this.dispatch(c, { text, images: [] });
        return;
      }

      case 'set-settings':
        await this.setSettings(pane, c, msg.settings);
        return;

      case 'new-conversation': {
        const next = this.create(c.settings);
        this.selectConversation(pane, next);
        this.postState(next);
        this.warmUp(next);
        return;
      }

      case 'open-conversation': {
        const request = ++this.openRequests[pane];
        if (msg.id === c.meta.id) return;
        let target = this.conversations.get(msg.id);
        if (!target) {
          const saved = await this.store.get(msg.id);
          if (this.panes[pane] !== c || this.openRequests[pane] !== request) return;
          target = this.conversations.get(msg.id);
          if (!target) {
            if (!saved) return;
            const settings = this.settingsFor(saved.meta.provider);
            if (saved.meta.model) settings.model = saved.meta.model;
            if (saved.meta.mode !== undefined) settings.mode = saved.meta.mode;
            saved.meta.historyPending ??= Boolean(saved.meta.recapPending || saved.meta.transcriptPrefix);
            delete saved.meta.recapPending;
            if (saved.meta.recovery?.kind === 'handoff') {
              // El relevo antiguo podía guardar una sesión que nunca recibió el resumen.
              delete saved.meta.nativeId;
              saved.meta.historyPending = true;
              saved.meta.transcriptPrefix = `${randomUUID()}:`;
            }
            target = new Conversation(saved.meta, settings);
            target.items = saved.items;
            target.queue = saved.queue ?? [];
            target.context = saved.context ?? null;
            target.startedAt = saved.meta.createdAt;
            this.conversations.set(target.meta.id, target);
          }
        }
        this.selectConversation(pane, target);
        this.postState(target);
        this.warmUp(target);
        return;
      }

      case 'history-query':
        this.postToPane(pane, { type: 'history', requestId: msg.requestId, results: this.store.query(msg.filter, c.meta.project) }, reply);
        return;
      case 'history-rename': {
        const title = msg.title.trim().slice(0, 120);
        if (!title) return;
        const live = this.conversations.get(msg.id);
        if (live) { live.meta.title = title; live.scheduleSave(this.store, true); }
        else await this.store.update(msg.id, { title });
        if (live) this.postState(live);
        return;
      }
      case 'history-favorite': {
        const live = this.conversations.get(msg.id);
        if (live) { live.meta.favorite = msg.favorite; live.scheduleSave(this.store, true); }
        else await this.store.update(msg.id, { favorite: msg.favorite });
        if (live) this.postState(live);
        return;
      }
      case 'history-delete': {
        const live = this.conversations.get(msg.id);
        const running = live && this.childTasks.get(live);
        if (running) await this.stopTask(running);
        // Sus subagentes también: su resultado ya no tiene adónde volver.
        for (const t of [...this.tasks.values()]) if (t.parent.meta.id === msg.id) { t.background = false; await this.stopTask(t); }
        this.mcpLinks.get(msg.id)?.dispose();
        this.mcpLinks.delete(msg.id);
        if (live) {
          live.stopSaving();
          live.closeSession();
          this.conversations.delete(msg.id);
        }
        await this.store.delete(msg.id);
        if (live) {
          for (const openPane of this.panesFor(live)) {
            const next = this.create(live.settings);
            this.panes[openPane] = next;
            this.postState(next);
            this.warmUp(next);
          }
        }
        return;
      }

      case 'quotas-refresh':
        await this.refreshQuotas();
        return;

      case 'compact':
        if (!c.session?.compact) return;
        await c.session.compact().catch((err) => this.emit(c, { type: 'notice', level: 'error', text: String((err as Error).message ?? err) }));
        return;

      case 'login': {
        const provider = msg.provider ?? c.settings.provider;
        if (provider === 'agy2') return;
        if (provider !== c.settings.provider) {
          if (this.adapters.get(provider)?.signIn) await this.changeAccount(provider, 'sign-in');
          else this.emit(c, { type: 'notice', level: 'info', text: `Sign in to ${PROVIDER_NAMES[provider]} from its terminal tool.` });
          return;
        }
        const s = this.ensureSession(c);
        if (!s?.login) {
          const p = this.providers.find((x) => x.id === provider);
          this.emit(c, { type: 'notice', level: 'info', text: `Sign in from a terminal: ${p?.installHint ?? ''}` });
          return;
        }
        await s.login().catch((err) => this.emit(c, { type: 'notice', level: 'error', text: `Sign-in failed: ${(err as Error).message ?? err}` }));
        return;
      }

      case 'install': {
        const p = this.providers.find((x) => x.id === msg.provider);
        if (p?.installHint && /^(curl|npm|pipx|uv|brew)\b/.test(p.installHint)) this.host.install(msg.provider, p.installHint);
        return;
      }

      case 'open-file':
        this.host.openFile(msg.path, msg.line);
        return;
      case 'copy':
        this.host.copy(msg.text);
        return;
      case 'open-in-editor':
        this.host.openInEditor();
        return;
    }
  }

  // ─────────────────────────── Subagentes de otras IAs (`delegate`) ───────────────────────────

  /** Enlace MCP de la conversación (solo las principales: un subagente no delega a su vez). */
  private mcpLink(c: Conversation): McpLink | undefined {
    if (!this.mcp?.ready || c.meta.parentId) return undefined;
    const bridge = this.host.mcpBridge?.();
    let link = this.mcpLinks.get(c.meta.id);
    if (!link) {
      // La conversación puede cambiar de objeto (al reabrirla desde el historial): se busca por id.
      const id = c.meta.id;
      const conv = () => this.conversations.get(id) ?? c;
      link = this.mcp.register({
        tools: () => this.delegateTools(conv()),
        call: (name, args, signal) => this.onToolCall(conv(), name, args, signal),
      });
      this.mcpLinks.set(id, link);
    }
    return { url: link.url, bridge: bridge ? { ...bridge, args: [...bridge.args, link.url] } : { command: '', args: [], env: {} } };
  }

  private delegateTools(c: Conversation): McpTool[] {
    const available = this.delegateProviders();
    const agents = available.map((id) => {
      const models = (this.adapters.get(id)?.models() ?? []).filter((m) => m.id !== 'default' && !m.older).slice(0, 8).map((m) => m.id);
      const me = id === c.settings.provider ? ' (the same AI as you)' : '';
      return `- ${DELEGATE_NAMES[id]}: ${PROVIDER_NAMES[id]}${me}${models.length ? `; models: ${models.join(', ')}` : ''}`;
    });
    return [{
      name: 'delegate',
      description: [
        'Hand a task to another AI coding agent, which runs as your subagent in this same project folder with the user\'s own subscription.',
        'It can read and edit files and run commands, with the same permission mode as you. The user sees its progress and can stop or correct it.',
        'The subagent does NOT see this conversation: write a complete, self-contained task (goal, relevant files, constraints, what to report back).',
        'By default the call waits and returns the subagent\'s final answer and the files it changed.',
        'With background=true it returns at once; when the subagent finishes, its result is sent to you automatically as a new message in this conversation (do not poll, sleep or wait for it).',
        'Use it to get a second opinion, to parallelise independent work, or to use another model\'s strengths.',
        '',
        'Available agents:',
        ...agents,
      ].join('\n'),
      inputSchema: {
        type: 'object',
        properties: {
          agent: { type: 'string', enum: available.map((id) => DELEGATE_NAMES[id]), description: 'Which AI runs the task.' },
          task: { type: 'string', description: 'The complete, self-contained instructions for the subagent.' },
          title: { type: 'string', description: 'A short label for the user (3-6 words).' },
          model: { type: 'string', description: 'Optional model id for that agent (see the list). Omit to use its default.' },
          effort: { type: 'string', description: 'Optional reasoning effort, e.g. low, medium, high.' },
          background: { type: 'boolean', description: 'Run without waiting; you will be told when it finishes. Default false.' },
        },
        required: ['agent', 'task'],
        additionalProperties: false,
      },
    }];
  }

  private delegateProviders(): ActiveProviderId[] {
    return this.enabledProviders().filter((id) => this.providers.some((p) => p.id === id && p.installed && p.available));
  }

  private async onToolCall(c: Conversation, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<McpToolResult> {
    if (name !== 'delegate') return { text: `Unknown tool: ${name}`, isError: true };
    if (!c.settings.subagents) return { text: 'The user has turned subagents off for this conversation (the “Subagents” switch). Do the work yourself.', isError: true };
    const wanted = String(args.agent ?? args.provider ?? '').toLowerCase().trim();
    const provider = PROVIDERS.find((id) => DELEGATE_NAMES[id] === wanted || id === wanted || PROVIDER_NAMES[id].toLowerCase() === wanted);
    const status = provider && this.providers.find((p) => p.id === provider);
    if (!provider || !status?.installed || !status.available) {
      const ok = this.delegateProviders().map((id) => DELEGATE_NAMES[id]);
      return { text: `“${wanted}” is not available. Use one of: ${ok.join(', ')}.`, isError: true };
    }
    const task = String(args.task ?? '').trim();
    if (!task) return { text: 'The task is empty.', isError: true };
    const t = this.startTask(c, provider, {
      task,
      title: String(args.title ?? '').trim() || makeTitle(task),
      model: typeof args.model === 'string' ? args.model.trim() : '',
      effort: typeof args.effort === 'string' ? args.effort.trim() : '',
      background: args.background === true || args.background === 'true',
    });
    if (!t) return { text: `${PROVIDER_NAMES[provider]} could not be started.`, isError: true };
    if (t.background) {
      return { text: `Started ${PROVIDER_NAMES[provider]} in the background (task ${t.id}, “${t.title}”). Its result will arrive as a new message in this conversation when it finishes; carry on with other work or end your turn.` };
    }
    return new Promise<McpToolResult>((resolve) => {
      t.resolve = resolve;
      const limit = MAX_FOREGROUND_MS[c.settings.provider];
      const timer = limit ? setTimeout(() => this.toBackground(t), limit) : undefined;
      const onAbort = () => { if (t.resolve) void this.stopTask(t); };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
      t.onSettled = () => clearTimeout(timer);
    });
  }

  private startTask(
    parent: Conversation,
    provider: ProviderId,
    o: { task: string; title: string; model: string; effort: string; background: boolean },
  ): DelegateTask | undefined {
    const settings = this.settingsFor(provider);
    settings.subagents = parent.settings.subagents;
    if (o.model) settings.model = o.model;
    if (o.effort) settings.effort = o.effort;
    // Mismos permisos que la principal: el modo de la misma familia (sin permisos → sin permisos).
    const kind = this.capabilities(parent).modes.find((m) => m.id === parent.settings.mode)?.kind;
    const childModes = this.adapters.get(provider)?.modes() ?? [];
    const same = childModes.find((m) => m.kind === kind);
    if (same) settings.mode = same.id;
    else if (kind !== 'bypass') settings.mode = childModes.find((m) => m.kind === 'ask')?.id ?? settings.mode;

    const child = this.create(settings, parent.meta.cwd);
    child.meta.parentId = parent.meta.id;
    const t: DelegateTask = {
      id: `delegate-${randomUUID()}`,
      parent,
      child,
      title: o.title,
      background: o.background,
      startedAt: Date.now(),
      start: child.items.length,
      done: false,
      seen: new Set(),
      text: { id: '', value: '' },
    };
    this.tasks.set(t.id, t);
    this.childTasks.set(child, t);
    const model = settings.model !== 'default' ? (this.adapters.get(provider)?.models().find((m) => m.id === settings.model)?.name ?? settings.model) : undefined;
    this.emit(parent, {
      type: 'subagent-start', id: t.id, title: o.title, prompt: o.task,
      delegate: { provider, model, childId: child.meta.id, background: o.background },
    });
    const parentName = PROVIDER_NAMES[parent.settings.provider];
    this.dispatch(child, {
      text: `[Task from ${parentName}, the main agent of this conversation. Do the work, then finish with a short report of what you did, what you found and which files you changed.]\n\n${o.task}`,
      images: [],
    });
    if (!child.session) {
      this.finishTask(t, 'failed', `${PROVIDER_NAMES[provider]} could not be started.`);
      return undefined;
    }
    child.meta.title = `${o.title} · subagent`;
    this.postTasks();
    return t;
  }

  /** Lo que hace la sesión hija se refleja en su tarjeta; permisos y preguntas salen en la principal. */
  private forward(t: DelegateTask, e: AgentEvent) {
    const p = t.parent;
    const flushText = () => {
      if (t.text.value.trim()) this.emit(p, { type: 'subagent-update', id: t.id, line: firstLine(t.text.value) });
      t.text = { id: '', value: '' };
    };
    switch (e.type) {
      case 'text-delta':
        if (t.text.id !== e.id) { flushText(); t.text.id = e.id; }
        t.text.value += e.text;
        return;
      case 'tool-start':
        if (e.parent || t.seen.has(e.id) || isDelegateTool(e.name, e.title)) return;
        // Claude anuncia la herramienta antes de tener su entrada: se espera a la versión completa.
        if (!e.title && (!e.input || (typeof e.input === 'object' && !Object.keys(e.input).length))) return;
        t.seen.add(e.id);
        flushText();
        this.emit(p, { type: 'subagent-update', id: t.id, line: toolSummary(e.name, e.input, e.title) });
        return;
      case 'subagent-start':
        this.emit(p, { type: 'subagent-update', id: t.id, line: `Subagent · ${e.title}` });
        return;
      case 'permission-request':
        this.emit(p, { ...e, id: `${CHILD_PREFIX}${t.child.meta.id}:${e.id}`, title: `${PROVIDER_NAMES[t.child.settings.provider]} subagent · ${e.title}` });
        if (t.background || !this.panesFor(p).length) {
          this.host.notify?.(`${PROVIDER_NAMES[t.child.settings.provider]} subagent needs your approval: ${e.title}`, p.meta.id, 'warn');
        }
        return;
      case 'permission-resolved':
        this.emit(p, { ...e, id: `${CHILD_PREFIX}${t.child.meta.id}:${e.id}` });
        return;
      case 'question':
        this.emit(p, { ...e, id: `${CHILD_PREFIX}${t.child.meta.id}:${e.id}` });
        return;
      case 'question-answered':
        this.emit(p, { ...e, id: `${CHILD_PREFIX}${t.child.meta.id}:${e.id}` });
        return;
      case 'notice':
        if (e.level !== 'info') this.emit(p, { type: 'subagent-update', id: t.id, line: `⚠ ${firstLine(e.text)}` });
        return;
      default:
        return;
    }
  }

  private childRef(id: string): { conv: Conversation; id: string } | undefined {
    if (!id.startsWith(CHILD_PREFIX)) return undefined;
    const rest = id.slice(CHILD_PREFIX.length);
    const i = rest.indexOf(':');
    const conv = [...this.childTasks.keys()].find((c) => c.meta.id === rest.slice(0, i)) ?? this.conversations.get(rest.slice(0, i));
    return conv ? { conv, id: rest.slice(i + 1) } : undefined;
  }

  private finishTask(t: DelegateTask, status: 'completed' | 'failed' | 'stopped', error?: string) {
    if (t.done) return;
    t.done = true;
    this.tasks.delete(t.id);
    this.childTasks.delete(t.child);
    const name = PROVIDER_NAMES[t.child.settings.provider];
    const report = taskReport(t.child.items.slice(t.start));
    const errText = error ?? report.error;
    this.emit(t.parent, { type: 'subagent-end', id: t.id, status, result: report.text || (status === 'failed' ? errText ?? '' : '') });
    t.parent.scheduleSave(this.store, true);

    const files = report.files.length ? `\n\nFiles changed:\n${report.files.map((f) => `- ${f}`).join('\n')}` : '';
    const body = status === 'completed'
      ? `${report.text || '(The subagent finished without a final message.)'}${files}`
      : status === 'stopped'
        ? `The user stopped the ${name} subagent.${report.text ? `\n\nWhat it had said so far:\n${report.text}` : ''}${files}`
        : `The ${name} subagent failed${errText ? `: ${errText}` : '.'}${report.text ? `\n\n${report.text}` : ''}${files}`;

    const word = status === 'completed' ? 'finished' : status;
    this.host.notify?.(`${name} subagent ${word}: ${t.title}`, t.parent.meta.id, status === 'failed' ? 'warn' : 'info');

    t.onSettled?.();
    if (t.resolve) t.resolve({ text: body, isError: status === 'failed' });
    else if (t.background && status !== 'stopped') {
      // La IA principal se reactiva con el resultado (como al acabar una tarea en segundo plano en Claude Code).
      this.deliver(t.parent, {
        text: `[Background task ${word}] The ${name} subagent “${t.title}” has ${word}. Review its result and continue.\n\n${body}`,
        images: [],
        notice: `${name} subagent ${word} in the background: “${t.title}”. Result sent to ${PROVIDER_NAMES[t.parent.settings.provider]}.`,
      });
    }
    // El proceso hijo se cierra (la conversación queda en el historial y se puede retomar).
    if (!this.panesFor(t.child).length) {
      t.child.flushSave(this.store);
      t.child.closeSession();
      this.conversations.delete(t.child.meta.id);
    }
    this.postTasks();
  }

  /** La IA principal no puede esperar más: la tarea sigue en segundo plano y su resultado llegará como mensaje. */
  private toBackground(t: DelegateTask) {
    if (t.done || !t.resolve) return;
    const resolve = t.resolve;
    t.resolve = undefined;
    t.background = true;
    this.emit(t.parent, { type: 'subagent-update', id: t.id, line: 'Continuing in the background…' });
    resolve({
      text: `The ${PROVIDER_NAMES[t.child.settings.provider]} subagent is still working, so it continues in the background (task ${t.id}, “${t.title}”). Its result will arrive as a new message in this conversation when it finishes; do not wait or poll for it.`,
    });
  }

  private async stopTask(t: DelegateTask) {
    if (t.done) return;
    const child = t.child;
    this.finishTask(t, 'stopped');
    if (child.busy) await child.session?.interrupt().catch(() => {});
  }

  /** Envía un mensaje a una conversación: ahora mismo si se puede, si no el primero de la cola. */
  private deliver(c: Conversation, msg: UserMessage & { notice?: string }) {
    if (!c.meta.recovery) {
      if (!c.busy) return this.dispatch(c, msg);
      if (this.capabilities(c).injectMidTurn) return this.dispatch(c, msg, true);
    }
    c.queue.unshift({ ...msg, id: randomUUID() });
    this.postQueue(c);
  }

  private taskList(): TaskInfo[] {
    const out: TaskInfo[] = [];
    for (const t of this.tasks.values()) {
      out.push({
        id: t.id, conversationId: t.parent.meta.id, conversationTitle: t.parent.meta.title, title: t.title,
        provider: t.child.settings.provider, kind: 'delegate', startedAt: t.startedAt,
      });
    }
    for (const c of this.conversations.values()) {
      for (const b of c.background) {
        out.push({
          id: b.id, conversationId: c.meta.id, conversationTitle: c.meta.title, title: b.title,
          provider: c.settings.provider, kind: 'background', startedAt: b.startedAt,
        });
      }
    }
    return out.sort((a, b) => a.startedAt - b.startedAt);
  }

  private postTasks() {
    this.host.post({ type: 'tasks', tasks: this.taskList() });
  }

  // ─────────────────────────── Otros ───────────────────────────

  /** "Implement plan" tras un plan de Codex: sale del modo Plan y pide implementarlo. */
  private async implementPlan(pane: ChatPaneId, c: Conversation) {
    const modes = this.capabilities(c).modes;
    const cur = modes.find((m) => m.id === c.settings.mode);
    if (cur?.kind === 'plan' || cur?.kind === 'readonly') {
      const target = modes.find((m) => m.kind === 'ask') ?? modes.find((m) => m.kind !== 'plan' && m.kind !== 'readonly' && m.kind !== 'bypass');
      if (target) await this.setSettings(pane, c, { mode: target.id });
    }
    if (this.panes[pane] === c) {
      await this.handle({ type: 'send', pane, message: { text: 'Implement the plan.', images: [] } });
    }
  }

  /** Aviso (una vez por ventana y nivel) al acercarse al límite de una cuota. */
  private warnQuota(q: QuotaInfo) {
    if (q.status !== 'ok') return;
    for (const w of q.windows) {
      if (w.utilization == null) continue;
      const level = QUOTA_WARN_LEVELS.find((l) => w.utilization! >= l);
      if (!level || w.utilization >= 100) continue;
      const key = `${q.provider}:${w.id}:${w.resetsAt ?? ''}`;
      if (this.quotaWarned.has(`${key}:${level}`) || (level === 80 && this.quotaWarned.has(`${key}:95`))) continue;
      this.quotaWarned.add(`${key}:${level}`);
      this.host.saveQuotaWarnings?.([...this.quotaWarned].slice(-100));
      const at = w.resetsAt ? ` It resets ${fmtWhen(w.resetsAt)}.` : '';
      const text = `${PROVIDER_NAMES[q.provider]}: ${Math.round(w.utilization)}% of your ${w.label} limit used.${at}`;
      const matches = [...new Set(Object.values(this.panes))].filter((c) => c.settings.provider === q.provider);
      for (const c of matches) this.emit(c, { type: 'notice', level: 'warn', text });
      this.host.notify?.(text, (matches[0] ?? this.panes.primary).meta.id, 'warn');
    }
  }

  get missingProviders(): boolean {
    return this.providers.some((p) => this.isEnabled(p.id) && !p.installed);
  }

  /** Vuelve a buscar las herramientas (tras instalar una). */
  async redetect(): Promise<void> {
    await this.detect();
    this.host.post({ type: 'providers', providers: this.providers });
    for (const c of new Set(Object.values(this.panes))) this.warmUp(c);
  }

  /** Al salir de una conversación: si no trabaja, se cierra su proceso (se puede retomar). */
  private retire(c: Conversation) {
    // Con subagentes en marcha (o siendo uno) sigue viva: su resultado tiene que llegar.
    if (this.panesFor(c).length || c.busy || c.background.length || this.childTasks.has(c) || [...this.tasks.values()].some((t) => t.parent === c)) return;
    c.flushSave(this.store);
    c.closeSession();
    this.conversations.delete(c.meta.id);
  }

  /** Corrige modelo, effort y modo si la IA no los admite. */
  private fixSettings(c: Conversation) {
    const caps = this.capabilities(c);
    const models = this.models(c);
    const s = c.settings;
    if (models.length && s.model !== 'default' && !models.some((m) => m.id === s.model)) {
      s.model = models.some((m) => m.id === 'default') ? 'default' : models[0].id;
    }
    const model = models.find((m) => m.id === s.model);
    const efforts = model?.efforts.length ? model.efforts : (caps.efforts ?? []);
    if (efforts.length && !efforts.includes(s.effort)) {
      s.effort = model?.defaultEffort && efforts.includes(model.defaultEffort) ? model.defaultEffort : efforts.includes('medium') ? 'medium' : efforts[0];
    }
    if (s.speed && !(model?.speeds ?? []).some((x) => x.id === s.speed)) s.speed = '';
    if (s.ultracode && !model?.ultracode && models.length) s.ultracode = false;
    if (caps.modes.length && !caps.modes.some((m) => m.id === s.mode)) {
      const defaultMode = this.adapter(c)?.defaults().mode ?? '';
      const fallback = caps.modes.find((m) => m.id === defaultMode && m.kind !== 'bypass')
        ?? caps.modes.find((m) => m.kind !== 'bypass');
      s.mode = fallback?.id ?? defaultMode;
    }
  }

  private async setSettings(pane: ChatPaneId, c: Conversation, patch: Partial<SessionSettings>): Promise<Conversation | undefined> {
    if (patch.provider === 'agy2') return undefined;
    if (patch.provider && patch.provider !== c.settings.provider) return this.switchProvider(c, patch.provider);
    const caps = this.capabilities(c);
    const nextMode = patch.mode ? caps.modes.find((m) => m.id === patch.mode) : undefined;
    const curMode = caps.modes.find((m) => m.id === c.settings.mode);
    if (nextMode?.kind === 'bypass' && curMode?.kind !== 'bypass') {
      const confirmed = await this.host.confirmBypass(c.meta.cwd);
      if (this.panes[pane] !== c) return;
      if (!confirmed) {
        this.postSettings(c);
        return;
      }
    }
    const prev = c.settings;
    const next = { ...prev, ...patch };
    // Algunos cambios exigen reiniciar el proceso de la IA (se retoma la misma conversación).
    if (c.session && this.adapter(c)?.restartFor?.(prev, next)) {
      if (c.busy) {
        this.emit(c, { type: 'notice', level: 'warn', text: 'Stop the current turn before changing this.' });
        this.postSettings(c);
        return;
      }
      c.settings = next;
      this.fixSettings(c);
      if (c.meta.mode !== undefined) {
        c.meta.mode = c.settings.mode;
        c.scheduleSave(this.store);
      }
      this.host.saveDefaults(c.settings);
      c.closeSession();
      this.postSettings(c);
      this.ensureSession(c);
      return;
    }
    c.settings = next;
    if (patch.model) c.meta.model = patch.model;
    this.fixSettings(c);
    if (c.meta.mode !== undefined && c.meta.mode !== c.settings.mode) {
      c.meta.mode = c.settings.mode;
      c.scheduleSave(this.store);
    }
    this.host.saveDefaults(c.settings);
    this.postSettings(c);
    const changed: Partial<SessionSettings> = {};
    for (const k of Object.keys(c.settings) as (keyof SessionSettings)[]) {
      if (c.settings[k] !== prev[k]) (changed as Record<string, unknown>)[k] = c.settings[k];
    }
    if (c.session && Object.keys(changed).length) {
      await c.session.applySettings(changed).catch((err) =>
        this.emit(c, { type: 'notice', level: 'warn', text: `Could not apply the change: ${(err as Error).message ?? err}` }),
      );
    }
    return c;
  }

  async dispose(): Promise<void> {
    for (const c of this.conversations.values()) {
      c.scheduleSave(this.store, true);
      c.closeSession();
    }
    await this.store.flush();
  }
}

function scopeEvent(event: AgentEvent, prefix?: string): AgentEvent {
  if (!prefix || !('id' in event)) return event;
  if (event.type === 'tool-start' && event.parent) {
    return { ...event, id: prefix + event.id, parent: prefix + event.parent };
  }
  return { ...event, id: prefix + event.id };
}

function nativeItemId(conversation: Conversation, id: string): string | undefined {
  const prefix = conversation.meta.transcriptPrefix;
  if (!prefix) return id;
  if (id.startsWith(prefix)) return id.slice(prefix.length);
  return undefined;
}

export function makeTitle(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 60 ? t.slice(0, 57).trimEnd() + '…' : t;
}

function mergeWindows<T extends { id: string }>(a: T[], b: T[]): T[] {
  const m = new Map(a.map((w) => [w.id, w]));
  for (const w of b) m.set(w.id, w);
  return [...m.values()];
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Timed out')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

function firstLine(t: string): string {
  const l = t.trim().split('\n').find((x) => x.trim()) ?? '';
  return l.length > 140 ? l.slice(0, 139) + '…' : l;
}

function fmtWhen(ms: number): string {
  const d = new Date(ms);
  const sameDay = new Date().toDateString() === d.toDateString();
  return sameDay
    ? `at ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
    : `on ${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`;
}

const MAX_RESULT_CHARS = 30_000;

/** Respuesta final, archivos tocados y error de una sesión hija (lo que devuelve `delegate`). */
export function taskReport(items: TranscriptItem[]): { text: string; files: string[]; error?: string } {
  // La respuesta es lo que dijo la IA después de su última herramienta (o todo, si no usó ninguna).
  let lastTool = -1;
  items.forEach((it, i) => { if (it.kind === 'tool' || it.kind === 'subagent') lastTool = i; });
  const after = items.slice(lastTool + 1).filter((i) => i.kind === 'assistant').map((i) => (i as { text: string }).text.trim()).filter(Boolean);
  const all = items.filter((i) => i.kind === 'assistant').map((i) => (i as { text: string }).text.trim()).filter(Boolean);
  let text = (after.length ? after : all.slice(-1)).join('\n\n');
  if (text.length > MAX_RESULT_CHARS) text = '…' + text.slice(-MAX_RESULT_CHARS);
  const files = new Set<string>();
  for (const it of items) {
    if (it.kind !== 'tool' || it.status === 'error') continue;
    for (const d of it.diffs ?? []) files.add(d.path);
    const i = (it.input ?? {}) as Record<string, unknown>;
    if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(it.name) && typeof i.file_path === 'string') files.add(i.file_path);
  }
  const err = [...items].reverse().find((i) => i.kind === 'notice' && i.level === 'error') as { text: string } | undefined;
  return { text, files: [...files], error: err?.text };
}
