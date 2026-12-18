import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AgentAdapter, Session, SessionHandlers } from '../src/adapters/types';
import { HistoryStore } from '../src/history';
import { SessionManager, type ManagerHost } from '../src/session-manager';
import type { ActiveProviderId, ContextInfo, HostToView, ModeInfo, ProviderId, UserMessage } from '../src/shared/protocol';

const MODES: ModeInfo[] = [
  { id: 'default', label: 'Ask', kind: 'ask' },
  { id: 'plan', label: 'Plan', kind: 'plan' },
  { id: 'bypassPermissions', label: 'No permissions', kind: 'bypass' },
];

function fakeProvider(id: ProviderId, injectMidTurn: boolean) {
  const sent: { msg: UserMessage; now?: boolean }[] = [];
  let handlers!: SessionHandlers;
  const session: Session = {
    send: (msg, o) => sent.push({ msg, now: o?.now }),
    interrupt: vi.fn(async () => {}),
    applySettings: vi.fn(async () => {}),
    answerPermission: vi.fn(),
    answerQuestion: vi.fn(),
    refreshContext: vi.fn(async () => {}),
    dispose: vi.fn(),
  };
  const adapter: AgentAdapter = {
    id,
    detect: async () => ({ id, installed: true, available: true }),
    capabilities: () => ({ modes: MODES, effort: true, thinking: true, subagents: true, injectMidTurn, images: true, context: true, messageSubagent: false, stopSubagent: true }),
    models: () => [],
    modes: () => MODES,
    restore: () => {},
    snapshot: () => ({}),
    defaults: () => ({ model: 'default', effort: 'medium', mode: 'default' }),
    start: vi.fn<AgentAdapter['start']>((_opts, h) => { handlers = h; return session; }),
  };
  return { adapter, session, sent, get h() { return handlers; } };
}

function setup(
  injectMidTurn = true,
  withCodex = false,
  store = new HistoryStore(mkdtempSync(join(tmpdir(), 'ac-test-'))),
  extraAdapters: AgentAdapter[] = [],
) {
  const claude = fakeProvider('claude', injectMidTurn);
  const codex = fakeProvider('codex', injectMidTurn);
  const adapters = new Map<ProviderId, AgentAdapter>([['claude', claude.adapter]]);
  if (withCodex) adapters.set('codex', codex.adapter);
  for (const adapter of extraAdapters) adapters.set(adapter.id, adapter);
  const posted: HostToView[] = [];
  const host: ManagerHost = {
    post: (m) => posted.push(m),
    cwd: () => '/home/u/proyecto',
    defaults: () => ({ provider: 'claude', model: 'default', effort: 'medium', mode: 'default', thinking: true, subagents: true, speed: '', ultracode: false }),
    providerDefaults: () => undefined,
    saveDefaults: vi.fn(),
    saveAdapterCache: vi.fn(),
    saveQuota: vi.fn(),
    savedQuotas: () => [],
    confirmBypass: vi.fn(async () => false),
    accent: () => '',
    openFile: vi.fn(),
    openUrl: vi.fn(),
    install: vi.fn(),
    copy: vi.fn(),
    openInEditor: vi.fn(),
  };
  const mgr = new SessionManager(adapters, store, host);
  return { mgr, sent: claude.sent, session: claude.session, claude, codex, posted, host, store, get h() { return claude.h; } };
}

const user = (text: string) => ({ type: 'send' as const, message: { text, images: [] } });

describe('SessionManager: cola de mensajes', () => {
  it('encola mientras la IA trabaja y envía lo siguiente al acabar el turno', async () => {
    const t = setup();
    await t.mgr.init();
    await t.mgr.handle(user('uno'));
    await t.mgr.handle(user('dos'));
    await t.mgr.handle(user('tres'));
    expect(t.sent.map((s) => s.msg.text)).toEqual(['uno']);
    expect(t.mgr.activeConversation.queue.map((q) => q.text)).toEqual(['dos', 'tres']);
    t.h.event({ type: 'turn-end', status: 'done' });
    expect(t.sent.map((s) => s.msg.text)).toEqual(['uno', 'dos']);
    expect(t.mgr.activeConversation.queue.map((q) => q.text)).toEqual(['tres']);
    expect(t.mgr.activeConversation.busy).toBe(true);
  });

  it('tras interrumpir, la cola espera', async () => {
    const t = setup();
    await t.mgr.init();
    await t.mgr.handle(user('uno'));
    await t.mgr.handle(user('dos'));
    await t.mgr.handle({ type: 'interrupt' });
    expect(t.session.interrupt).toHaveBeenCalled();
    t.h.event({ type: 'turn-end', status: 'interrupted' });
    expect(t.sent).toHaveLength(1);
    expect(t.mgr.activeConversation.busy).toBe(false);
    expect(t.mgr.activeConversation.queue).toHaveLength(1);
  });

  it('corta el turno y envía la corrección antes de la cola', async () => {
    const t = setup();
    await t.mgr.init();
    await t.mgr.handle(user('uno'));
    const source = t.h;
    source.nativeId('claude-thread');
    await t.mgr.handle(user('en cola'));
    await t.mgr.handle({ ...user('corrección'), interrupt: true });
    expect(t.session.dispose).toHaveBeenCalledOnce();
    expect(t.claude.adapter.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ resume: 'claude-thread' }), expect.anything(),
    );
    expect(t.sent.map(({ msg }) => msg.text)).toEqual(['uno', 'corrección']);
    source.event({ type: 'turn-end', status: 'done' });
    expect(t.mgr.state().busy).toBe(true);
    expect(t.mgr.state().queue.map(({ text }) => text)).toEqual(['en cola']);
    t.h.event({ type: 'turn-end', status: 'done' });
    expect(t.sent.at(-1)?.msg.text).toBe('en cola');
    await t.mgr.dispose();
  });

  it('"enviar ahora" inyecta en el turno en curso si la IA lo permite', async () => {
    const t = setup(true);
    await t.mgr.init();
    await t.mgr.handle(user('uno'));
    await t.mgr.handle(user('urgente'));
    const id = t.mgr.activeConversation.queue[0].id;
    await t.mgr.handle({ type: 'send-now', id });
    expect(t.sent.at(-1)).toEqual({ msg: { text: 'urgente', images: [] }, now: true });
    expect(t.mgr.activeConversation.queue).toHaveLength(0);
  });

  it('"enviar ahora" no inyecta si la IA no lo permite', async () => {
    const t = setup(false);
    await t.mgr.init();
    await t.mgr.handle(user('uno'));
    await t.mgr.handle(user('dos'));
    await t.mgr.handle({ type: 'send-now', id: t.mgr.activeConversation.queue[0].id });
    expect(t.sent).toHaveLength(1);
    expect(t.mgr.activeConversation.queue).toHaveLength(1);
  });

  it('editar, mover y quitar elementos de la cola', async () => {
    const t = setup();
    await t.mgr.init();
    await t.mgr.handle(user('uno'));
    for (const x of ['a', 'b', 'c']) await t.mgr.handle(user(x));
    const q = () => t.mgr.activeConversation.queue;
    await t.mgr.handle({ type: 'queue-edit', id: q()[0].id, text: 'A' });
    await t.mgr.handle({ type: 'queue-move', id: q()[2].id, to: 0 });
    expect(q().map((x) => x.text)).toEqual(['c', 'A', 'b']);
    await t.mgr.handle({ type: 'queue-remove', id: q()[1].id });
    expect(q().map((x) => x.text)).toEqual(['c', 'b']);
  });

  it('cuotas: muestra "not installed" para las IAs que faltan y guarda las que llegan', async () => {
    const t = setup();
    await t.mgr.init();
    await t.mgr.handle(user('hola'));
    t.h.quota({ provider: 'claude', status: 'ok', windows: [{ id: 'five_hour', label: '5-hour session', utilization: 40 }] });
    const last = t.posted.filter((m) => m.type === 'quotas').at(-1);
    expect(last && last.type === 'quotas' && last.quotas.map((q) => [q.provider, q.status])).toEqual([
      ['claude', 'ok'], ['codex', 'not-installed'], ['agy', 'not-installed'], ['gemini', 'not-installed'], ['geminicli', 'not-installed'], ['qwen', 'not-installed'], ['openai', 'not-installed'], ['vibe', 'not-installed'], ['opencode', 'not-installed'],
    ]);
    expect(t.host.saveQuota).toHaveBeenCalled();
  });

  it('no activa "sin permisos" si el usuario no lo confirma', async () => {
    const t = setup();
    await t.mgr.init();
    await t.mgr.handle({ type: 'set-settings', settings: { mode: 'bypassPermissions' } });
    expect(t.host.confirmBypass).toHaveBeenCalled();
    expect(t.mgr.activeConversation.settings.mode).toBe('default');
  });

  it('pone título con el primer mensaje y guarda en el historial', async () => {
    const t = setup();
    await t.mgr.init();
    await t.mgr.handle(user('arreglar el login de la web'));
    t.h.nativeId('native-1');
    t.h.event({ type: 'turn-end', status: 'done' });
    await new Promise((r) => setTimeout(r, 20));
    const meta = t.store.meta(t.mgr.activeConversation.meta.id);
    expect(meta).toMatchObject({ title: 'arreglar el login de la web', nativeId: 'native-1', project: 'proyecto' });
  });
});

describe('SessionManager: relevo por cuota', () => {
  it('cambia tras un error de cuota y adjunta todo el historial al mensaje del usuario', async () => {
    const t = setup(true, true);
    try {
      await t.mgr.init();
      t.host.providerDefaults = () => ({ mode: 'bypassPermissions', speed: 'fast', ultracode: true });
      await t.mgr.handle(user('Esta es la primera instrucción'));
      t.h.event({ type: 'text-delta', id: 'early', text: 'Primera respuesta completa' });
      t.h.event({ type: 'turn-end', status: 'done' });
      const longMessage = `Objetivo pendiente ${'🧪'.repeat(20_000)} Restricción final`;
      await t.mgr.handle({ type: 'send', message: {
        text: longMessage,
        images: [{ mediaType: 'image/png', data: 'IMAGE_PAYLOAD' }],
      } });
      const chat = t.mgr.activeConversation;
      const source = t.h;
      source.nativeId('claude-thread');
      source.context({ used: 400, total: 500, percent: 80 });
      source.event({ type: 'thinking-delta', id: 'hidden', text: 'PRIVATE_THINKING' });
      source.event({ type: 'tool-start', id: 'edit', name: 'Edit', input: { token: 'RAW_TOOL_INPUT' }, diffs: [{ path: 'src/login.ts', unified: 'RAW_DIFF' }] });
      source.event({ type: 'tool-end', id: 'edit', isError: false, output: 'RAW_TOOL_OUTPUT' });
      source.event({ type: 'text-delta', id: 'partial', text: 'Ya he revisado la validación.' });
      await t.mgr.handle(user('mensaje en cola'));
      source.event({ type: 'turn-end', status: 'error', reason: 'quota', error: 'Usage limit reached' });
      expect(t.codex.sent).toHaveLength(0);

      await t.mgr.handle({ type: 'set-settings', settings: { provider: 'codex' } });
      expect(t.mgr.activeConversation).toBe(chat);
      expect(chat.context).toBeNull();
      expect(chat.meta.nativeId).toBeUndefined();
      expect(t.codex.adapter.start).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: '/home/u/proyecto', resume: undefined,
          settings: expect.objectContaining({ mode: 'default', speed: '', ultracode: false }) }),
        expect.anything(),
      );
      expect(t.codex.sent).toHaveLength(0);
      await t.mgr.handle(user('Primero dime qué falta'));
      const prompt = t.codex.sent[0].msg;
      expect(prompt.images).toEqual([{ mediaType: 'image/png', data: 'IMAGE_PAYLOAD' }]);
      expect(prompt.text).toContain('New user request\n\nPrimero dime qué falta');
      for (const text of ['Esta es la primera instrucción', 'Primera respuesta completa', longMessage, 'src/login.ts', 'Ya he revisado']) {
        expect(prompt.text).toContain(text);
      }
      for (const text of ['IMAGE_PAYLOAD', 'PRIVATE_THINKING', 'RAW_TOOL_INPUT', 'RAW_DIFF', 'RAW_TOOL_OUTPUT', 'mensaje en cola']) expect(prompt.text).not.toContain(text);
      source.nativeId('late-claude-thread');
      source.event({ type: 'turn-end', status: 'done' });
      expect(chat.meta.nativeId).toBeUndefined();
      expect(t.codex.sent).toHaveLength(1);
      expect(chat.items.filter((item) => item.kind === 'user')).toHaveLength(3);

      t.codex.h.nativeId('codex-thread');
      t.codex.h.event({ type: 'text-delta', id: 'partial', text: 'Continúo con los tests.' });
      expect(chat.items.filter((item) => item.kind === 'assistant').map((item) => item.text)).toEqual([
        'Primera respuesta completa', 'Ya he revisado la validación.', 'Continúo con los tests.',
      ]);
      t.codex.h.event({ type: 'permission-request', id: '1', tool: 'Edit', title: 'Edit file', detail: '', input: {} });
      const approval = chat.items.findLast((item) => item.kind === 'permission')!;
      await t.mgr.handle({ type: 'permission', id: approval.id, decision: 'allow' });
      expect(t.codex.session.answerPermission).toHaveBeenCalledWith('1', 'allow');
      t.codex.h.event({ type: 'turn-end', status: 'done' });
      expect(chat.meta).toMatchObject({ provider: 'codex', nativeId: 'codex-thread' });
      expect(chat.meta.recovery).toBeUndefined();
      expect(t.codex.sent[1].msg.text).toBe('mensaje en cola');
    } finally {
      await t.mgr.dispose();
    }
  });

  it('permite escribir directamente al reabrir un relevo fallido de una versión anterior', async () => {
    const t = setup(true, true);
    await t.mgr.init();
    await t.mgr.handle(user('pendiente'));
    await t.mgr.handle(user('después'));
    const conversationId = t.mgr.activeConversation.meta.id;
    t.h.event({ type: 'turn-end', status: 'error', error: 'Connection closed' });
    expect(t.mgr.state().recovery).toBeUndefined();
    await t.mgr.handle(user('queda pendiente'));
    t.h.event({ type: 'turn-end', status: 'error', error: "You've hit your usage limit." });
    await t.mgr.handle({ type: 'set-settings', settings: { provider: 'codex' } });
    t.codex.h.nativeId('incomplete-thread');
    t.mgr.activeConversation.meta.recovery = { kind: 'handoff' };
    delete t.mgr.activeConversation.meta.historyPending;
    await t.mgr.dispose();

    const reopened = setup(true, true, t.store);
    try {
      await reopened.mgr.init();
      await reopened.mgr.handle({ type: 'open-conversation', id: conversationId });
      expect(reopened.mgr.state().queue.map((message) => message.text)).toEqual(['después']);
      expect(reopened.codex.adapter.start).not.toHaveBeenCalled();
      await reopened.mgr.handle(user('Dime cómo quedó'));
      expect(reopened.codex.adapter.start).toHaveBeenCalledWith(
        expect.objectContaining({ resume: undefined }), expect.anything(),
      );
      expect(reopened.codex.sent).toHaveLength(1);
      expect(reopened.codex.sent[0].msg.text).toContain('pendiente');
      expect(reopened.codex.sent[0].msg.text).toContain('New user request\n\nDime cómo quedó');
    } finally {
      await reopened.mgr.dispose();
    }
  });
});

describe('SessionManager: editar mensajes enviados', () => {
  it('abre un chat desde el mensaje editado y conserva el original en el historial', async () => {
    const t = setup();
    try {
      await t.mgr.init();
      await t.mgr.handle(user('Contexto inicial'));
      t.h.nativeId('original-thread');
      t.h.event({ type: 'text-delta', id: 'answer', text: 'Respuesta anterior' });
      t.h.event({ type: 'turn-end', status: 'done' });
      const images = [{ mediaType: 'image/png', data: 'ADJUNTO' }];
      await t.mgr.handle({ type: 'send', message: { text: 'Petición antigua', images } });
      t.h.event({ type: 'text-delta', id: 'later', text: 'Respuesta que queda en el original' });
      await t.mgr.handle(user('Mensaje que sigue en la cola original'));
      const original = t.mgr.activeConversation;
      const item = original.items.find((entry) => entry.kind === 'user' && entry.text === 'Petición antigua')!;
      await t.mgr.handle({ type: 'edit-message', conversationId: original.meta.id, id: item.id, text: 'Petición corregida' });

      const edited = t.mgr.activeConversation;
      expect(edited.meta.id).not.toBe(original.meta.id);
      expect(edited.meta.cwd).toBe(original.meta.cwd);
      expect(edited.queue).toEqual([]);
      expect(t.claude.adapter.start).toHaveBeenLastCalledWith(
        expect.objectContaining({ resume: undefined }), expect.anything(),
      );
      expect(edited.items.map((entry) => ('text' in entry ? entry.text : null))).toEqual([
        'Contexto inicial', 'Respuesta anterior', 'Petición corregida',
      ]);
      const prompt = t.sent.at(-1)?.msg;
      expect(prompt?.images).toEqual(images);
      expect(prompt?.text).toContain('Respuesta anterior');
      expect(prompt?.text).toContain('New user request\n\nPetición corregida');
      expect(prompt?.text).not.toMatch(/Petición antigua|Respuesta que queda en el original|Mensaje que sigue en la cola original/);
      const saved = await t.store.get(original.meta.id);
      expect(saved?.items).toContainEqual(item);
      expect(saved?.queue?.[0].text).toBe('Mensaje que sigue en la cola original');
    } finally {
      await t.mgr.dispose();
    }
  });
});

describe('SessionManager: cambiar de IA desde el selector', () => {
  const switchToCodex = { type: 'set-settings', settings: { provider: 'codex' } } as const;

  it.each([false, true])('envía el historial al reabrir un chat con cambio de IA (relevo de una versión anterior: %s)', async (legacy) => {
    const first = setup(true, true);
    await first.mgr.init();
    await first.mgr.handle(user('Investiga el error en producción'));
    first.h.nativeId('claude-thread');
    first.h.event({ type: 'text-delta', id: 'previous', text: 'Encontré una validación incorrecta.' });
    first.h.event({ type: 'turn-end', status: 'done' });
    const chat = first.mgr.activeConversation;
    await first.mgr.handle(switchToCodex);
    expect(first.mgr.activeConversation).toBe(chat);
    expect(chat.meta.provider).toBe('codex');
    expect(first.codex.sent).toHaveLength(0);
    expect(first.codex.adapter.start).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: '/home/u/proyecto', resume: undefined }), expect.anything(),
    );
    if (legacy) {
      first.codex.h.nativeId('codex-with-old-recap');
      delete chat.meta.historyPending;
    }
    await first.mgr.dispose();

    const reopened = setup(true, true, first.store);
    try {
      await reopened.mgr.init();
      await reopened.mgr.handle({ type: 'open-conversation', id: chat.meta.id });
      await reopened.mgr.handle(user('Explícame el fallo antes de editar'));
      expect(reopened.codex.sent[0].msg.text).toContain('Encontré una validación incorrecta.');
      expect(reopened.codex.sent[0].msg.text).toContain('New user request\n\nExplícame el fallo antes de editar');
      expect(reopened.mgr.state().items.at(-1)).toMatchObject({ kind: 'user', text: 'Explícame el fallo antes de editar' });
      reopened.codex.h.event({ type: 'turn-end', status: 'done' });
      await reopened.mgr.handle(user('Ahora sí, corrígelo'));
      expect(reopened.codex.sent[1].msg.text).toBe('Ahora sí, corrígelo');
    } finally {
      await reopened.mgr.dispose();
    }
  });

  it('interrumpe el turno al cambiar de IA y deja la cola pendiente hasta el siguiente turno', async () => {
    const t = setup(true, true);
    try {
      await t.mgr.init();
      await t.mgr.handle(user('Primera petición'));
      await t.mgr.handle(user('Segunda petición'));
      const chat = t.mgr.activeConversation;
      const source = t.h;
      source.event({ type: 'text-delta', id: 'answer', text: 'Respuesta parcial del turno en curso' });
      await t.mgr.handle(switchToCodex);
      expect(t.session.dispose).toHaveBeenCalledOnce();
      source.event({ type: 'turn-end', status: 'done' });
      expect(t.mgr.activeConversation).toBe(chat);
      expect(chat.meta.provider).toBe('codex');
      expect(chat.busy).toBe(false);
      expect(t.sent).toHaveLength(1);
      expect(t.codex.sent).toHaveLength(0);
      expect(chat.queue).toHaveLength(1);
      await t.mgr.handle(user('Revisa primero el diagnóstico'));
      expect(t.codex.sent[0].msg.text).toContain('Respuesta parcial del turno en curso');
      expect(t.codex.sent[0].msg.text).toContain('New user request\n\nRevisa primero el diagnóstico');
      t.codex.h.event({ type: 'turn-end', status: 'done' });
      expect(t.codex.sent[1].msg.text).toBe('Segunda petición');
      expect(chat.queue).toHaveLength(0);
    } finally {
      await t.mgr.dispose();
    }
  });
});

describe('SessionManager: cuentas', () => {
  it('muestra la cuenta elegida, invalida su cuota al salir y conserva la conversación', async () => {
    const codex = fakeProvider('codex', false);
    const t = setup(true, false, undefined, [codex.adapter]);
    let email: string | undefined = 'first@example.com';
    codex.adapter.account = async () => ({ signedIn: !!email, email });
    codex.adapter.signOut = vi.fn(async () => { email = undefined; });
    codex.adapter.signIn = vi.fn(async () => { email = 'second@example.com'; });
    const accounts = () => t.posted.filter((m) => m.type === 'accounts').at(-1)?.accounts;
    try {
      await t.mgr.init();
      const chat = t.mgr.activeConversation.meta.id;
      await t.mgr.handle({ type: 'set-settings', settings: { provider: 'codex' } });
      await t.mgr.handle({ type: 'accounts-refresh' });
      expect(accounts()).toEqual([expect.objectContaining({ provider: 'codex', account: { signedIn: true, email } })]);

      await t.mgr.handle(user('Continuemos aquí'));
      await t.mgr.handle({ type: 'account-action', provider: 'codex', action: 'sign-out' });
      expect(codex.adapter.signOut).not.toHaveBeenCalled();
      expect(accounts()?.[0].error).toMatch(/running tasks/);
      codex.h.event({ type: 'turn-end', status: 'done' });
      codex.h.quota({ provider: 'codex', status: 'ok', windows: [{ id: 'weekly', label: 'Weekly', utilization: 73 }] });
      await t.mgr.handle({ type: 'account-action', provider: 'codex', action: 'sign-out' });
      expect(codex.session.dispose).toHaveBeenCalledOnce();
      expect(accounts()?.[0].account?.signedIn).toBe(false);
      expect(t.host.saveQuota).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'codex', status: 'signed-out', windows: [] }));

      await t.mgr.handle({ type: 'account-action', provider: 'codex', action: 'sign-in' });
      expect(accounts()?.[0].account).toEqual({ signedIn: true, email: 'second@example.com' });
      expect(t.mgr.state()).toMatchObject({ conversation: { id: chat }, items: [{ text: 'Continuemos aquí' }] });
    } finally {
      await t.mgr.dispose();
    }
  });

  it('abre los chats de Gemini 2 como archivo y crea nuevos chats con Gemini', async () => {
    const gemini = fakeProvider('agy', false);
    const t = setup(true, false, undefined, [gemini.adapter]);
    try {
      await t.mgr.init();
      const meta = { ...t.mgr.activeConversation.meta, id: 'archived', provider: 'agy2' as const, nativeId: 'old-native' };
      await t.store.save(meta, [{ kind: 'user', id: 'old-user', text: 'Chat anterior', images: [] }]);
      await t.mgr.handle({ type: 'open-conversation', id: meta.id });
      await t.mgr.handle(user('No enviar'));
      expect(gemini.adapter.start).not.toHaveBeenCalled();
      expect(t.mgr.state()).toMatchObject({ conversation: meta, items: [{ text: 'Chat anterior' }] });
      await t.mgr.handle({ type: 'new-conversation' });
      expect(t.mgr.activeConversation.settings.provider).toBe('agy');
      expect(gemini.adapter.start).toHaveBeenLastCalledWith(expect.objectContaining({ resume: undefined }), expect.anything());
    } finally {
      await t.mgr.dispose();
    }
  });
});

describe('SessionManager: pantalla dividida', () => {
  it('enruta turnos, colas, permisos y cancelaciones a la sesión de cada IA', async () => {
    const t = setup(true, true);
    try {
      await t.mgr.init();
      const primaryId = t.mgr.activeConversation.meta.id;
      const pane = 'secondary' as const;
      const reply = vi.fn();
      await t.mgr.handle({ type: 'ready', pane }, reply);
      const secondary = reply.mock.calls[0][0].state;
      expect(secondary.settings.provider).toBe('codex');
      expect(secondary.conversation.id).not.toBe(primaryId);
      expect(reply).toHaveBeenCalledWith(expect.objectContaining({ type: 'state', pane }));

      await t.mgr.handle(user('primero'));
      await t.mgr.handle({ ...user('segundo'), pane });
      await t.mgr.handle({ ...user('en cola'), pane });
      expect(t.sent.map(({ msg }) => msg.text)).toEqual(['primero']);
      expect(t.codex.sent.map(({ msg }) => msg.text)).toEqual(['segundo']);
      expect(t.mgr.activeConversation.queue).toEqual([]);
      expect(t.posted).toContainEqual({
        type: 'queue', pane, queue: [expect.objectContaining({ text: 'en cola' })],
      });

      await t.mgr.handle({ type: 'permission', pane, id: 'approval', decision: 'allow' });
      await t.mgr.handle({ type: 'interrupt', pane });
      expect(t.session.answerPermission).not.toHaveBeenCalled();
      expect(t.session.interrupt).not.toHaveBeenCalled();
      expect(t.codex.session.answerPermission).toHaveBeenCalledWith('approval', 'allow');
      expect(t.codex.session.interrupt).toHaveBeenCalled();

      const event = { type: 'text-delta', id: 'reply', text: 'Respuesta de Codex' } as const;
      t.codex.h.event(event);
      expect(t.posted.at(-1)).toEqual({ type: 'event', pane, conversationId: secondary.conversation.id, event });
      t.codex.h.event({ type: 'turn-end', status: 'done' });
      expect(t.codex.sent.map(({ msg }) => msg.text)).toEqual(['segundo', 'en cola']);
      expect(t.mgr.activeConversation.busy).toBe(true);

      await t.mgr.handle({ type: 'ready', pane }, reply);
      expect(reply.mock.calls[1][0].state.conversation.id).toBe(secondary.conversation.id);
      await t.mgr.handle({ type: 'new-conversation', pane });
      expect(t.posted.filter((msg) => msg.type === 'state').at(-1)).toMatchObject({
        type: 'state', pane, state: { items: [], settings: { provider: 'codex' } },
      });
      expect(t.mgr.activeConversation.meta.id).toBe(primaryId);
      expect(t.mgr.activeConversation.items).toEqual([expect.objectContaining({ text: 'primero' })]);
    } finally {
      await t.mgr.dispose();
    }
  });
});


describe('SessionManager: contexto al retomar', () => {
  it('restaura de inmediato el contexto del mismo chat, incluso después de reiniciar', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ac-context-'));
    const first = setup(true, false, new HistoryStore(dir));
    const usage: ContextInfo = {
      used: 5100, total: 100000, percent: 5.1, cacheReadTokens: 3200,
      breakdown: [{ name: 'Messages', tokens: 5100, kind: 'used' }],
    };
    const id = first.mgr.activeConversation.meta.id;
    await first.mgr.init();
    await first.mgr.handle(user('continuemos aquí'));
    first.h.nativeId('native-context');
    first.h.event({ type: 'turn-end', status: 'done' });
    // Claude comunica el uso después del fin del turno.
    first.h.context(usage);
    const snapshot = first.mgr.activeConversation.context;
    await first.mgr.handle({ type: 'new-conversation' });
    expect(first.mgr.state().context).toBeNull();
    await first.mgr.handle({ type: 'history-rename', id, title: 'Mi conversación' });
    await first.mgr.handle({ type: 'open-conversation', id });
    expect(first.mgr.state()).toMatchObject({
      conversation: { id, title: 'Mi conversación', nativeId: 'native-context' },
      context: { ...usage, reportedAt: expect.any(Number) },
    });
    expect(first.claude.adapter.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ resume: 'native-context' }),
      expect.any(Object),
    );
    expect(first.session.refreshContext).not.toHaveBeenCalled();
    await first.mgr.dispose();

    const restarted = setup(true, false, new HistoryStore(dir));
    try {
      await restarted.mgr.init();
      expect(restarted.mgr.state().context).toBeNull();
      await restarted.mgr.handle({ type: 'ready', pane: 'secondary' });
      await restarted.mgr.handle({ type: 'open-conversation', id, pane: 'secondary' });
      const reopened = restarted.posted.filter((m) => m.type === 'state' && m.pane === 'secondary').at(-1);
      expect(reopened?.type === 'state' && reopened.state.context).toEqual(snapshot);
      restarted.h.context({ used: 500, total: 100000, percent: 0.5 });
      expect(restarted.posted.at(-1)).toMatchObject({ type: 'context', pane: 'secondary', context: { used: 500 } });
      expect(restarted.mgr.state().context).toBeNull();
    } finally {
      await restarted.mgr.dispose();
    }
  });

  it('solicita contexto al proveedor al abrir una conversación anterior sin medición', async () => {
    const t = setup();
    try {
      await t.mgr.init();
      const meta = { ...t.mgr.activeConversation.meta, id: 'old-chat', nativeId: 'old-native' };
      await t.store.save(meta, [{ kind: 'user', id: 'u1', text: 'Un chat anterior', images: [] }]);
      await t.mgr.handle({ type: 'open-conversation', id: meta.id });
      expect(t.session.refreshContext).toHaveBeenCalledOnce();
      t.h.context({ used: 2500, total: 100000, percent: 2.5 });
      expect(t.mgr.state().context).toMatchObject({ used: 2500 });
    } finally {
      await t.mgr.dispose();
    }
  });

  it('filtra cuotas y proveedor inicial según enabledProviders y actualiza al guardar configuración', async () => {
    const opencode = fakeProvider('opencode', false);
    const t = setup(true, true, undefined, [opencode.adapter]);
    let cfg = { enabled: ['codex', 'opencode'] as ActiveProviderId[], paths: {}, setupDone: true };
    t.host.providerConfig = () => cfg;
    t.host.saveProviderConfig = (patch) => { cfg = { ...cfg, ...patch }; };

    await t.mgr.init();
    // claude era el default, pero no está habilitado: cae a codex
    expect(t.mgr.activeConversation.settings.provider).toBe('codex');

    await t.mgr.handle({ type: 'ready' });
    const quotasMsg = t.posted.filter((m) => m.type === 'quotas').at(-1);
    expect(quotasMsg?.type === 'quotas' && quotasMsg.quotas.map((q) => q.provider)).toEqual(['codex', 'opencode']);

    // Al deshabilitar codex y dejar solo opencode en un chat vacío, cambia automáticamente
    await t.mgr.handle({ type: 'save-config', config: { enabled: ['opencode'], paths: { opencode: '/custom/opencode' }, setupDone: true } });
    expect(t.mgr.activeConversation.settings.provider).toBe('opencode');
    const updatedQuotas = t.posted.filter((m) => m.type === 'quotas').at(-1);
    expect(updatedQuotas?.type === 'quotas' && updatedQuotas.quotas.map((q) => q.provider)).toEqual(['opencode']);
    await t.mgr.dispose();
  });
});
