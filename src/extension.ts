import * as path from 'node:path';
import * as vscode from 'vscode';
import { AcpAdapter, AGY_SPEC, GEMINI_CLI_SPEC, OPENCODE_SPEC, QWEN_SPEC, VIBE_SPEC } from './adapters/acp';
import { ClaudeAdapter } from './adapters/claude';
import { CodexAdapter } from './adapters/codex';
import { GeminiApiAdapter } from './adapters/gemini-api';
import { OpenAiCompatAdapter } from './adapters/openai-compat';
import type { AdapterCache, AgentAdapter } from './adapters/types';
import { McpServer } from './delegate/mcp-server';
import { HistoryStore } from './history';
import { SessionManager } from './session-manager';
import type { ActiveProviderId, ProviderConfig, ProviderId, QuotaInfo, SessionSettings } from './shared/protocol';
import { PROVIDER_NAMES, PROVIDERS } from './shared/protocol';
import { AgentsViewProvider } from './view';

const PATH_KEYS: Partial<Record<ActiveProviderId, string>> = {
  claude: 'claudePath',
  codex: 'codexPath',
  agy: 'agyPath',
  geminicli: 'geminiCliPath',
  qwen: 'qwenPath',
  vibe: 'vibePath',
  opencode: 'opencodePath',
};

const GEMINI_SECRET = 'agentsCode.geminiApiKey';
const OPENAI_SECRET = 'agentsCode.openaiApiKey';

const DEFAULTS: SessionSettings = {
  provider: 'claude',
  model: 'default',
  effort: 'medium',
  mode: 'default',
  thinking: true,
  subagents: true,
  speed: '',
  ultracode: false,
};

let manager: SessionManager | undefined;

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const cfg = () => vscode.workspace.getConfiguration('agentsCode');
  const state = ctx.globalState;
  const agyPath = () => cfg().get<string>('agyPath') || undefined;
  const agyEnv = () => {
    const compact = cfg().get<string>('agyAutoCompact')?.trim();
    return compact ? { AGY_CLI_AUTO_COMPACT_OVERRIDE: compact } : undefined;
  };
  // Las API keys se guardan en el almacén de secretos de VS Code, nunca en settings.json.
  let geminiKey = (await ctx.secrets.get(GEMINI_SECRET))?.trim() || '';
  const envGeminiKey = () => (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  const getGeminiKey = () => geminiKey || envGeminiKey() || undefined;
  let openaiKey = (await ctx.secrets.get(OPENAI_SECRET))?.trim() || '';
  const envOpenaiKey = () => (process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
  const getOpenaiKey = () => openaiKey || envOpenaiKey() || undefined;
  ctx.subscriptions.push(ctx.secrets.onDidChange(async (e) => {
    if (e.key === GEMINI_SECRET) geminiKey = (await ctx.secrets.get(GEMINI_SECRET))?.trim() || '';
    if (e.key === OPENAI_SECRET) openaiKey = (await ctx.secrets.get(OPENAI_SECRET))?.trim() || '';
  }));

  const adapters = new Map<ProviderId, AgentAdapter>([
    ['claude', new ClaudeAdapter(() => cfg().get<string>('claudePath') || undefined, () => import('@anthropic-ai/claude-agent-sdk').then((m) => m.query))],
    ['codex', new CodexAdapter(() => cfg().get<string>('codexPath') || undefined)],
    ['agy', new AcpAdapter(AGY_SPEC, agyPath, undefined, agyEnv)],
    ['gemini', new GeminiApiAdapter({ getKey: getGeminiKey, storageDir: () => ctx.globalStorageUri.fsPath })],
    ['geminicli', new AcpAdapter(GEMINI_CLI_SPEC, () => cfg().get<string>('geminiCliPath') || undefined)],
    ['qwen', new AcpAdapter(QWEN_SPEC, () => cfg().get<string>('qwenPath') || undefined)],
    ['openai', new OpenAiCompatAdapter({
      getBaseUrl: () => cfg().get<string>('openaiBaseUrl') || undefined,
      getKey: getOpenaiKey,
      getDefaultModel: () => cfg().get<string>('openaiModel') || undefined,
      storageDir: () => ctx.globalStorageUri.fsPath,
    })],
    ['vibe', new AcpAdapter(VIBE_SPEC, () => cfg().get<string>('vibePath') || undefined)],
    ['opencode', new AcpAdapter(OPENCODE_SPEC, () => cfg().get<string>('opencodePath') || undefined)],
  ]);
  for (const [id, a] of adapters) a.restore(state.get<AdapterCache>(`cache.${id}`) ?? {});

  const store = new HistoryStore();
  let view!: AgentsViewProvider;
  const mcp = new McpServer();
  ctx.subscriptions.push({ dispose: () => mcp.close() });
  const files = new FileIndex();

  const diffContents = new Map<string, string>();
  const diffEmitter = new vscode.EventEmitter<vscode.Uri>();
  ctx.subscriptions.push(
    diffEmitter,
    vscode.workspace.registerTextDocumentContentProvider('agents-code-diff', {
      onDidChange: diffEmitter.event,
      provideTextDocumentContent: (uri) => diffContents.get(uri.toString()) ?? '',
    }),
  );

  const mgr = new SessionManager(adapters, store, {
    post: (m) => view.post(m),
    cwd: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.env.HOME ?? '/',
    defaults: () => ({ ...DEFAULTS, ...state.get<Partial<SessionSettings>>('defaults') }),
    providerDefaults: (p) => state.get<Partial<SessionSettings>>(`defaults.${p}`),
    saveDefaults: (s) => {
      // Los modos sin permisos nunca se guardan como modo por defecto.
      const bypass = adapters.get(s.provider)?.modes().find((m) => m.id === s.mode)?.kind === 'bypass';
      const saved = bypass ? { ...s, mode: state.get<Partial<SessionSettings>>(`defaults.${s.provider}`)?.mode ?? '' } : s;
      void state.update('defaults', saved);
      void state.update(`defaults.${s.provider}`, { model: saved.model, effort: saved.effort, mode: saved.mode });
    },
    saveAdapterCache: (p) => void state.update(`cache.${p}`, adapters.get(p)?.snapshot()),
    saveQuota: (q) => void state.update(`quota.${q.provider}`, q),
    savedQuotas: () => PROVIDERS.map((p) => state.get<QuotaInfo>(`quota.${p}`)).filter((q): q is QuotaInfo => !!q),
    confirmBypass: async (cwd) => {
      const ok = state.get<string[]>('bypassFolders') ?? [];
      if (ok.includes(cwd)) return true;
      const yes = 'Enable';
      const r = await vscode.window.showWarningMessage(
        `Turn off permission checks in ${cwd}?`,
        { modal: true, detail: 'The AI will run commands and edit files without asking. Only use this in folders you trust. You will only be asked once per folder.' },
        yes,
      );
      if (r !== yes) return false;
      await state.update('bypassFolders', [...ok, cwd]);
      return true;
    },
    accent: () => cfg().get<string>('accentColor') || '',
    openFile: (p, line) => {
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
      const uri = vscode.Uri.file(path.isAbsolute(p) ? p : path.join(root, p));
      const pos = line ? new vscode.Position(Math.max(0, line - 1), 0) : undefined;
      void vscode.window.showTextDocument(uri, { preview: true, selection: pos ? new vscode.Range(pos, pos) : undefined });
    },
    openDiff: (title, before, afterAbsPath, deleted) => {
      const clean = title.replace(/^\/+/, '');
      const beforeUri = vscode.Uri.from({ scheme: 'agents-code-diff', path: `/before/${clean}` });
      diffContents.set(beforeUri.toString(), before ?? '');
      diffEmitter.fire(beforeUri);
      let afterUri: vscode.Uri;
      if (deleted) {
        afterUri = vscode.Uri.from({ scheme: 'agents-code-diff', path: `/after/${clean}` });
        diffContents.set(afterUri.toString(), '');
        diffEmitter.fire(afterUri);
      } else {
        afterUri = vscode.Uri.file(afterAbsPath);
      }
      void vscode.commands.executeCommand('vscode.diff', beforeUri, afterUri, `${path.basename(title)} (AI)`);
    },
    openUrl: (url) => void vscode.env.openExternal(vscode.Uri.parse(url)),
    copy: (t) => void vscode.env.clipboard.writeText(t),
    openInEditor: () => view.openInEditor(),
    install: (p, command) => {
      const term = vscode.window.createTerminal({ name: `Install ${p}` });
      term.show();
      term.sendText(command, false); // sin Enter: el usuario lo revisa y lo ejecuta
      void vscode.window.showInformationMessage('Review the command in the terminal and press Enter to install. Then run “Agents Code: Detect AIs again”.');
    },
    runAccountLogin: (provider, bin, args) => new Promise<void>((resolve, reject) => {
      const terminal = vscode.window.createTerminal({ name: `Sign in to ${PROVIDER_NAMES[provider]}`, shellPath: bin, shellArgs: args });
      const subscription = vscode.window.onDidCloseTerminal((closed) => {
        if (closed !== terminal) return;
        subscription.dispose();
        if (closed.exitStatus?.code === 0) resolve();
        else reject(new Error('Sign-in was cancelled or failed. Check the terminal and try again.'));
      });
      ctx.subscriptions.push(subscription);
      terminal.show();
    }),
    notify: (text, conversationId, level = 'info') => {
      const show = level === 'warn' ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
      void show(text, 'Open').then((r) => {
        if (r !== 'Open') return;
        view.reveal();
        void mgr.handle({ type: 'open-conversation', id: conversationId });
      });
    },
    // Puente MCP stdio → HTTP: el propio binario de VS Code hace de Node.
    mcpBridge: () => ({
      command: process.execPath,
      args: [vscode.Uri.joinPath(ctx.extensionUri, 'dist', 'mcp-bridge.js').fsPath],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    }),
    findFiles: (q) => files.search(q),
    quotaWarnings: () => state.get<string[]>('quotaWarnings') ?? [],
    saveQuotaWarnings: (keys) => void state.update('quotaWarnings', keys),
    providerConfig: (): ProviderConfig => {
      const c = cfg();
      const inspected = c.inspect<ActiveProviderId[]>('enabledProviders');
      const hasExplicitSetting = inspected?.globalValue !== undefined
        || inspected?.workspaceValue !== undefined
        || inspected?.workspaceFolderValue !== undefined;
      const setupDone = hasExplicitSetting || state.get<boolean>('setupDone') === true;
      const rawEnabled = hasExplicitSetting
        ? (c.get<ActiveProviderId[]>('enabledProviders') ?? [])
        : (state.get<ActiveProviderId[]>('enabledProviders') ?? (setupDone ? [...PROVIDERS] : []));
      const enabled = rawEnabled.filter((id): id is ActiveProviderId => PROVIDERS.includes(id));
      const paths: Partial<Record<ActiveProviderId, string>> = {};
      for (const id of PROVIDERS) {
        const key = PATH_KEYS[id];
        const val = key ? c.get<string>(key)?.trim() : undefined;
        if (val) paths[id] = val;
      }
      const activeKey = getGeminiKey();
      const activeOpenaiKey = getOpenaiKey();
      return {
        enabled,
        paths,
        setupDone,
        agyAutoCompact: c.get<string>('agyAutoCompact')?.trim() ?? '',
        geminiApiKeySet: !!activeKey,
        geminiApiKeyHint: activeKey ? activeKey.slice(-4) : undefined,
        geminiApiKeySource: geminiKey ? 'settings' : activeKey ? 'env' : undefined,
        openaiBaseUrl: c.get<string>('openaiBaseUrl')?.trim() ?? '',
        openaiModel: c.get<string>('openaiModel')?.trim() ?? '',
        openaiApiKeySet: !!activeOpenaiKey,
        openaiApiKeyHint: activeOpenaiKey ? activeOpenaiKey.slice(-4) : undefined,
        openaiApiKeySource: openaiKey ? 'settings' : activeOpenaiKey ? 'env' : undefined,
      };
    },
    saveProviderConfig: async (patch) => {
      const c = cfg();
      if (patch.enabled !== undefined) {
        const enabled = patch.enabled.filter((id): id is ActiveProviderId => PROVIDERS.includes(id));
        await state.update('enabledProviders', enabled);
        await c.update('enabledProviders', enabled, vscode.ConfigurationTarget.Global);
      }
      if (patch.setupDone !== undefined) {
        await state.update('setupDone', patch.setupDone);
      }
      if (patch.paths) {
        for (const id of PROVIDERS) {
          const key = PATH_KEYS[id];
          if (key && id in patch.paths) {
            await c.update(key, patch.paths[id]?.trim() ?? '', vscode.ConfigurationTarget.Global);
          }
        }
      }
      if (patch.geminiApiKey !== undefined) {
        const key = patch.geminiApiKey.trim();
        if (key) await ctx.secrets.store(GEMINI_SECRET, key);
        else await ctx.secrets.delete(GEMINI_SECRET);
        geminiKey = key;
      }
      if (patch.openaiApiKey !== undefined) {
        const key = patch.openaiApiKey.trim();
        if (key) await ctx.secrets.store(OPENAI_SECRET, key);
        else await ctx.secrets.delete(OPENAI_SECRET);
        openaiKey = key;
      }
      if (patch.openaiBaseUrl !== undefined) {
        await c.update('openaiBaseUrl', patch.openaiBaseUrl.trim(), vscode.ConfigurationTarget.Global);
      }
      if (patch.openaiModel !== undefined) {
        await c.update('openaiModel', patch.openaiModel.trim(), vscode.ConfigurationTarget.Global);
      }
      if (patch.agyAutoCompact !== undefined) {
        await c.update('agyAutoCompact', patch.agyAutoCompact.trim(), vscode.ConfigurationTarget.Global);
      }
    },
    openSettings: () => void vscode.commands.executeCommand('workbench.action.openSettings', 'agentsCode'),
  }, mcp);
  manager = mgr;

  view = new AgentsViewProvider(ctx.extensionUri, (m, reply) => {
    void mgr.handle(m, reply).catch((err) => console.error('[agents-code]', err));
  });
  const initDone = mgr.init();

  ctx.subscriptions.push(
    vscode.window.registerWebviewViewProvider(AgentsViewProvider.viewId, {
      resolveWebviewView: async (v) => {
        await initDone;
        view.resolveWebviewView(v);
      },
    }, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('agentsCode.newConversation', async () => {
      await initDone;
      view.reveal();
      void mgr.handle({ type: 'new-conversation' });
    }),
    vscode.commands.registerCommand('agentsCode.openInEditor', () => view.openInEditor()),
    vscode.commands.registerCommand('agentsCode.focus', () => {
      view.reveal();
      view.post({ type: 'focus-input' });
    }),
    vscode.commands.registerCommand('agentsCode.redetect', async () => {
      await initDone;
      await mgr.redetect();
    }),
    vscode.window.onDidChangeWindowState((s) => {
      // Al volver a la ventana (p. ej. tras instalar algo en la terminal) se vuelve a buscar.
      if (s.focused) void initDone.then(() => (mgr.missingProviders ? mgr.redetect() : undefined));
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('agentsCode')) void mgr.redetect().then(() => mgr.refreshViews());
    }),
  );
}

/** Archivos del proyecto para las menciones `@` (lista en caché unos segundos). */
class FileIndex {
  private list: string[] = [];
  private at = 0;
  private loading?: Promise<void>;

  private async load() {
    if (Date.now() - this.at < 20_000 && this.list.length) return;
    this.loading ??= (async () => {
      const uris = await vscode.workspace.findFiles('**/*', '**/{node_modules,.git,dist,out,build,target,.venv,__pycache__}/**', 20_000);
      this.list = uris.map((u) => vscode.workspace.asRelativePath(u, false)).sort();
      this.at = Date.now();
    })().finally(() => (this.loading = undefined));
    await this.loading;
  }

  async search(query: string): Promise<string[]> {
    await this.load();
    const q = query.toLowerCase();
    if (!q) return this.list.slice(0, 30);
    const scored: [number, string][] = [];
    for (const f of this.list) {
      const lower = f.toLowerCase();
      const base = lower.slice(lower.lastIndexOf('/') + 1);
      const score = base.startsWith(q) ? 0 : base.includes(q) ? 1 : lower.includes(q) ? 2 : subsequence(lower, q) ? 3 : -1;
      if (score >= 0) scored.push([score * 1000 + f.length, f]);
    }
    return scored.sort((a, b) => a[0] - b[0]).slice(0, 30).map(([, f]) => f);
  }
}

function subsequence(s: string, q: string): boolean {
  let i = 0;
  for (const ch of s) if (ch === q[i] && ++i === q.length) return true;
  return false;
}

export async function deactivate(): Promise<void> {
  await manager?.dispose();
}
