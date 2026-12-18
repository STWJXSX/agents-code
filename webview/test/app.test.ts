import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostToView, ViewState, ViewToHost } from '@shared/protocol';
import App from '../src/App.svelte';

// Tiene que existir antes de importar la app (los imports se evalúan primero).
const posted = vi.hoisted(() => {
  const list: unknown[] = [];
  (globalThis as Record<string, unknown>).acquireVsCodeApi = () => ({
    postMessage: (m: unknown) => list.push(m),
    getState: () => undefined,
    setState: () => {},
  });
  return list as ViewToHost[];
});
// jsdom no trae estas APIs.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
globalThis.requestAnimationFrame ??= ((cb: FrameRequestCallback) => setTimeout(() => cb(0), 0)) as never;
globalThis.cancelAnimationFrame ??= ((id: number) => clearTimeout(id)) as never;

const state: ViewState = {
  conversation: { id: 'c1', title: 'Nueva conversación', provider: 'claude', cwd: '/p/web', project: 'web', createdAt: 0, updatedAt: 0, favorite: false },
  items: [],
  settings: { provider: 'claude', model: 'default', effort: 'medium', mode: 'default', thinking: true, subagents: false, speed: '', ultracode: false },
  providers: [
    { id: 'claude', installed: true, available: true, version: '2.1.327' },
    { id: 'codex', installed: true, available: true },
    { id: 'agy', installed: false, available: false },
    { id: 'vibe', installed: false, available: false },
  ],
  capabilities: { modes: [{ id: 'default', label: 'Ask', kind: 'ask' }, { id: 'bypassPermissions', label: 'No permissions', kind: 'bypass' }], effort: true, thinking: true, subagents: true, injectMidTurn: true, images: true, context: true, messageSubagent: false, stopSubagent: true },
  models: [
    { id: 'default', name: 'Default', efforts: ['low', 'medium', 'high'], speeds: [{ id: 'fast', label: 'Fast' }], ultracode: true },
    { id: 'claude-opus-4-6', name: 'Opus 4.6', efforts: ['low', 'high'], older: true },
  ],
  busy: false,
  queue: [],
  context: { used: 25300, total: 1_000_000, percent: 2.53 },
  startedAt: Date.now(),
  projects: ['web'],
  currentProject: 'web',
  accent: '',
  commands: [{ name: 'compact', description: 'Compact the conversation' }, { name: 'review', description: 'Review a PR', hint: '<pr>' }],
  tasks: [],
};

function send(msg: HostToView) {
  window.dispatchEvent(new MessageEvent('message', { data: msg }));
  flushSync();
}

let app: ReturnType<typeof mount>;
beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  posted.length = 0;
  app = mount(App, { target: document.getElementById('app')! });
  flushSync();
});
afterEach(() => unmount(app));

describe('webview', () => {
  it('pide el estado al arrancar y pinta los chips', () => {
    expect(posted[0]).toEqual({ type: 'ready' });
    send({ type: 'state', state });
    const text = document.body.textContent ?? '';
    expect(text).toContain('What are we working on?');
    expect(text).toContain('Claude');
    expect(text).toContain('Default');
    expect(text).toContain('Medium');
    expect(text).toContain('Ask');
    expect(text).toContain('2.5%');
  });

  it('permite escribir y enviar desde el compositor tras un límite de uso', () => {
    send({ type: 'state', state: { ...state, busy: true } });
    send({ type: 'recovery', recovery: { kind: 'quota' } });
    send({ type: 'busy', busy: false });
    expect(document.body.textContent).toContain('Claude reached a usage limit');
    expect(document.querySelector('[aria-label="Continue this conversation"]')).toBeNull();
    const input = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    input.value = '¿Dónde lo dejaste?';
    input.dispatchEvent(new Event('input'));
    flushSync();
    document.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click();
    expect(posted.at(-1)).toEqual({ type: 'send', message: { text: '¿Dónde lo dejaste?', images: [] } });
  });

  it('envía una corrección con Stop and send durante un turno', () => {
    send({ type: 'state', state: { ...state, busy: true } });
    const input = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    input.value = 'Cambia de enfoque';
    input.dispatchEvent(new Event('input'));
    flushSync();
    document.querySelector<HTMLButtonElement>('button[aria-label="Stop and send"]')!.click();
    expect(posted.at(-1)).toEqual({ type: 'send', interrupt: true, message: { text: 'Cambia de enfoque', images: [] } });
  });

  it('permite editar y reenviar un mensaje anterior', () => {
    send({ type: 'state', state: {
      ...state,
      items: [
        { kind: 'user', id: 'u1', text: 'Texto original', images: [] },
        { kind: 'assistant', id: 'a1', text: 'Respuesta' },
      ],
    } });
    document.querySelector<HTMLButtonElement>('button[aria-label="Edit message"]')!.click();
    flushSync();
    const editor = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit message text"]')!;
    expect(editor.value).toBe('Texto original');
    editor.value = 'Texto corregido';
    editor.dispatchEvent(new Event('input'));
    flushSync();
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    expect(posted.at(-1)).toEqual({ type: 'edit-message', conversationId: 'c1', id: 'u1', text: 'Texto corregido' });
  });

  it('administra Gemini desde la configuración sin ofrecer Gemini 2 como proveedor', () => {
    const providers = state.providers.map((p) => p.id === 'agy' ? { ...p, installed: true, available: true } : p);
    send({ type: 'state', state: { ...state, providers } });
    document.querySelector<HTMLButtonElement>('button[title="AI"]')!.click();
    flushSync();
    const menu = document.querySelector('[role="menu"]')!;
    expect(menu.textContent).toContain('Gemini');
    expect(menu.textContent).not.toContain('Gemini 2');
    document.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click();
    flushSync();
    expect(posted.at(-1)).toEqual({ type: 'accounts-refresh' });

    send({ type: 'accounts', accounts: [{ provider: 'agy', canSignIn: false, account: { signedIn: true, email: 'first@example.com' } }] });
    const panel = document.querySelector('[role="dialog"][aria-label="Settings"]')!;
    expect(panel.textContent).toContain('first@example.com');
    panel.querySelector<HTMLButtonElement>('button[aria-label="Sign out of Gemini (agy)"]')!.click();
    expect(posted.at(-1)).toEqual({ type: 'account-action', provider: 'agy', action: 'sign-out' });
    send({ type: 'accounts', accounts: [{ provider: 'agy', canSignIn: false, account: { signedIn: false } }, { provider: 'codex', canSignIn: true, account: { signedIn: false } }] });
    expect(panel.querySelector('button[aria-label="Sign in to Gemini (agy)"]')).toBeNull();
    panel.querySelector<HTMLButtonElement>('button[aria-label="Sign in to Codex"]')!.click();
    expect(posted.at(-1)).toEqual({ type: 'account-action', provider: 'codex', action: 'sign-in' });
  });

  it('configura y elimina la API key de Gemini API desde Settings', () => {
    send({ type: 'state', state });
    document.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click();
    flushSync();
    const panel = document.querySelector('[role="dialog"][aria-label="Settings"]')!;
    expect(panel.textContent).toContain('Gemini (agy)');
    expect(panel.textContent).toContain('Gemini API');

    const keyInput = panel.querySelector<HTMLInputElement>('input[aria-label="Gemini API key"]')!;
    keyInput.value = 'AIzaTestKey1234';
    keyInput.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    const saveBtn = [...panel.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save')!;
    saveBtn.click();
    flushSync();
    expect(posted.at(-1)).toMatchObject({ type: 'save-config', config: { geminiApiKey: 'AIzaTestKey1234', setupDone: true } });

    send({ type: 'config', config: { enabled: ['claude', 'codex', 'agy', 'gemini'], paths: {}, setupDone: true, geminiApiKeySet: true, geminiApiKeyHint: '1234', geminiApiKeySource: 'settings' } });
    expect(panel.textContent).toContain('••••1234');
    panel.querySelector<HTMLButtonElement>('button[aria-label="Remove Gemini API key"]')!.click();
    flushSync();
    expect(posted.at(-1)).toEqual({ type: 'save-config', config: { geminiApiKey: '' } });
  });

  it('divide la vista y mantiene los dos chats y sus borradores separados', async () => {
    send({ type: 'state', state });
    const toggle = document.querySelector<HTMLButtonElement>('button[aria-label="Split chat"]')!;
    const primary = document.querySelector<HTMLElement>('[aria-label="Primary chat"]')!;
    expect(toggle.previousElementSibling?.getAttribute('aria-label')).toBe('New conversation');
    expect(document.querySelector('[aria-label="Second chat"]')).toBeNull();

    toggle.click();
    flushSync();
    expect(posted.at(-1)).toEqual({ type: 'ready', pane: 'secondary' });
    send({
      type: 'state',
      pane: 'secondary',
      state: {
        ...state,
        conversation: { ...state.conversation!, id: 'c2', provider: 'codex' },
        settings: { ...state.settings, provider: 'codex' },
        items: [],
      },
    });
    const second = document.querySelector<HTMLElement>('[aria-label="Second chat"]')!;
    expect(primary.querySelector('button[title="AI"]')?.textContent).toContain('Claude');
    expect(second.querySelector('button[title="AI"]')?.textContent).toContain('Codex');

    const type = (pane: HTMLElement, value: string) => {
      const input = pane.querySelector('textarea')!;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      flushSync();
      return input;
    };
    const draft = type(second, 'Borrador de Codex');
    const message = type(primary, 'Mensaje para Claude');
    message.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    flushSync();
    expect(posted.at(-1)).toEqual({ type: 'send', message: { text: 'Mensaje para Claude', images: [] } });
    expect(draft.value).toBe('Borrador de Codex');

    draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    flushSync();
    expect(posted.at(-1)).toEqual({
      type: 'send', pane: 'secondary', message: { text: 'Borrador de Codex', images: [] },
    });
    send({ type: 'busy', busy: true, pane: 'secondary' });
    send({ type: 'event', pane: 'secondary', conversationId: 'c2', event: { type: 'text-delta', id: 'a2', text: 'Solo en Codex' } });
    await vi.waitFor(() => expect(second.textContent).toContain('Solo en Codex'));
    expect(primary.textContent).not.toContain('Solo en Codex');
    second.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!.click();
    expect(posted.at(-1)).toEqual({ type: 'interrupt', pane: 'secondary' });

    type(second, 'Siguiente borrador');
    toggle.click();
    flushSync();
    expect(second.hidden).toBe(true);
    toggle.click();
    flushSync();
    expect(second.hidden).toBe(false);
    expect(draft.value).toBe('Siguiente borrador');
    expect(posted.filter((m) => m.type === 'ready' && m.pane === 'secondary')).toHaveLength(1);

    second.querySelector<HTMLButtonElement>('button[title="AI"]')!.click();
    flushSync();
    [...second.querySelectorAll<HTMLButtonElement>('[role="menu"] button')]
      .find((button) => button.textContent?.includes('Claude'))!.click();
    expect(posted.at(-1)).toEqual({ type: 'set-settings', pane: 'secondary', settings: { provider: 'claude' } });
  });

  it('pinta una conversación con streaming, herramientas, permiso y cola', async () => {
    send({ type: 'state', state });
    const ev = (event: Extract<HostToView, { type: 'event' }>['event']) => send({ type: 'event', conversationId: 'c1', event });
    ev({ type: 'user', id: 'u1', text: 'hola **mundo**', images: [] });
    send({ type: 'busy', busy: true });
    ev({ type: 'text-delta', id: 'a1', text: 'Aquí tienes:\n\n```ts\nconst x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n' });
    ev({ type: 'tool-start', id: 't1', name: 'Bash', input: { command: 'ls', description: 'Listar archivos' } });
    ev({ type: 'permission-request', id: 'p1', tool: 'Bash', title: 'Ejecutar ls', detail: '', input: { command: 'ls' } });
    send({ type: 'queue', queue: [{ id: 'q1', text: 'y añade tests', images: [] }] });
    await new Promise((r) => setTimeout(r, 10));
    flushSync();

    const html = document.body.innerHTML;
    expect(html).toContain('code-block');
    expect(html).toContain('<table>');
    expect(document.body.textContent).toContain('Listar archivos');
    expect(document.body.textContent).toContain('y añade tests');
    expect(document.querySelector('.bubble')?.textContent).toContain('hola **mundo**'); // el usuario se ve tal cual

    const allow = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Allow')!;
    allow.click();
    expect(posted).toContainEqual({ type: 'permission', id: 'p1', decision: 'allow' });

    // Botón de parar visible mientras trabaja
    const stop = document.querySelector('button[aria-label="Stop"]') as HTMLButtonElement;
    stop.click();
    expect(posted).toContainEqual({ type: 'interrupt' });
  });

  it('envía con Enter y abre el buscador del historial', () => {
    send({ type: 'state', state });
    const ta = document.querySelector('textarea')!;
    ta.value = 'arregla el login';
    ta.dispatchEvent(new Event('input'));
    flushSync();
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(posted).toContainEqual({ type: 'send', message: { text: 'arregla el login', images: [] } });

    (document.querySelector('header button') as HTMLButtonElement).click();
    flushSync();
    expect(document.querySelector('input[aria-label="Search conversations"]')).not.toBeNull();
  });

  it('abre el panel de contexto y cuotas al pulsar el anillo', () => {
    send({ type: 'state', state: { ...state,
      context: { ...state.context!, reportedAt: new Date('2026-01-21T12:00:00Z').getTime(), cacheReadTokens: 12340 },
    } });
    send({ type: 'quotas', loading: false, quotas: [
      { provider: 'claude', status: 'ok', plan: 'pro', windows: [{ id: 'five_hour', label: '5-hour session', utilization: 58 }] },
      { provider: 'codex', status: 'signed-out', windows: [] },
      { provider: 'agy', status: 'not-installed', windows: [], message: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' },
      { provider: 'vibe', status: 'no-data', windows: [] },
    ] });
    (document.querySelector('button[aria-haspopup="dialog"]') as HTMLButtonElement).click();
    flushSync();
    expect(posted).toContainEqual({ type: 'quotas-refresh' });
    const panel = document.querySelector('[role="dialog"]')!;
    expect(panel.textContent).toContain('25,300');
    expect(panel.textContent).toContain('Last reported');
    expect(panel.textContent).toContain('12,340 cached input tokens in the last request');
    expect(panel.textContent).toContain('5-hour session');
    expect(panel.textContent).toContain('58%');
    expect(panel.textContent).toContain('Signed out');
    expect(panel.textContent).toContain('install.sh');
    ([...panel.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Sign in') as HTMLButtonElement).click();
    expect(posted).toContainEqual({ type: 'login', provider: 'codex' });
  });

  it('el desplegable de modelo tiene modelos antiguos, velocidad y Ultracode', () => {
    send({ type: 'state', state });
    (document.querySelector('button[title^="Model"]') as HTMLButtonElement).click();
    flushSync();
    const menu = document.querySelector('[role="menu"]')!;
    expect(menu.textContent).toContain('Older models');
    expect(menu.textContent).toContain('Speed');
    const pick = (label: string) => ([...menu.querySelectorAll('button')].find((b) => b.textContent?.includes(label)) as HTMLButtonElement).click();
    pick('Ultracode');
    pick('Fast');
    expect(posted).toContainEqual({ type: 'set-settings', settings: { ultracode: true } });
    expect(posted).toContainEqual({ type: 'set-settings', settings: { speed: 'fast' } });
  });

  it('no inyecta HTML del modelo', () => {
    send({ type: 'state', state });
    send({ type: 'event', conversationId: 'c1', event: { type: 'text-delta', id: 'x', text: '<img src=x onerror=alert(1)> [a](javascript:alert(1))' } });
    expect(document.querySelector('.md img')).toBeNull();
    expect(document.querySelector('.md a[href^="javascript"]')).toBeNull();
  });

  it('subagente de otra IA: tarjeta con su IA, Open, ■ y Correct… directo', () => {
    send({ type: 'state', state });
    send({ type: 'event', conversationId: 'c1', event: { type: 'subagent-start', id: 'd1', title: 'Review README', prompt: 'Revisa', delegate: { provider: 'agy', model: 'Gemini 4 Neon', childId: 'child-1', background: true } } });
    const card = document.querySelector('.card')!;
    expect(card.textContent).toContain('Gemini (agy) · Gemini 4 Neon');
    expect(card.textContent).toContain('background');
    (card.querySelector('.link.small') as HTMLButtonElement).click();
    expect(posted.at(-1)).toEqual({ type: 'open-conversation', id: 'child-1' });
    (card.querySelector('[aria-label="Stop this subagent"]') as HTMLButtonElement).click();
    expect(posted.at(-1)).toEqual({ type: 'subagent-stop', id: 'd1' });
    [...card.querySelectorAll('button')].find((b) => b.textContent?.includes('Correct'))!.click();
    flushSync();
    expect((card.querySelector('.fix') as HTMLInputElement).placeholder).toBe('Instruction for this subagent…');
  });

  it('contador de tareas en la cabecera con su lista y ■', () => {
    send({ type: 'state', state });
    expect(document.querySelector('.tasks-btn')).toBeNull();
    send({ type: 'tasks', tasks: [{ id: 't1', conversationId: 'c1', conversationTitle: 'x', title: 'Run tests', provider: 'codex', kind: 'delegate', startedAt: Date.now() }] });
    const btn = document.querySelector('.tasks-btn') as HTMLButtonElement;
    expect(btn.textContent?.trim()).toBe('1');
    btn.click();
    flushSync();
    expect(document.querySelector('.tasks')!.textContent).toContain('Codex subagent');
    (document.querySelector('.task .icon-btn') as HTMLButtonElement).click();
    expect(posted.at(-1)).toEqual({ type: 'task-stop', id: 't1', conversationId: 'c1' });
  });

  it('botón Implement plan tras un plan', () => {
    send({ type: 'state', state });
    send({ type: 'event', conversationId: 'c1', event: { type: 'notice', level: 'info', text: 'Plan ready.', action: 'implement-plan' } });
    [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Implement plan'))!.click();
    expect(posted.at(-1)).toEqual({ type: 'implement-plan' });
  });

  it('autocompleta / comandos y @ archivos', async () => {
    send({ type: 'state', state });
    const ta = document.querySelector('textarea')!;
    const type = (v: string) => {
      ta.value = v;
      ta.setSelectionRange(v.length, v.length);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      flushSync();
    };
    type('/rev');
    expect(document.querySelector('.suggest')!.textContent).toContain('/review');
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    flushSync();
    expect(ta.value).toBe('/review ');
    expect(posted.some((m) => m.type === 'send')).toBe(false);
    await Promise.resolve(); // el cursor se recoloca tras aceptar

    type('mira @READ');
    await new Promise((r) => setTimeout(r, 150));
    const req = posted.filter((m) => m.type === 'file-search').at(-1) as Extract<ViewToHost, { type: 'file-search' }>;
    expect(req.query).toBe('READ');
    send({ type: 'files', requestId: req.requestId, files: ['README.md', 'docs/READING list.md'] });
    expect(document.querySelector('.suggest')!.textContent).toContain('README.md');
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    flushSync();
    expect(ta.value).toBe('mira @"docs/READING list.md" ');
  });

  it('muestra la configuración inicial y guarda proveedores seleccionados y rutas', () => {
    send({
      type: 'state',
      state: {
        ...state,
        providers: [
          { id: 'claude', installed: true, available: true, version: '2.1.327' },
          { id: 'codex', installed: false, available: true },
          { id: 'agy', installed: false, available: true },
          { id: 'vibe', installed: false, available: true },
          { id: 'opencode', installed: true, available: true, version: '1.2.0' },
        ],
        config: { enabled: [], paths: {}, setupDone: false },
      },
    });
    const setup = document.querySelector('[role="dialog"][aria-label="Welcome setup"]')!;
    expect(setup).not.toBeNull();
    // Los detectados vienen premarcados
    expect(setup.querySelector<HTMLInputElement>('input[aria-label="Enable Claude"]')!.checked).toBe(true);
    expect(setup.querySelector<HTMLInputElement>('input[aria-label="Enable OpenCode"]')!.checked).toBe(true);
    expect(setup.querySelector<HTMLInputElement>('input[aria-label="Enable Codex"]')!.checked).toBe(false);

    // Abrir ruta de OpenCode y escribir ruta personalizada
    const pathButtons = [...setup.querySelectorAll<HTMLButtonElement>('button.path-toggle')];
    pathButtons.at(-1)!.click();
    flushSync();
    const pathInput = setup.querySelector<HTMLInputElement>('input[aria-label="OpenCode binary path"]')!;
    pathInput.value = '~/.opencode/bin/opencode';
    pathInput.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();

    ([...setup.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Continue') as HTMLButtonElement).click();
    expect(posted.at(-1)).toEqual({
      type: 'save-config',
      config: {
        enabled: ['claude', 'opencode'],
        paths: { claude: '', codex: '', agy: '', geminicli: '', qwen: '', openai: '', vibe: '', opencode: '~/.opencode/bin/opencode' },
        setupDone: true,
      },
    });
  });

  it('solo muestra en el selector las IAs habilitadas', () => {
    send({
      type: 'state',
      state: {
        ...state,
        providers: [
          { id: 'claude', installed: true, available: true },
          { id: 'codex', installed: true, available: true },
          { id: 'opencode', installed: true, available: true },
        ],
        config: { enabled: ['claude', 'opencode'], paths: {}, setupDone: true },
      },
    });
    document.querySelector<HTMLButtonElement>('button[title="AI"]')!.click();
    flushSync();
    const menu = document.querySelector('[role="menu"]')!;
    expect(menu.textContent).toContain('Claude');
    expect(menu.textContent).toContain('OpenCode');
    expect(menu.textContent).not.toContain('Codex');
    expect(menu.textContent).not.toContain('Mistral');
  });
});
