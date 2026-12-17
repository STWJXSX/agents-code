import type {
  AccountInfo, AgentEvent, Capabilities, ContextInfo, ModeInfo, ModelInfo, PermissionDecision, ProviderId, ProviderStatus,
  QuotaInfo, SessionSettings, SlashCommand, UserMessage,
} from '../shared/protocol';

/** Servidor MCP de Agents Code (herramienta `delegate`) para esta sesión. */
export interface McpLink {
  /** Para quien hable MCP por HTTP (Claude, Codex). */
  url: string;
  /** Para quien solo lance servidores MCP por stdio (ACP): el puente stdio → HTTP. */
  bridge: { command: string; args: string[]; env: Record<string, string> };
}

export interface SessionOptions {
  cwd: string;
  settings: SessionSettings;
  /** ID nativo de la sesión a retomar. */
  resume?: string;
  /** Si está, la IA recibe la herramienta `delegate` (subagentes de otras IAs). */
  mcp?: McpLink;
}

export interface SessionHandlers {
  event(e: AgentEvent): void;
  /** La herramienta ha asignado (o cambiado) su ID de sesión. */
  nativeId(id: string): void;
  context(c: ContextInfo): void;
  quota(q: QuotaInfo): void;
  /** La herramienta ha publicado sus modelos o modos (cambian los chips). */
  optionsChanged?(): void;
  /** La herramienta ha cambiado un ajuste por su cuenta (p. ej. el modo al salir de "plan"). */
  settingsChanged?(patch: Partial<SessionSettings>): void;
  /** Ha cambiado el estado de la sesión de la cuenta (login/logout). */
  authChanged?(loggedIn: boolean): void;
  /** Hay que abrir una URL en el navegador (inicio de sesión). */
  openUrl?(url: string): void;
  /** La IA ha publicado sus comandos `/`. */
  commands?(list: SlashCommand[]): void;
  /** El proceso terminó de forma inesperada. */
  exit(error?: string): void;
}

export interface AgentAdapter {
  readonly id: ProviderId;
  detect(): Promise<ProviderStatus>;
  capabilities(model?: ModelInfo): Capabilities;
  /** Últimos modelos conocidos (los da la propia herramienta). */
  models(): ModelInfo[];
  /** Últimos modos conocidos. */
  modes(): ModeInfo[];
  /** Restaurar lo aprendido en una ejecución anterior. */
  restore(cache: AdapterCache): void;
  snapshot(): AdapterCache;
  /** Ajustes de partida al elegir esta IA. */
  defaults(): Pick<SessionSettings, 'model' | 'effort' | 'mode'>;
  start(opts: SessionOptions, handlers: SessionHandlers): Session;
  /** El cambio de ajustes exige reiniciar el proceso (p. ej. un flag de arranque). */
  restartFor?(prev: SessionSettings, next: SessionSettings): boolean;
  /** Cuotas de la suscripción, aunque no haya ninguna conversación abierta con esta IA. */
  quota?(): Promise<QuotaInfo>;
  account?(): Promise<AccountInfo>;
  signIn?(runInTerminal: (bin: string, args: string[]) => Promise<void>): Promise<void>;
  signOut?(): Promise<void>;
}

export interface AdapterCache {
  models?: ModelInfo[];
  modes?: ModeInfo[];
  efforts?: string[];
}

export interface Session {
  /** Envía un mensaje. Con `now`, se inyecta en el turno en curso (si la IA lo permite). */
  send(msg: UserMessage, opts?: { now?: boolean }): void;
  interrupt(): Promise<void>;
  applySettings(changed: Partial<SessionSettings>): Promise<void>;
  answerPermission(id: string, decision: PermissionDecision): void;
  /** Si devuelve texto, se envía como siguiente turno (ACP: agy toma el prompt como respuesta). */
  answerQuestion(id: string, answers: Record<string, string> | null): string | void;
  stopSubagent?(id: string): Promise<void>;
  /** Para una tarea en segundo plano propia de la IA (id de `background-tasks`). */
  stopTask?(id: string): Promise<void>;
  refreshContext(): Promise<void>;
  quota?(): Promise<QuotaInfo | null>;
  login?(): Promise<void>;
  compact?(): Promise<void>;
  dispose(): void;
}
