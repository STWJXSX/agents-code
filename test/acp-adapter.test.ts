import { agent, methods, ndJsonStream, RequestError } from '@agentclientprotocol/sdk';
import { describe, expect, it, vi } from 'vitest';
import { AcpAdapter, AcpSession, AGY_SPEC, BYPASS_MODE, OPENCODE_SPEC, VIBE_SPEC } from '../src/adapters/acp';
import type { SessionHandlers } from '../src/adapters/types';
import type { TranscriptItem } from '../src/shared/protocol';
import { applyEvent } from '../src/shared/transcript';

/** Dos tuberías en memoria: cliente ↔ agente ACP falso hecho con la propia librería. */
function pipePair() {
  const a = new TransformStream<Uint8Array, Uint8Array>();
  const b = new TransformStream<Uint8Array, Uint8Array>();
  return { client: ndJsonStream(a.writable, b.readable), agent: ndJsonStream(b.writable, a.readable) };
}

const CONFIG = [
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'accept-edits', options: [
    { value: 'ask', name: 'Ask' }, { value: 'accept-edits', name: 'Accept Edits' }, { value: 'auto-approve', name: 'Auto Approve' },
  ] },
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'large', options: [{ value: 'large', name: 'Large' }, { value: 'medium', name: 'Medium' }] },
  { id: 'thinking', name: 'Thinking', category: 'thinking', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
];

function setup(settings = { mode: '', model: 'default', effort: '' }, resume?: string) {
  const p = pipePair();
  const calls: { method: string; params: any }[] = [];
  let permission: Promise<any> | undefined;
  agent({ name: 'fake' })
    .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } }, authMethods: [] }) as never)
    .onRequest(methods.agent.session.new, () => ({ sessionId: 's1', configOptions: CONFIG }) as never)
    .onRequest(methods.agent.session.load, async ({ params, client }) => {
      calls.push({ method: 'load', params });
      const up = (update: unknown) => client.notify(methods.client.session.update, { sessionId: params.sessionId, update } as never);
      await up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Mensaje del historial' } });
      await up({ sessionUpdate: 'usage_update', used: 12345, size: 100000 });
      return { configOptions: CONFIG } as never;
    })
    .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
      calls.push({ method: 'set', params });
      return { configOptions: CONFIG } as never;
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      calls.push({ method: 'prompt', params });
      const up = (update: unknown) => client.notify(methods.client.session.update, { sessionId: 's1', update } as never);
      await up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'pienso' } });
      await up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'bash: ls', kind: 'execute', status: 'in_progress', rawInput: { command: 'ls' } });
      permission = client.request(methods.client.session.requestPermission, {
        sessionId: 's1', toolCall: { toolCallId: 't1', title: 'bash: ls' },
        options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }, { optionId: 'n', name: 'Deny', kind: 'reject_once' }],
      } as never);
      const r = await permission;
      calls.push({ method: 'permission-result', params: r });
      await up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'a.txt' } }] });
      await up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hecho' } });
      await up({ sessionUpdate: 'usage_update', used: 7466, size: 400000 });
      return { stopReason: 'end_turn' } as never;
    })
    .connect(p.agent);

  const items: TranscriptItem[] = [];
  const h: SessionHandlers = {
    event: (e) => applyEvent(items, e),
    nativeId: vi.fn(), context: vi.fn(), quota: vi.fn(), exit: vi.fn(), settingsChanged: vi.fn(),
  };
  const learn = { models: vi.fn(), modes: vi.fn(), efforts: vi.fn() };
  const s = new AcpSession(
    { stream: p.client, kill: () => {}, onExit: () => {} },
    VIBE_SPEC,
    { cwd: '/p', resume, settings: { provider: 'vibe', thinking: false, subagents: false, speed: '', ultracode: false, ...settings } },
    h,
    learn,
  );
  return { s, h, items, calls, learn };
}

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe('AcpSession (Vibe / agy)', () => {
  it('publica modos, modelos y effort desde configOptions y adopta los actuales', async () => {
    const { h, learn } = setup();
    await wait();
    expect(learn.modes.mock.calls[0][0].map((m: any) => [m.id, m.kind])).toEqual([['ask', 'ask'], ['accept-edits', 'edits'], ['auto-approve', 'bypass']]);
    expect(learn.models.mock.calls[0][0].map((m: any) => m.id)).toEqual(['large', 'medium']);
    expect(learn.efforts).toHaveBeenCalledWith(['low', 'high']);
    expect(h.settingsChanged).toHaveBeenCalledWith({ mode: 'accept-edits', model: 'large', effort: 'high' });
    expect(h.nativeId).toHaveBeenCalledWith('s1');
  });

  it('toma la medición al retomar sin duplicar los mensajes del historial', async () => {
    const { calls, h, items } = setup(undefined, 'saved-session');
    await vi.waitFor(() => expect(h.nativeId).toHaveBeenCalledWith('saved-session'));
    expect(calls[0]).toMatchObject({ method: 'load', params: { sessionId: 'saved-session' } });
    expect(h.context).toHaveBeenCalledWith(expect.objectContaining({ used: 12345, total: 100000 }));
    expect(items).toEqual([]);
  });

  it('aplica los ajustes elegidos que difieren de los del agente', async () => {
    const { calls } = setup({ mode: 'ask', model: 'medium', effort: 'low' });
    await wait();
    expect(calls.filter((c) => c.method === 'set').map((c) => [c.params.configId, c.params.value])).toEqual([
      ['mode', 'ask'], ['model', 'medium'], ['thinking', 'low'],
    ]);
  });

  it('hace un turno completo: razonamiento, herramienta con permiso, texto y contexto', async () => {
    const { s, items, calls, h } = setup();
    await wait();
    const done = new Promise<void>((resolve) => {
      const orig = h.event;
      h.event = (e) => { orig(e); if (e.type === 'turn-end') resolve(); };
    });
    s.send({ text: 'lista', images: [{ mediaType: 'image/png', data: 'AAA' }] });
    await wait();
    const perm = items.find((i) => i.kind === 'permission')!;
    expect(perm).toMatchObject({ title: 'bash: ls', noAlways: true });
    s.answerPermission(perm.id, 'allow');
    await done;
    expect(calls.find((c) => c.method === 'prompt')!.params.prompt).toEqual([
      { type: 'image', mimeType: 'image/png', data: 'AAA' }, { type: 'text', text: 'lista' },
    ]);
    expect(calls.find((c) => c.method === 'permission-result')!.params).toEqual({ outcome: { outcome: 'selected', optionId: 'y' } });
    expect(items.map((i) => i.kind)).toEqual(['thinking', 'tool', 'permission', 'assistant']);
    expect(items[1]).toMatchObject({ title: 'bash: ls', status: 'done', output: 'a.txt', toolKind: 'execute' });
    expect(h.context).toHaveBeenCalledWith(expect.objectContaining({ used: 7466, total: 400000 }));
  });

  it('agy: turno que abre él solo al acabar un comando en segundo plano (verificado el 19-11-2026)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const events: any[] = [];
      const { s } = setup();
      (s as any).h = { ...(s as any).h, event: (e: any) => events.push(e) };
      vi.setSystemTime(Date.now() + 10_000);
      const up = (update: unknown) => s.update({ sessionId: 's1', update } as never);
      // Sin session/prompt en curso: llega el fin del comando y luego el mensaje del agente.
      up({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', title: 'sleep 20; echo BG-DONE', status: 'completed', kind: 'execute' });
      up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'The background command finished.' } });
      expect(events.map((e) => e.type)).toEqual(['background-done', 'tool-start', 'tool-end', 'text-delta']);
      expect(events[0]).toMatchObject({ id: 'c1', title: 'sleep 20; echo BG-DONE', status: 'completed' });
      vi.advanceTimersByTime(6100);
      expect(events.at(-1)).toEqual({ type: 'turn-end', status: 'done' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('agy: ask_question se muestra como tarjeta y la respuesta vuelve como prompt', async () => {
    const { s, items } = setup();
    await wait();
    // Tal cual lo envía agy 1.5.11 (capturado el 19-11-2026).
    const qs = [
      { is_multi_select: false, options: ['(Recommended) Blue', 'Red', 'Green'], question: 'What is your favourite color?' },
      { is_multi_select: true, options: ['Cat', 'Dog', 'Fish'], question: 'Which pets do you like?' },
    ];
    const ask = (status: string, kind = 'tool_call') =>
      s.update({ sessionId: 's1', update: { sessionUpdate: kind, toolCallId: 'q1', name: 'ask_question', args: { questions: qs }, status, kind: 'other', title: 'Run ask_question', rawInput: { questions: qs } } } as never);
    ask('in_progress');
    ask('pending', 'tool_call_update');
    s.update({ sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\nWhat is your favourite color?\n- [1] (Recommended) Blue' } } } as never);

    expect(items.map((i) => i.kind)).toEqual(['question']);
    const q = items[0] as Extract<TranscriptItem, { kind: 'question' }>;
    expect(q.questions[0].options[0]).toEqual({ label: 'Blue', description: 'Recommended' });
    expect(q.questions[1].multiSelect).toBe(true);

    const reply = s.answerQuestion('q1', { 'What is your favourite color?': 'Blue', 'Which pets do you like?': 'Cat, Dog' });
    expect(reply).toBe('What is your favourite color?\n→ Blue\n\nWhich pets do you like?\n→ Cat, Dog');
    expect(q.answers).toEqual({ 'What is your favourite color?': 'Blue', 'Which pets do you like?': 'Cat, Dog' });
    expect(s.answerQuestion('q1', null)).toBeUndefined();
  });

  it('agy: añade "No permissions" y lo aplica reiniciando con --dangerously-skip-permissions', async () => {
    const launched: string[][] = [];
    const a = new AcpAdapter(AGY_SPEC, () => '/bin/agy', (_bin, args) => {
      launched.push(args);
      return { stream: pipePair().client, kill: () => {}, onExit: () => {} };
    });
    (a as unknown as { bin: string }).bin = '/bin/agy';
    a.restore({ modes: [{ id: 'default', label: 'Default', kind: 'ask' }] });
    expect(a.modes().map((m) => [m.id, m.kind])).toEqual([['default', 'ask'], [BYPASS_MODE, 'bypass']]);
    const base = { provider: 'agy' as const, model: 'default', effort: '', thinking: false, subagents: false, speed: '', ultracode: false };
    expect(a.restartFor({ ...base, mode: 'default' }, { ...base, mode: BYPASS_MODE })).toBe(true);
    expect(a.restartFor({ ...base, mode: 'default' }, { ...base, mode: 'plan' })).toBe(false);
    const h = { event: vi.fn(), nativeId: vi.fn(), context: vi.fn(), quota: vi.fn(), exit: vi.fn() };
    a.start({ cwd: '/p', settings: { ...base, mode: BYPASS_MODE } }, h).dispose();
    a.start({ cwd: '/p', settings: { ...base, mode: 'default' } }, h).dispose();
    expect(launched).toEqual([['acp', '--dangerously-skip-permissions'], ['acp']]);
    expect(new AcpAdapter(VIBE_SPEC, () => undefined).restartFor({ ...base, mode: 'ask' }, { ...base, mode: BYPASS_MODE })).toBe(false);
  });

  it('agy: pasa variables de entorno extra (AGY_CLI_AUTO_COMPACT_OVERRIDE) al arrancar y compacta con /compact', async () => {
    const envs: (Record<string, string> | undefined)[] = [];
    const prompts: unknown[] = [];
    const a = new AcpAdapter(
      AGY_SPEC,
      () => '/bin/agy',
      (_bin, _args, _cwd, env) => {
        envs.push(env);
        const p = pipePair();
        agent({ name: 'fake-agy' })
          .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] }) as never)
          .onRequest(methods.agent.session.new, () => ({ sessionId: 's-agy', configOptions: CONFIG }) as never)
          .onRequest(methods.agent.session.prompt, ({ params }) => {
            prompts.push(params.prompt);
            return { stopReason: 'end_turn' } as never;
          })
          .connect(p.agent);
        return { stream: p.client, kill: () => {}, onExit: () => {} };
      },
      () => ({ AGY_CLI_AUTO_COMPACT_OVERRIDE: '200K' }),
    );
    (a as unknown as { bin: string }).bin = '/bin/agy';
    const events: any[] = [];
    const done = new Promise<void>((resolve) => {
      const s = a.start(
        { cwd: '/p', settings: { provider: 'agy', model: 'default', effort: '', mode: '', thinking: false, subagents: false, speed: '', ultracode: false } },
        { event: (e) => { events.push(e); if (e.type === 'turn-end') resolve(); }, nativeId: vi.fn(), context: vi.fn(), quota: vi.fn(), exit: vi.fn() },
      );
      void wait().then(() => s.compact?.());
    });
    await done;
    expect(envs).toEqual([{ AGY_CLI_AUTO_COMPACT_OVERRIDE: '200K' }]);
    expect(prompts).toEqual([[{ type: 'text', text: '/compact' }]]);
    expect(events[0]).toEqual({ type: 'notice', level: 'info', text: 'Compacting conversation…' });
  });

  it('gestiona la cuenta de Gemini mediante los métodos ACP de autenticación', async () => {
    const signOut = vi.fn();
    const spawn = () => {
      const p = pipePair();
      const conn = agent({ name: 'fake-agy' })
        .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1 }))
        .onRequest(methods.agent.logout, () => { signOut(); })
        .onRequest(methods.agent.session.list, () => { throw RequestError.authRequired(); })
        .connect(p.agent);
      return { stream: p.client, kill: () => conn.close(), onExit: () => {} };
    };
    const adapter = new AcpAdapter(AGY_SPEC, () => process.execPath, spawn);
    await adapter.detect();
    await expect(adapter.account!()).resolves.toEqual({ signedIn: false });
    await adapter.signOut!();
    expect(signOut).toHaveBeenCalledOnce();
  });

  it('soporta OpenCode por ACP sin exigir métodos de cuenta propios de Gemini/Vibe', async () => {
    const adapter = new AcpAdapter(OPENCODE_SPEC, () => process.execPath);
    const status = await adapter.detect();
    expect(status.id).toBe('opencode');
    expect(status.installed).toBe(true);
    expect(adapter.account).toBeUndefined();
    expect(adapter.signOut).toBeUndefined();
    await expect(adapter.quota()).resolves.toMatchObject({ provider: 'opencode', status: 'no-data' });
  });
});
