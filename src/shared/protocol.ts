// Tipos compartidos entre el host de la extensión y la webview.
// Este archivo no puede importar nada de Node ni de VS Code.

export type ProviderId = 'claude' | 'codex' | 'agy' | 'agy2' | 'gemini' | 'geminicli' | 'qwen' | 'openai' | 'vibe' | 'opencode';
export const PROVIDERS = ['claude', 'codex', 'agy', 'gemini', 'geminicli', 'qwen', 'openai', 'vibe', 'opencode'] as const;
export type ActiveProviderId = typeof PROVIDERS[number];

/** Where users create a Gemini API key (Gemini API provider). */
export const GEMINI_KEY_URL = 'https://aistudio.google.com/apikey';

/** Nombre del servidor MCP de Agents Code (herramienta `delegate`). */
export const MCP_SERVER_NAME = 'agents-code';

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Gemini (agy)',
  agy2: 'Gemini 2 (archived)',
  gemini: 'Gemini API',
  geminicli: 'Gemini CLI',
  qwen: 'Qwen Code',
  openai: 'OpenAI-Compatible',
  vibe: 'Mistral',
  opencode: 'OpenCode',
};

export interface ProviderConfig {
  /** Enabled AIs selected by the user (only these appear in selector, quotas, accounts, and delegate). */
  enabled: ActiveProviderId[];
  /** Custom binary paths per AI (empty = auto-detect from PATH / standard install dirs / VS Code extensions). */
  paths: Partial<Record<ActiveProviderId, string>>;
  /** Whether the user has completed the initial provider setup. */
  setupDone: boolean;
  /** Auto-compaction threshold for Gemini (agy), e.g. "200K". */
  agyAutoCompact?: string;
  /** Gemini API: whether an API key is available (the key itself never reaches the webview). */
  geminiApiKeySet?: boolean;
  /** Gemini API: last characters of the key, to recognise it. */
  geminiApiKeyHint?: string;
  /** Gemini API: where the key comes from. */
  geminiApiKeySource?: 'settings' | 'env';
  /** Write-only (webview → host): new Gemini API key; empty string removes it. */
  geminiApiKey?: string;
  /** Custom OpenAI-compatible API: base URL (e.g. https://openrouter.ai/api/v1 or http://localhost:11434/v1). */
  openaiBaseUrl?: string;
  /** Custom OpenAI-compatible API: optional default/custom model ID. */
  openaiModel?: string;
  /** Custom OpenAI-compatible API: whether an API key is set. */
  openaiApiKeySet?: boolean;
  openaiApiKeyHint?: string;
  openaiApiKeySource?: 'settings' | 'env';
  /** Write-only (webview → host): new OpenAI-compatible API key; empty string removes it. */
  openaiApiKey?: string;
}

/** Familia de un modo de permisos: decide el icono y si se pinta en rojo. */
export type ModeKind = 'ask' | 'edits' | 'auto' | 'plan' | 'readonly' | 'bypass';

/** Modo de permisos tal como lo publica cada IA (los ids son de cada herramienta). */
export interface ModeInfo {
  id: string;
  label: string;
  description?: string;
  kind: ModeKind;
}

export type PermissionDecision = 'allow' | 'deny' | 'always';

export interface ImageAttachment {
  /** p. ej. image/png */
  mediaType: string;
  /** base64 sin el prefijo data: */
  data: string;
  name?: string;
}

export interface UserMessage {
  text: string;
  images: ImageAttachment[];
}

export interface QueuedMessage extends UserMessage {
  id: string;
  /** Mensaje del sistema (p. ej. el aviso de una tarea en segundo plano): se ve como aviso, no como mensaje del usuario. */
  notice?: string;
}

/** Comando `/` que publica la IA activa. */
export interface SlashCommand {
  name: string;
  description?: string;
  hint?: string;
}

export interface SpeedOption {
  id: string;
  label: string;
  description?: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  description?: string;
  /** Niveles de effort que admite este modelo (vacío = sin effort). */
  efforts: string[];
  defaultEffort?: string;
  supportsAutoMode?: boolean;
  /** Velocidades extra además de la estándar (Fast de Claude, Fast/Ultrafast de Codex). */
  speeds?: SpeedOption[];
  /** Admite ultracode (Claude). */
  ultracode?: boolean;
  /** Agrupar en "Older models". */
  older?: boolean;
}

/** Qué soporta cada IA. La UI solo muestra los controles marcados aquí. */
export interface Capabilities {
  modes: ModeInfo[];
  effort: boolean;
  /** Effort cuando no depende del modelo (p. ej. el "thinking" de Vibe). */
  efforts?: string[];
  thinking: boolean;
  subagents: boolean;
  /** Inyectar un mensaje en el turno en curso ("send now"). */
  injectMidTurn: boolean;
  images: boolean;
  context: boolean;
  /** Mensajes directos a un subagente concreto. */
  messageSubagent: boolean;
  stopSubagent: boolean;
}

export const NO_CAPABILITIES: Capabilities = {
  modes: [], effort: false, thinking: false, subagents: false, injectMidTurn: false, images: false,
  context: false, messageSubagent: false, stopSubagent: false,
};

export interface ProviderStatus {
  id: ProviderId;
  installed: boolean;
  version?: string;
  path?: string;
  /** Tiene adaptador (se puede usar). */
  available: boolean;
  /** false si se sabe que falta iniciar sesión; undefined si no se sabe. */
  loggedIn?: boolean;
  /** Cómo instalarlo, si no está. */
  installHint?: string;
}

export interface AccountInfo {
  signedIn: boolean;
  email?: string;
  signOutAvailable?: boolean;
}

export interface AccountState {
  provider: ActiveProviderId;
  canSignIn: boolean;
  account?: AccountInfo;
  pending?: 'check' | 'sign-in' | 'sign-out';
  error?: string;
}

export interface SessionSettings {
  provider: ProviderId;
  model: string;
  effort: string;
  mode: string;
  thinking: boolean;
  subagents: boolean;
  /** '' = velocidad estándar; si no, el id de una de `ModelInfo.speeds`. */
  speed: string;
  ultracode: boolean;
}

export interface ContextInfo {
  used: number;
  total: number;
  percent: number;
  /** Momento en que la herramienta publicó esta medición. */
  reportedAt?: number;
  /** Tokens leídos de caché en la última respuesta de la API. */
  cacheReadTokens?: number;
  breakdown?: { name: string; tokens: number; kind: 'used' | 'free' | 'buffer' | 'deferred' }[];
}

export interface QuotaWindow {
  id: string;
  label: string;
  /** 0-100, o null si no se sabe */
  utilization: number | null;
  /** ms desde epoch */
  resetsAt?: number;
}

export interface QuotaInfo {
  provider: ProviderId;
  status: 'ok' | 'no-data' | 'not-installed' | 'signed-out' | 'error';
  windows: QuotaWindow[];
  plan?: string;
  message?: string;
  updatedAt?: number;
}

// ───────────────────────── Eventos (adaptador → transcripción) ─────────────────────────

export interface FileDiff {
  path: string;
  /** Diff unificado (Codex) o texto antes/después (Claude, ACP). */
  unified?: string;
  before?: string;
  after?: string;
}

export interface Question {
  id?: string;
  question: string;
  header: string;
  multiSelect: boolean;
  options: { label: string; description: string }[];
}

export type NoticeAction = 'login' | 'implement-plan';

/** Subagente de otra IA lanzado con la herramienta `delegate` de Agents Code. */
export interface DelegateInfo {
  provider: ProviderId;
  model?: string;
  /** Conversación hija (se guarda en el historial y se puede abrir). */
  childId: string;
  background: boolean;
}

/** Tarea en curso (cabecera): subagentes de otras IAs y tareas en segundo plano de la propia IA. */
export interface TaskInfo {
  id: string;
  conversationId: string;
  conversationTitle: string;
  title: string;
  provider: ProviderId;
  kind: 'delegate' | 'background';
  startedAt: number;
}

export type AgentEvent =
  | { type: 'user'; id: string; text: string; images: ImageAttachment[] }
  | { type: 'text-delta'; id: string; text: string }
  | { type: 'thinking-delta'; id: string; text: string }
  | {
      type: 'tool-start';
      id: string;
      name: string;
      input: unknown;
      parent?: string;
      /** Título ya legible (ACP lo da hecho). */
      title?: string;
      /** Para el icono: read, edit, execute, search, fetch… */
      kind?: string;
      diffs?: FileDiff[];
    }
  | { type: 'tool-end'; id: string; output: string; isError: boolean; diffs?: FileDiff[] }
  | { type: 'permission-request'; id: string; tool: string; title: string; detail: string; input: unknown; diffs?: FileDiff[]; noAlways?: boolean }
  | { type: 'permission-resolved'; id: string; decision: PermissionDecision }
  | { type: 'question'; id: string; questions: Question[] }
  | { type: 'question-answered'; id: string; answers: Record<string, string> | null }
  | { type: 'subagent-start'; id: string; title: string; prompt: string; agentType?: string; delegate?: DelegateInfo }
  | { type: 'subagent-update'; id: string; status?: string; summary?: string; line?: string }
  | { type: 'subagent-end'; id: string; status: 'completed' | 'failed' | 'stopped'; result: string }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; text: string; action?: NoticeAction }
  /** Tareas en segundo plano propias de la IA (Claude: `background_tasks_changed`). No va a la transcripción. */
  | { type: 'background-tasks'; tasks: { id: string; title: string }[] }
  /** Tarea en segundo plano propia de la IA terminada (Claude: `task_notification` de un comando). */
  | { type: 'background-done'; id: string; title: string; status: string }
  | { type: 'turn-end'; status: 'done' | 'interrupted' | 'error'; error?: string; reason?: 'quota' };

// ───────────────────────── Transcripción ─────────────────────────

export type TranscriptItem =
  | { kind: 'user'; id: string; text: string; images: ImageAttachment[] }
  | { kind: 'assistant'; id: string; text: string }
  | { kind: 'thinking'; id: string; text: string }
  | {
      kind: 'tool';
      id: string;
      name: string;
      input: unknown;
      title?: string;
      toolKind?: string;
      diffs?: FileDiff[];
      output?: string;
      status: 'running' | 'done' | 'error';
    }
  | {
      kind: 'permission';
      id: string;
      tool: string;
      title: string;
      detail: string;
      input: unknown;
      diffs?: FileDiff[];
      noAlways?: boolean;
      status: 'pending' | PermissionDecision | 'cancelled';
    }
  | {
      kind: 'question';
      id: string;
      questions: Question[];
      answers?: Record<string, string> | null;
    }
  | {
      kind: 'subagent';
      id: string;
      title: string;
      prompt: string;
      agentType?: string;
      delegate?: DelegateInfo;
      status: 'running' | 'completed' | 'failed' | 'stopped';
      summary?: string;
      lines: string[];
      result?: string;
    }
  | { kind: 'notice'; id: string; level: 'info' | 'warn' | 'error'; text: string; action?: NoticeAction };

// ───────────────────────── Historial ─────────────────────────

export interface ConversationMeta {
  id: string;
  title: string;
  provider: ProviderId;
  /** ID de sesión de la propia herramienta, para retomar. */
  nativeId?: string;
  /** Separa los IDs de elementos de cada sesión nativa en un chat con relevo. */
  transcriptPrefix?: string;
  /** La próxima petición debe incluir el historial de la conversación. */
  historyPending?: boolean;
  /** Marca de relevo de versiones anteriores. */
  recapPending?: true;
  /** Aviso de cuota o de un relevo incompleto guardado por versiones anteriores. */
  recovery?: { kind: 'quota' | 'handoff'; mode?: 'plan' | 'readonly' };
  cwd: string;
  project: string;
  createdAt: number;
  updatedAt: number;
  favorite: boolean;
  model?: string;
  mode?: string;
  /** Conversación que la lanzó como subagente (herramienta `delegate`). */
  parentId?: string;
}

export interface HistoryFilter {
  text: string;
  providers: ProviderId[];
  /** 'all' | 'current' | nombre de un proyecto */
  project: string;
  date: 'all' | 'today' | '7d' | '30d';
  favorites: boolean;
}

export interface HistoryResult extends ConversationMeta {
  /** Fragmento del contenido donde aparece el texto buscado. */
  snippet?: string;
}

// ───────────────────────── Mensajes webview ↔ host ─────────────────────────

export interface ViewState {
  conversation: ConversationMeta | null;
  items: TranscriptItem[];
  settings: SessionSettings;
  providers: ProviderStatus[];
  capabilities: Capabilities;
  models: ModelInfo[];
  busy: boolean;
  queue: QueuedMessage[];
  context: ContextInfo | null;
  startedAt: number;
  projects: string[];
  currentProject: string;
  accent: string;
  commands: SlashCommand[];
  tasks: TaskInfo[];
  recovery?: ConversationMeta['recovery'];
  config?: ProviderConfig;
}

export interface FileChange {
  path: string;
  absPath: string;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
}

export interface SkillInfo {
  id: string;
  name: string;
  description: string;
  content: string;
  providers: ActiveProviderId[];
  catalogId?: string;
}

export type ChatPaneId = 'primary' | 'secondary';

export type HostToView = (
  | { type: 'state'; state: ViewState }
  | { type: 'event'; conversationId: string; event: AgentEvent }
  | { type: 'busy'; busy: boolean }
  | { type: 'recovery'; recovery: ConversationMeta['recovery'] }
  | { type: 'queue'; queue: QueuedMessage[] }
  | { type: 'context'; context: ContextInfo | null }
  | { type: 'settings'; settings: SessionSettings; capabilities: Capabilities; models: ModelInfo[] }
  | { type: 'commands'; commands: SlashCommand[] }
  | { type: 'tasks'; tasks: TaskInfo[] }
  | { type: 'files'; requestId: number; files: string[] }
  | { type: 'providers'; providers: ProviderStatus[] }
  | { type: 'config'; config: ProviderConfig }
  | { type: 'accounts'; accounts: AccountState[] }
  | { type: 'history'; results: HistoryResult[]; requestId: number }
  | { type: 'quotas'; quotas: QuotaInfo[]; loading: boolean }
  | { type: 'skills'; skills: SkillInfo[] }
  | { type: 'changes'; changes: FileChange[] }
  | { type: 'focus-input' }
) & { pane?: ChatPaneId };

export type ViewToHost = (
  | { type: 'ready' }
  | { type: 'send'; message: UserMessage; interrupt?: true }
  | { type: 'edit-message'; conversationId: string; id: string; text: string }
  | { type: 'send-now'; id: string }
  | { type: 'queue-edit'; id: string; text: string }
  | { type: 'queue-remove'; id: string }
  | { type: 'queue-move'; id: string; to: number }
  | { type: 'interrupt' }
  | { type: 'permission'; id: string; decision: PermissionDecision }
  | { type: 'answer'; id: string; answers: Record<string, string> | null }
  | { type: 'subagent-stop'; id: string }
  | { type: 'subagent-message'; id: string; text: string }
  | { type: 'task-stop'; id: string; conversationId: string }
  | { type: 'implement-plan' }
  | { type: 'file-search'; query: string; requestId: number }
  | { type: 'set-settings'; settings: Partial<SessionSettings> }
  | { type: 'new-conversation' }
  | { type: 'open-conversation'; id: string }
  | { type: 'history-query'; filter: HistoryFilter; requestId: number }
  | { type: 'history-rename'; id: string; title: string }
  | { type: 'history-favorite'; id: string; favorite: boolean }
  | { type: 'history-delete'; id: string }
  | { type: 'quotas-refresh' }
  | { type: 'compact' }
  | { type: 'login'; provider?: ProviderId }
  | { type: 'accounts-refresh' }
  | { type: 'account-action'; provider: ActiveProviderId; action: 'sign-in' | 'sign-out' }
  | { type: 'save-config'; config: Partial<ProviderConfig> }
  | { type: 'redetect' }
  | { type: 'open-vscode-settings' }
  | { type: 'install'; provider: ProviderId }
  | { type: 'open-file'; path: string; line?: number }
  | { type: 'open-in-editor' }
  | { type: 'copy'; text: string }
  | { type: 'skills-list' }
  | { type: 'skill-save'; id?: string; name: string; description: string; content: string; providers: ActiveProviderId[]; catalogId?: string }
  | { type: 'skill-toggle'; id: string; provider: ActiveProviderId; enabled: boolean }
  | { type: 'skill-delete'; id: string }
  | { type: 'change-undo'; path: string }
  | { type: 'change-undo-all' }
  | { type: 'change-keep'; path: string }
  | { type: 'change-keep-all' }
  | { type: 'change-open'; path: string }
) & { pane?: ChatPaneId };

// ───────────────────────── Utilidades compartidas ─────────────────────────

const EFFORT_LABELS: Record<string, string> = {
  none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra',
};

export function effortLabel(e: string): string {
  return EFFORT_LABELS[e] ?? e.charAt(0).toUpperCase() + e.slice(1);
}

/** Deduce la familia de un modo a partir de su id (para modos que publica la IA por ACP). */
export function guessModeKind(id: string): ModeKind {
  const s = id.toLowerCase();
  if (/(bypass|yolo|full|danger|auto[-_ ]?approve|no[-_ ]?perm)/.test(s)) return 'bypass';
  if (/plan/.test(s)) return 'plan';
  if (/(read[-_ ]?only|readonly)/.test(s)) return 'readonly';
  if (/(edit)/.test(s)) return 'edits';
  if (/(auto|smart)/.test(s)) return 'auto';
  return 'ask';
}
