import { describe, expect, it, vi } from 'vitest';
import { CodexSession, snapshotToQuota } from '../src/adapters/codex';
import type { SessionHandlers } from '../src/adapters/types';
import type { AgentEvent, TranscriptItem } from '../src/shared/protocol';
import { applyEvent } from '../src/shared/transcript';
import type { LineTransport } from '../src/util/jsonrpc';

/** Servidor app-server simulado: responde a las peticiones y deja empujar notificaciones. */
function fakeServer() {
  let toClient: (l: string) => void = () => {};
  const requests: { method: string; params: any; id: number }[] = [];
  const responses = new Map<number, any>();
  const t: LineTransport = {
    write: (line) => {
      const m = JSON.parse(line);
      if (m.method && m.id !== undefined) {
        requests.push(m);
        const result = answer(m.method, m.params);
        if (result !== undefined) queueMicrotask(() => toClient(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })));
      } else if (m.id !== undefined) {
        responses.set(m.id, m.result);
      }
    },
    onLine: (fn) => (toClient = fn),
    onClose: () => {},
    kill: () => {},
  };
  function answer(method: string, params: any): any {
    switch (method) {
      case 'initialize': return { userAgent: 'x' };
      case 'account/read': return { account: null, userId: null, requiresOpenaiAuth: true };
      case 'model/list': return { data: [
        { id: 'gpt-6', model: 'gpt-6', displayName: 'GPT-6', description: '', hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], defaultReasoningEffort: 'low', serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed' }] },
      ] };
      case 'thread/resume': return { thread: { id: params.threadId }, model: 'gpt-6' };
      case 'thread/start': return { thread: { id: 'th1' }, model: 'gpt-6' };
      case 'turn/start': return { turn: { id: 'tu1', status: 'inProgress' } };
      case 'turn/steer': return {};
      case 'turn/interrupt': return {};
      case 'account/login/start': return { type: 'chatgpt', loginId: 'l1', authUrl: 'https://auth.example/login' };
      default: return {};
    }
  }
  return {
    t, requests, responses,
    notify: (method: string, params: unknown) => toClient(JSON.stringify({ jsonrpc: '2.0', method, params })),
    request: (id: number, method: string, params: unknown) => toClient(JSON.stringify({ jsonrpc: '2.0', id, method, params })),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 5));

function setup(resume?: string) {
  const srv = fakeServer();
  const items: TranscriptItem[] = [];
  const events: AgentEvent[] = [];
  const h: SessionHandlers = {
    event: (e) => { events.push(e); applyEvent(items, e); },
    nativeId: vi.fn(), context: vi.fn(), quota: vi.fn(), exit: vi.fn(), authChanged: vi.fn(), openUrl: vi.fn(),
  };
  const models = vi.fn();
  const s = new CodexSession(srv.t, { cwd: '/p', resume, settings: { provider: 'codex', model: 'default', effort: 'high', mode: 'default', thinking: false, subagents: false, speed: '', ultracode: false } }, h, { models, modes: vi.fn(), efforts: vi.fn() });
  return { srv, s, h, items, events, models };
}

describe('CodexSession', () => {
  it('distingue el límite de uso de un error de ventana de contexto', async () => {
    const { srv, events } = setup();
    await flush();
    srv.notify('turn/completed', { turn: { id: 'one', status: 'failed',
      error: { message: 'Usage unavailable', codexErrorInfo: 'usageLimitExceeded' } } });
    expect(events.at(-1)).toMatchObject({ type: 'turn-end', status: 'error', reason: 'quota' });
    srv.notify('turn/completed', { turn: { id: 'two', status: 'failed',
      error: { message: 'Context window exceeded', codexErrorInfo: 'contextWindowExceeded' } } });
    expect(events.at(-1)).toMatchObject({ type: 'turn-end', status: 'error', error: 'Context window exceeded' });
    expect(events.at(-1)).not.toMatchObject({ reason: 'quota' });
  });

  it('arranca, lista modelos y avisa si no hay sesión de ChatGPT', async () => {
    const { srv, h, events, models } = setup();
    await flush();
    expect(srv.requests.map((r) => r.method)).toEqual(['initialize', 'account/read', 'model/list']);
    expect(models.mock.calls[0][0].map((m: any) => m.id)).toEqual(['default', 'gpt-6']);
    expect(models.mock.calls[0][0][1].speeds).toEqual([{ id: 'priority', label: 'Fast', description: '2x speed' }]);
    expect(h.authChanged).toHaveBeenCalledWith(false);
    expect(events.find((e) => e.type === 'notice')).toMatchObject({ action: 'login' });
  });

  it('crea el hilo con el primer mensaje y manda modo, effort y sandbox en el turno', async () => {
    const { srv, s, h } = setup();
    await flush();
    s.send({ text: 'hola', images: [] });
    await flush();
    const start = srv.requests.find((r) => r.method === 'thread/start')!;
    expect(start.params).toMatchObject({ cwd: '/p', approvalPolicy: 'on-request', sandbox: 'workspace-write' });
    expect(h.nativeId).toHaveBeenCalledWith('th1');
    const turn = srv.requests.find((r) => r.method === 'turn/start')!;
    expect(turn.params).toMatchObject({
      threadId: 'th1', effort: 'high', approvalPolicy: 'on-request', approvalsReviewer: 'user', serviceTier: 'default',
      sandboxPolicy: { type: 'workspaceWrite' }, collaborationMode: { mode: 'default', settings: { model: 'gpt-6' } },
    });
    expect(turn.params.input).toEqual([{ type: 'text', text: 'hola', text_elements: [] }]);
    expect(turn.params.model).toBeUndefined();
  });

  it('retoma el mismo hilo para recuperar el uso sin iniciar un turno', async () => {
    const { srv, s, h } = setup('saved-thread');
    await s.refreshContext();
    expect(srv.requests.find((r) => r.method === 'thread/resume')?.params).toMatchObject({
      threadId: 'saved-thread', excludeTurns: false,
    });
    expect(srv.requests.some((r) => r.method === 'turn/start' || r.method === 'thread/start')).toBe(false);
    srv.notify('thread/tokenUsage/updated', {
      threadId: 'saved-thread',
      tokenUsage: {
        total: {},
        last: { totalTokens: 6800, inputTokens: 6000, cachedInputTokens: 4400, outputTokens: 800, reasoningOutputTokens: 300 },
        modelContextWindow: 100000,
      },
    });
    expect(h.context).toHaveBeenCalledWith(expect.objectContaining({
      used: 6800,
      percent: expect.closeTo(6.8),
      breakdown: expect.arrayContaining([{ name: 'Cached input (last request)', tokens: 4400, kind: 'used' }]),
    }));
  });

  it('modo Plan, "Approve for me" y velocidad Fast viajan en el turno', async () => {
    const { srv, s } = setup();
    await flush();
    await s.applySettings({ mode: 'plan', speed: 'priority' });
    s.send({ text: 'planifica', images: [] });
    await flush();
    let turn = srv.requests.filter((r) => r.method === 'turn/start').at(-1)!;
    expect(turn.params).toMatchObject({ serviceTier: 'priority', collaborationMode: { mode: 'plan', settings: { model: 'gpt-6', reasoning_effort: 'high' } } });
    srv.notify('turn/completed', { turn: { id: 'tu1', status: 'completed', error: null } });
    await s.applySettings({ mode: 'auto-review', speed: '' });
    s.send({ text: 'hazlo', images: [] });
    await flush();
    turn = srv.requests.filter((r) => r.method === 'turn/start').at(-1)!;
    expect(turn.params).toMatchObject({ approvalsReviewer: 'auto_review', serviceTier: 'default', collaborationMode: { mode: 'default' } });
  });

  it('pide la API experimental al iniciar (necesaria para Plan)', async () => {
    const { srv } = setup();
    await flush();
    expect(srv.requests[0].params.capabilities).toMatchObject({ experimentalApi: true });
  });

  it('"enviar ahora" usa turn/steer con el turno en curso', async () => {
    const { srv, s } = setup();
    await flush();
    s.send({ text: 'uno', images: [] });
    await flush();
    s.send({ text: 'ya', images: [] }, { now: true });
    await flush();
    expect(srv.requests.find((r) => r.method === 'turn/steer')!.params).toMatchObject({ threadId: 'th1', expectedTurnId: 'tu1' });
  });

  it('traduce mensajes, comandos, parches, razonamiento y fin de turno', async () => {
    const { srv, items, h } = setup();
    await flush();
    srv.notify('item/reasoning/summaryTextDelta', { itemId: 'r1', delta: 'Pienso', summaryIndex: 0 });
    srv.notify('item/started', { item: { type: 'commandExecution', id: 'c1', command: 'ls', cwd: '/p' } });
    srv.notify('item/completed', { item: { type: 'commandExecution', id: 'c1', command: 'ls', aggregatedOutput: 'a\nb', status: 'completed', exitCode: 0 } });
    srv.notify('item/started', { item: { type: 'fileChange', id: 'f1', changes: [{ path: 'a.ts', diff: '@@ -1 +1 @@\n-a\n+b', kind: { type: 'update' } }], status: 'inProgress' } });
    srv.notify('item/completed', { item: { type: 'fileChange', id: 'f1', changes: [{ path: 'a.ts', diff: '@@ -1 +1 @@\n-a\n+b', kind: { type: 'update' } }], status: 'completed' } });
    srv.notify('item/agentMessage/delta', { itemId: 'm1', delta: 'Lis' });
    srv.notify('item/agentMessage/delta', { itemId: 'm1', delta: 'to' });
    srv.notify('item/completed', { item: { type: 'agentMessage', id: 'm1', text: 'Listo' } });
    srv.notify('thread/tokenUsage/updated', { tokenUsage: { total: {}, last: { totalTokens: 5000, inputTokens: 4000, cachedInputTokens: 1000, outputTokens: 1000, reasoningOutputTokens: 200 }, modelContextWindow: 100000 } });
    srv.notify('turn/completed', { turn: { id: 'tu1', status: 'completed', error: null } });
    await flush();
    const rest = items.filter((i) => i.kind !== 'notice'); // el aviso de login del arranque
    expect(rest.map((i) => i.kind)).toEqual(['thinking', 'tool', 'tool', 'assistant']);
    expect(rest[1]).toMatchObject({ name: 'Bash', status: 'done', output: 'a\nb' });
    expect(rest[2]).toMatchObject({ name: 'Patch', status: 'done', diffs: [{ path: 'a.ts' }] });
    expect(rest[3]).toMatchObject({ text: 'Listo' });
    expect(h.context).toHaveBeenCalledWith(expect.objectContaining({ used: 5000, total: 100000, percent: 5 }));
  });

  it('responde aprobaciones de comandos y preguntas del servidor', async () => {
    const { srv, s, items } = setup();
    await flush();
    srv.request(901, 'item/commandExecution/requestApproval', { itemId: 'c2', command: 'rm -rf build', reason: 'limpiar' });
    srv.request(902, 'item/tool/requestUserInput', { itemId: 'q1', questions: [{ id: 'db', header: 'DB', question: '¿Qué base?', isOther: true, isSecret: false, options: [{ label: 'SQLite', description: '' }] }] });
    await flush();
    expect(items.map((i) => i.kind)).toEqual(['notice', 'permission', 'question']);
    s.answerPermission('c2:approval', 'always');
    s.answerQuestion('q1:input', { '¿Qué base?': 'SQLite' });
    await flush();
    expect(srv.responses.get(901)).toEqual({ decision: 'acceptForSession' });
    expect(srv.responses.get(902)).toEqual({ answers: { db: { answers: ['SQLite'] } } });
  });

  it('interrumpe el turno en curso y abre el login de ChatGPT en el navegador', async () => {
    const { srv, s, h } = setup();
    await flush();
    s.send({ text: 'uno', images: [] });
    await flush();
    await s.interrupt();
    expect(srv.requests.find((r) => r.method === 'turn/interrupt')!.params).toEqual({ threadId: 'th1', turnId: 'tu1' });
    await s.login();
    expect(h.openUrl).toHaveBeenCalledWith('https://auth.example/login');
  });

  it('convierte los límites de la cuenta en ventanas de cuota', () => {
    const q = snapshotToQuota({ primary: { usedPercent: 18.4, windowDurationMins: 300, resetsAt: 1795051800 }, secondary: { usedPercent: 9, windowDurationMins: 10080, resetsAt: null }, planType: 'plus' } as never);
    expect(q).toMatchObject({ status: 'ok', plan: 'plus', windows: [
      { id: 'primary', label: '5-hour', utilization: 18, resetsAt: 1795051800000 },
      { id: 'secondary', label: 'Weekly', utilization: 9 },
    ] });
  });
});
