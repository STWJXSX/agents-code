import type {
  AccountState, ActiveProviderId, Capabilities, ContextInfo, ConversationMeta, FileChange, HistoryResult, HostToView, ModelInfo, ProviderConfig, ProviderStatus,
  QueuedMessage, QuotaInfo, SessionSettings, SkillInfo, SlashCommand, TaskInfo, TranscriptItem,
} from '@shared/protocol';
import { PROVIDERS } from '@shared/protocol';
import { applyEvent } from '@shared/transcript';
import { createContext } from 'svelte';
import type { paneTransport } from './vscode';

export function createApp() {
  const app = $state({
    ready: false,
    conversation: null as ConversationMeta | null,
    items: [] as TranscriptItem[],
    settings: {
      provider: 'claude', model: 'default', effort: 'medium', mode: 'default', thinking: true, subagents: true, speed: '', ultracode: false,
    } as SessionSettings,
    providers: [] as ProviderStatus[],
    config: { enabled: [...PROVIDERS], paths: {}, setupDone: true } as ProviderConfig,
    capabilities: {
      modes: [], effort: false, thinking: false, subagents: false, injectMidTurn: false, images: false,
      context: false, messageSubagent: false, stopSubagent: false,
    } as Capabilities,
    models: [] as ModelInfo[],
    busy: false,
    recovery: undefined as ConversationMeta['recovery'],
    queue: [] as QueuedMessage[],
    context: null as ContextInfo | null,
    startedAt: Date.now(),
    projects: [] as string[],
    currentProject: '',
    accent: '',
    historyOpen: false,
    skillsOpen: false,
    settingsOpen: false,
    accounts: [] as AccountState[],
    skills: [] as SkillInfo[],
    changes: [] as FileChange[],
    contextOpen: false,
    quotas: [] as QuotaInfo[],
    quotasLoading: false,
    history: [] as HistoryResult[],
    historyRequest: 0,
    focusTick: 0,
    commands: [] as SlashCommand[],
    tasks: [] as TaskInfo[],
    files: [] as string[],
    filesRequest: 0,
  });
  return app;
}

export const [getChat, setChat] = createContext<{ app: ReturnType<typeof createApp> } & ReturnType<typeof paneTransport>>();

export function receive(app: ReturnType<typeof createApp>, msg: HostToView): void {
  switch (msg.type) {
    case 'state': {
      const s = msg.state;
      Object.assign(app, s, {
        ready: true,
        recovery: s.recovery,
        config: s.config ?? { enabled: [...PROVIDERS], paths: {}, setupDone: true },
      });
      return;
    }
    case 'event':
      if (app.conversation && msg.conversationId !== app.conversation.id) return;
      applyEvent(app.items, msg.event);
      if (msg.event.type === 'user' && app.conversation && app.items.filter((i) => i.kind === 'user').length === 1) {
        app.conversation.title = titleFrom(msg.event.text) || app.conversation.title;
      }
      return;
    case 'busy':
      app.busy = msg.busy;
      return;
    case 'recovery':
      app.recovery = msg.recovery;
      return;
    case 'queue':
      app.queue = msg.queue;
      return;
    case 'context':
      app.context = msg.context;
      return;
    case 'settings':
      app.settings = msg.settings;
      app.capabilities = msg.capabilities;
      app.models = msg.models;
      return;
    case 'providers':
      app.providers = msg.providers;
      return;
    case 'config':
      app.config = msg.config;
      return;
    case 'accounts':
      app.accounts = msg.accounts;
      return;
    case 'quotas':
      app.quotas = msg.quotas;
      app.quotasLoading = msg.loading;
      return;
    case 'history':
      if (msg.requestId === app.historyRequest) app.history = msg.results;
      return;
    case 'focus-input':
      app.focusTick++;
      return;
    case 'commands':
      app.commands = msg.commands;
      return;
    case 'tasks':
      app.tasks = msg.tasks;
      return;
    case 'skills':
      app.skills = msg.skills;
      return;
    case 'changes':
      app.changes = msg.changes;
      return;
    case 'files':
      if (msg.requestId === app.filesRequest) app.files = msg.files;
      return;
  }
}

function titleFrom(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 60 ? t.slice(0, 57).trimEnd() + '…' : t;
}

export const PROVIDER_COLORS: Record<string, string> = {
  claude: '#d97757',
  codex: '#10a37f',
  agy: '#4c8df6',
  agy2: '#9b7cf6',
  gemini: '#1fa59b',
  geminicli: '#4285f4',
  qwen: '#615ced',
  openai: '#10a37f',
  vibe: '#e8590c',
  opencode: '#8b5cf6',
};

export const PROVIDER_META: Record<ActiveProviderId, { subtitle: string; bin: string }> = {
  claude: { subtitle: 'Claude Code CLI', bin: 'claude' },
  codex: { subtitle: 'OpenAI Codex CLI', bin: 'codex' },
  agy: { subtitle: 'Google Antigravity CLI (Google account)', bin: 'agy' },
  gemini: { subtitle: 'Google Gemini API (API key)', bin: '' },
  geminicli: { subtitle: 'Google Gemini CLI (Code Assist / OAuth)', bin: 'gemini' },
  qwen: { subtitle: 'Qwen Code CLI (ACP)', bin: 'qwen' },
  openai: { subtitle: 'OpenRouter, Groq, Ollama, LM Studio…', bin: '' },
  vibe: { subtitle: 'Mistral Vibe ACP', bin: 'vibe-acp' },
  opencode: { subtitle: 'OpenCode CLI (ACP)', bin: 'opencode' },
};
