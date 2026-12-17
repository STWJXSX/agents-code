import type { Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it, vi } from 'vitest';
import { ClaudeSession, type QueryFn } from '../src/adapters/claude';
import type { SessionHandlers } from '../src/adapters/types';
import type { AgentEvent, SessionSettings } from '../src/shared/protocol';
import { applyEvent } from '../src/shared/transcript';
import type { TranscriptItem } from '../src/shared/protocol';

const settings: SessionSettings = { provider: 'claude', model: 'default', effort: 'medium', mode: 'default', thinking: true, subagents: true, speed: '', ultracode: false };

/** SDK simulado: guarda las opciones, deja leer la entrada y empujar mensajes de salida. */
function fakeSdk() {
  const out: SDKMessage[] = [];
  let wake: (() => void) | null = null;
  const sent: SDKUserMessage[] = [];
  let options!: Options;
  const calls: string[] = [];
  const q = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (out.length) yield out.shift()!;
        await new Promise<void>((r) => (wake = r));
      }
    },
    interrupt: vi.fn(async () => { calls.push('interrupt'); return undefined; }),
    setModel: vi.fn(async (m?: string) => { calls.push(`model:${m}`); }),
    setPermissionMode: vi.fn(async (m: string) => { calls.push(`mode:${m}`); }),
    applyFlagSettings: vi.fn(async (s: unknown) => { calls.push(`flags:${JSON.stringify(s)}`); }),
    setMaxThinkingTokens: vi.fn(async () => {}),
    supportedModels: vi.fn(async () => [
      { value: 'default', displayName: 'Default', description: '', supportedEffortLevels: ['low', 'high'], supportsAutoMode: true },
    ]),
    getContextUsage: vi.fn(async () => ({ totalTokens: 2500, maxTokens: 200000, rawMaxTokens: 100000, percentage: 2.5, categories: [], apiUsage: { cache_read_input_tokens: 1400 } })),
    stopTask: vi.fn(async (id: string) => { calls.push(`stop:${id}`); }),
    close: vi.fn(),
  };
  const queryFn: QueryFn = ({ prompt, options: o }) => {
    options = o;
    void (async () => { for await (const m of prompt) sent.push(m); })();
    return q as unknown as Query;
  };
  return {
    queryFn, q, sent, calls,
    get options() { return options; },
    emit(...msgs: unknown[]) { out.push(...(msgs as SDKMessage[])); wake?.(); },
  };
}

function setup() {
  const sdk = fakeSdk();
  const events: AgentEvent[] = [];
  const items: TranscriptItem[] = [];
  const h: SessionHandlers = {
    event: (e) => { events.push(e); applyEvent(items, e); },
    nativeId: vi.fn(),
    context: vi.fn(),
    quota: vi.fn(),
    optionsChanged: vi.fn(),
    exit: vi.fn(),
  };
  const s = new ClaudeSession('/bin/claude', { cwd: '/tmp', settings }, h, async () => sdk.queryFn);
  return { sdk, s, h, events, items };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('ClaudeSession', () => {
  it('lanza el binario indicado sin API key y con las opciones de la sesión', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-no-usar';
    const { sdk } = setup();
    await tick();
    expect(sdk.options.pathToClaudeCodeExecutable).toBe('/bin/claude');
    expect(sdk.options.env?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(sdk.options.permissionMode).toBe('default');
    expect(sdk.options.model).toBeUndefined();
    expect(sdk.options.includePartialMessages).toBe(true);
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('envía texto e imágenes, y "enviar ahora" con prioridad now', async () => {
    const { s, sdk } = setup();
    await tick();
    s.send({ text: 'hola', images: [{ mediaType: 'image/png', data: 'AAA' }] });
    s.send({ text: 'ya', images: [] }, { now: true });
    await tick();
    expect(sdk.sent).toHaveLength(2);
    const c = sdk.sent[0].message.content as { type: string }[];
    expect(c.map((b) => b.type)).toEqual(['image', 'text']);
    expect(sdk.sent[0].priority).toBeUndefined();
    expect(sdk.sent[1].priority).toBe('now');
  });

  it('traduce streaming, herramientas y fin de turno a la transcripción', async () => {
    const { s, items, h } = setup();
    await tick();
    s.handle({ type: 'system', subtype: 'init', session_id: 'abc', apiKeySource: 'none' } as never);
    expect(h.nativeId).toHaveBeenCalledWith('abc');
    const ev = (event: unknown) => ({ type: 'stream_event', parent_tool_use_id: null, event }) as never;
    s.handle(ev({ type: 'message_start', message: { id: 'm1' } }));
    s.handle(ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } }));
    s.handle(ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'pienso' } }));
    s.handle(ev({ type: 'content_block_start', index: 1, content_block: { type: 'text' } }));
    s.handle(ev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Ho' } }));
    s.handle(ev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'la' } }));
    s.handle(ev({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't1', name: 'Read' } }));
    s.handle({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/a/b.ts' } }] } } as never);
    s.handle({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'contenido' }] } } as never);
    s.handle({ type: 'result', subtype: 'success', is_error: false, result: 'Hola' } as never);

    expect(items.map((i) => i.kind)).toEqual(['thinking', 'assistant', 'tool']);
    expect(items[1]).toMatchObject({ kind: 'assistant', text: 'Hola' });
    expect(items[2]).toMatchObject({ kind: 'tool', status: 'done', output: 'contenido', input: { file_path: '/a/b.ts' } });
  });

  it('avisa si la sesión usa una API key en vez de la suscripción', async () => {
    const { s, events } = setup();
    await tick();
    s.handle({ type: 'system', subtype: 'init', session_id: 'x', apiKeySource: 'ANTHROPIC_API_KEY' } as never);
    expect(events.some((e) => e.type === 'notice' && e.level === 'warn')).toBe(true);
  });

  it('pide permiso en el panel y responde allow/always/deny', async () => {
    const { s, sdk, items } = setup();
    await tick();
    const canUse = sdk.options.canUseTool!;
    const ctrl = new AbortController();
    const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' }];
    const p1 = canUse('Bash', { command: 'ls' }, { signal: ctrl.signal, toolUseID: 'u1', suggestions } as never);
    const p2 = canUse('Bash', { command: 'rm x' }, { signal: ctrl.signal, toolUseID: 'u2' } as never);
    expect(items.filter((i) => i.kind === 'permission')).toHaveLength(2);
    s.answerPermission('u1', 'always');
    s.answerPermission('u2', 'deny');
    const r1 = await p1;
    const r2 = await p2;
    expect(r1).toMatchObject({ behavior: 'allow', updatedPermissions: suggestions, decisionClassification: 'user_permanent' });
    expect(r2?.behavior).toBe('deny');
    expect(items.find((i) => i.id === 'u1')).toMatchObject({ status: 'always' });
  });

  it('responde a AskUserQuestion con las respuestas en updatedInput', async () => {
    const { s, sdk, items } = setup();
    await tick();
    const input = { questions: [{ question: '¿Qué base?', header: 'BD', multiSelect: false, options: [{ label: 'SQLite', description: '' }, { label: 'Postgres', description: '' }] }] };
    const p = sdk.options.canUseTool!('AskUserQuestion', input, { signal: new AbortController().signal, toolUseID: 'q1' } as never);
    expect(items[0]).toMatchObject({ kind: 'question', id: 'q1' });
    s.answerQuestion('q1', { '¿Qué base?': 'SQLite' });
    expect(await p).toMatchObject({ behavior: 'allow', updatedInput: { answers: { '¿Qué base?': 'SQLite' } } });
  });

  it('interrumpir deniega permisos pendientes y marca el turno como interrumpido', async () => {
    const { s, sdk, events } = setup();
    await tick();
    const p = sdk.options.canUseTool!('Bash', { command: 'ls' }, { signal: new AbortController().signal, toolUseID: 'u9' } as never);
    await s.interrupt();
    expect((await p)?.behavior).toBe('deny');
    expect(sdk.calls).toContain('interrupt');
    s.handle({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [] } as never);
    expect(events.at(-1)).toEqual({ type: 'turn-end', status: 'interrupted' });
  });

  it('aplica cambios de modelo, modo, effort y subagentes en caliente', async () => {
    const { s, sdk } = setup();
    await tick();
    await s.applySettings({ model: 'opus', mode: 'plan', effort: 'high', subagents: false });
    expect(sdk.calls).toEqual(['model:opus', 'mode:plan', 'flags:{"effortLevel":"high"}', 'flags:{"permissions":{"deny":["Agent","Task","mcp__agents-code__delegate"]}}']);
  });

  it('Fast mode y Ultracode: al arrancar como ajustes y en caliente con applyFlagSettings', async () => {
    const { s, sdk } = setup();
    await tick();
    expect(sdk.options.settings).toEqual({ fastMode: false, ultracode: false });
    await s.applySettings({ speed: 'fast', ultracode: true });
    await s.applySettings({ effort: 'low' });
    expect(sdk.calls).toEqual(['flags:{"fastMode":true}', 'flags:{"ultracode":true}', 'flags:{"effortLevel":"low","ultracode":true}']);
  });

  it('lee las cuotas de rate_limit_event (escala 0-1, todas las ventanas)', async () => {
    const { s, h } = setup();
    await tick();
    s.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.58, resetsAt: 1795051800 }, seven_day: { utilization: 0.51, resetsAt: 1795388400 } } } } as never);
    expect(h.quota).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'claude', status: 'ok',
      windows: [
        { id: 'five_hour', label: '5-hour session', utilization: 58, resetsAt: 1795051800000 },
        { id: 'seven_day', label: 'Weekly', utilization: 51, resetsAt: 1795388400000 },
      ],
    }));
  });

  it('un rate_limit_event rechazado marca el turno como bloqueado por cuota', async () => {
    const { s, events } = setup();
    s.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' } } as never);
    s.handle({ type: 'result', subtype: 'success', is_error: false, result: '' } as never);
    expect(events.at(-1)).toMatchObject({ type: 'turn-end', status: 'error', reason: 'quota' });
    s.handle({ type: 'result', subtype: 'success', is_error: false, result: 'Listo' } as never);
    expect(events.at(-1)).toEqual({ type: 'turn-end', status: 'done' });
  });

  it('pinta subagentes como tarjetas y permite pararlos', async () => {
    const { s, sdk, items } = setup();
    await tick();
    s.handle({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm2', content: [{ type: 'tool_use', id: 'tu1', name: 'Agent', input: { description: 'Buscar tests' } }] } } as never);
    s.handle({ type: 'system', subtype: 'task_started', task_id: 'task1', tool_use_id: 'tu1', description: 'Buscar tests', prompt: 'busca', subagent_type: 'Explore' } as never);
    s.handle({ type: 'assistant', parent_tool_use_id: 'tu1', message: { id: 'm3', content: [{ type: 'tool_use', id: 'x1', name: 'Grep', input: { pattern: 'describe' } }] } } as never);
    s.handle({ type: 'system', subtype: 'task_progress', task_id: 'task1', summary: 'Leyendo archivos', description: '', usage: {} } as never);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'subagent', title: 'Buscar tests', summary: 'Leyendo archivos', lines: ['Search “describe”'] });
    await s.stopSubagent('tu1');
    expect(sdk.calls).toContain('stop:task1');
    s.handle({ type: 'system', subtype: 'task_notification', task_id: 'task1', status: 'stopped', summary: 'parado', output_file: '' } as never);
    expect(items[0]).toMatchObject({ status: 'stopped' });
  });

  it('obtiene el uso de contexto tras cada turno', async () => {
    const { s, h } = setup();
    await tick();
    s.handle({ type: 'result', subtype: 'success', is_error: false, result: '' } as never);
    await tick();
    expect(h.context).toHaveBeenCalledWith(expect.objectContaining({ used: 2500, total: 100000, percent: 2.5, cacheReadTokens: 1400 }));
  });
});
