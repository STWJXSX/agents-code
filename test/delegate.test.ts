import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter, Session, SessionHandlers, SessionOptions } from '../src/adapters/types';
import { McpServer } from '../src/delegate/mcp-server';
import { HistoryStore } from '../src/history';
import { MAX_FOREGROUND_MS, SessionManager, taskReport, type ManagerHost } from '../src/session-manager';
import type { HostToView, ModeInfo, ProviderId, TranscriptItem, UserMessage } from '../src/shared/protocol';

const MODES: ModeInfo[] = [
  { id: 'default', label: 'Ask', kind: 'ask' },
  { id: 'bypassPermissions', label: 'No permissions', kind: 'bypass' },
];

interface Fake {
  sent: { msg: UserMessage; now?: boolean }[];
  opts?: SessionOptions;
  h?: SessionHandlers;
  session: Session;
}

function fakeAdapter(id: ProviderId, injectMidTurn: boolean): { adapter: AgentAdapter; sessions: Fake[] } {
  const sessions: Fake[] = [];
  const adapter: AgentAdapter = {
    id,
    detect: async () => ({ id, installed: true, available: true }),
    capabilities: () => ({ modes: MODES, effort: false, thinking: false, subagents: true, injectMidTurn, images: false, context: false, messageSubagent: false, stopSubagent: false }),
    models: () => [],
    modes: () => MODES,
    restore: () => {},
    snapshot: () => ({}),
    defaults: () => ({ model: 'default', effort: '', mode: 'default' }),
    start: (o, h) => {
      const f: Fake = {
        sent: [], opts: o, h,
        session: {
          send: (msg, x) => f.sent.push({ msg, now: x?.now }),
          interrupt: vi.fn(async () => { h.event({ type: 'turn-end', status: 'interrupted' }); }),
          applySettings: vi.fn(async () => {}),
          answerPermission: vi.fn(),
          answerQuestion: vi.fn(),
          refreshContext: vi.fn(async () => {}),
          dispose: vi.fn(),
        },
      };
      sessions.push(f);
      return f.session;
    },
  };
  return { adapter, sessions };
}

const servers: McpServer[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

async function setup() {
  const claude = fakeAdapter('claude', true);
  const agy = fakeAdapter('agy', false);
  const posted: HostToView[] = [];
  const notify = vi.fn();
  const host: ManagerHost = {
    post: (m) => posted.push(m),
    cwd: () => '/home/u/proyecto',
    defaults: () => ({ provider: 'claude', model: 'default', effort: '', mode: 'default', thinking: false, subagents: true, speed: '', ultracode: false }),
    providerDefaults: () => undefined,
    saveDefaults: vi.fn(),
    saveAdapterCache: vi.fn(),
    saveQuota: vi.fn(),
    savedQuotas: () => [],
    confirmBypass: vi.fn(async () => true),
    accent: () => '',
    openFile: vi.fn(),
    openUrl: vi.fn(),
    install: vi.fn(),
    copy: vi.fn(),
    openInEditor: vi.fn(),
    notify,
    mcpBridge: () => ({ command: '/usr/bin/node', args: ['/ext/dist/mcp-bridge.js'], env: { ELECTRON_RUN_AS_NODE: '1' } }),
  };
  const mcp = new McpServer();
  servers.push(mcp);
  const store = new HistoryStore(mkdtempSync(join(tmpdir(), 'ac-deleg-')));
  const mgr = new SessionManager(new Map<ProviderId, AgentAdapter>([['claude', claude.adapter], ['agy', agy.adapter]]), store, host, mcp);
  await mgr.init();
  await mgr.handle({ type: 'send', message: { text: 'hola', images: [] } });
  const parent = claude.sessions[0];
  let rpcId = 0;
  const rpc = async (method: string, params: unknown) => {
    const r = await fetch(parent.opts!.mcp!.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
    return (await r.json()) as { result: { tools?: { name: string; inputSchema: { properties: { agent: { enum: string[] } } } }[]; content?: { text: string }[]; isError?: boolean } };
  };
  const items = () => mgr.activeConversation.items;
  const card = () => items().find((i) => i.kind === 'subagent') as Extract<TranscriptItem, { kind: 'subagent' }>;
  return { mgr, claude, agy, parent, rpc, items, card, notify, posted };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

describe('delegate: subagentes de otras IAs', () => {
  it('ofrece la herramienta por MCP (y el puente a las IAs que solo hablan stdio)', async () => {
    const t = await setup();
    expect(t.parent.opts!.mcp!.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[\w-]+$/);
    expect(t.parent.opts!.mcp!.bridge.args).toEqual(['/ext/dist/mcp-bridge.js', t.parent.opts!.mcp!.url]);
    const init = await t.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'agents-code' } });
    const list = await t.rpc('tools/list', {});
    expect(list.result.tools![0].name).toBe('delegate');
    expect(list.result.tools![0].inputSchema.properties.agent.enum).toEqual(['claude', 'gemini']);
  });

  it('primer plano: abre una sesión hija, pinta la tarjeta, reenvía permisos y devuelve el resultado', async () => {
    const t = await setup();
    const call = t.rpc('tools/call', { name: 'delegate', arguments: { agent: 'gemini', task: 'Revisa el README', title: 'Review README' } });
    await tick();
    const child = t.agy.sessions[0];
    expect(child).toBeDefined();
    expect(child.opts!.mcp).toBeUndefined(); // un subagente no delega a su vez
    expect(child.opts!.cwd).toBe('/home/u/proyecto');
    expect(child.sent[0].msg.text).toContain('Revisa el README');
    expect(t.card()).toMatchObject({ title: 'Review README', status: 'running', delegate: { provider: 'agy', background: false } });

    child.h!.event({ type: 'tool-start', id: 'r1', name: 'read', title: 'Read README.md', input: {} });
    child.h!.event({ type: 'tool-start', id: 'r1', name: 'read', title: 'Read README.md', input: {} }); // ACP repite
    child.h!.event({ type: 'permission-request', id: 'p1', tool: 'edit', title: 'Edit README.md', detail: '', input: {} });
    expect(t.card().lines).toEqual(['Read README.md']);
    const perm = t.items().find((i) => i.kind === 'permission')!;
    expect(perm.id).toMatch(/^child:.+:p1$/);
    await t.mgr.handle({ type: 'permission', id: perm.id, decision: 'allow' });
    expect(child.session.answerPermission).toHaveBeenCalledWith('p1', 'allow');

    child.h!.event({ type: 'tool-start', id: 'e1', name: 'Edit', input: { file_path: '/home/u/proyecto/README.md' } });
    child.h!.event({ type: 'tool-end', id: 'e1', output: '', isError: false });
    child.h!.event({ type: 'text-delta', id: 'm1', text: 'He corregido dos erratas.' });
    child.h!.event({ type: 'turn-end', status: 'done' });

    const r = await call;
    expect(r.result.isError).toBe(false);
    expect(r.result.content![0].text).toBe('He corregido dos erratas.\n\nFiles changed:\n- /home/u/proyecto/README.md');
    expect(t.card()).toMatchObject({ status: 'completed', result: 'He corregido dos erratas.' });
    expect(t.notify).toHaveBeenCalledWith('Gemini (agy) subagent finished: Review README', expect.any(String), 'info');
    expect(child.session.dispose).toHaveBeenCalled();
  });

  it('segundo plano: responde enseguida y, al acabar, reactiva a la IA principal con el resultado', async () => {
    const t = await setup();
    const r = await t.rpc('tools/call', { name: 'delegate', arguments: { agent: 'gemini', task: 'Lanza los tests', background: true } });
    expect(r.result.content![0].text).toMatch(/^Started Gemini \(agy\) in the background/);
    expect(t.posted.filter((m) => m.type === 'tasks').at(-1)).toMatchObject({ tasks: [{ provider: 'agy', kind: 'delegate', title: 'Lanza los tests' }] });

    t.parent.h!.event({ type: 'turn-end', status: 'done' }); // la principal termina su turno
    expect(t.mgr.activeConversation.busy).toBe(false);
    expect(t.card().status).toBe('running'); // la tarjeta sigue trabajando

    const child = t.agy.sessions[0];
    child.h!.event({ type: 'text-delta', id: 'm1', text: '42 tests OK' });
    child.h!.event({ type: 'turn-end', status: 'done' });

    // La principal se activa sola con el resultado; en el chat se ve como aviso, no como mensaje del usuario.
    const wake = t.parent.sent.at(-1)!;
    expect(wake.msg.text).toMatch(/^\[Background task finished\] The Gemini \(agy\) subagent “Lanza los tests” has finished/);
    expect(wake.msg.text).toContain('42 tests OK');
    expect(t.mgr.activeConversation.busy).toBe(true);
    const last = t.items().at(-1)!;
    expect(last).toMatchObject({ kind: 'notice', text: expect.stringContaining('finished in the background') });
    expect(t.items().filter((i) => i.kind === 'user')).toHaveLength(1);
    expect(t.posted.filter((m) => m.type === 'tasks').at(-1)).toMatchObject({ tasks: [] });
  });

  it('segundo plano con la principal ocupada: se inyecta en el turno si la IA lo admite', async () => {
    const t = await setup();
    await t.rpc('tools/call', { name: 'delegate', arguments: { agent: 'gemini', task: 'x', background: true } });
    const child = t.agy.sessions[0];
    child.h!.event({ type: 'turn-end', status: 'done' });
    expect(t.parent.sent.at(-1)).toMatchObject({ now: true });
  });

  it('■ para el subagente: la herramienta responde "stopped" y se interrumpe la sesión hija', async () => {
    const t = await setup();
    const call = t.rpc('tools/call', { name: 'delegate', arguments: { agent: 'gemini', task: 'algo largo' } });
    await tick();
    const child = t.agy.sessions[0];
    child.h!.event({ type: 'tool-start', id: 'b1', name: 'Bash', input: { command: 'sleep 100' } });
    await t.mgr.handle({ type: 'subagent-stop', id: t.card().id });
    const r = await call;
    expect(r.result.content![0].text).toMatch(/^The user stopped the Gemini \(agy\) subagent/);
    expect(t.card().status).toBe('stopped');
  });

  it('si la IA principal no puede esperar más (Mistral: 60 s), la tarea pasa sola a segundo plano', async () => {
    MAX_FOREGROUND_MS.claude = 60;
    try {
      const t = await setup();
      const r = await t.rpc('tools/call', { name: 'delegate', arguments: { agent: 'gemini', task: 'algo largo', title: 'Long job' } });
      expect(r.result.content![0].text).toMatch(/still working, so it continues in the background/);
      expect(t.card().lines.at(-1)).toBe('Continuing in the background…');
      t.parent.h!.event({ type: 'turn-end', status: 'done' });
      const child = t.agy.sessions[0];
      child.h!.event({ type: 'text-delta', id: 'm', text: 'Hecho.' });
      child.h!.event({ type: 'turn-end', status: 'done' });
      expect(t.parent.sent.at(-1)!.msg.text).toMatch(/^\[Background task finished\] The Gemini \(agy\) subagent “Long job”/);
    } finally {
      delete MAX_FOREGROUND_MS.claude;
    }
  });

  it('Correct… escribe directamente a la sesión hija', async () => {
    const t = await setup();
    void t.rpc('tools/call', { name: 'delegate', arguments: { agent: 'gemini', task: 'algo' } }).catch(() => {});
    await tick();
    await t.mgr.handle({ type: 'subagent-message', id: t.card().id, text: 'usa pnpm, no npm' });
    const child = t.agy.sessions[0];
    // Gemini no admite inyectar a mitad de turno: va a su cola y sale al acabar el turno.
    child.h!.event({ type: 'turn-end', status: 'done' });
    expect(child.sent.map((s) => s.msg.text).at(-1)).toBe('usa pnpm, no npm');
    expect(t.card().status).toBe('running'); // la tarea sigue mientras haya trabajo pendiente
    expect(t.card().lines.at(-1)).toBe('↳ You: usa pnpm, no npm');
  });

  it('con el interruptor Subagents apagado, la herramienta se niega', async () => {
    const t = await setup();
    await t.mgr.handle({ type: 'set-settings', settings: { subagents: false } });
    const r = await t.rpc('tools/call', { name: 'delegate', arguments: { agent: 'gemini', task: 'x' } });
    expect(r.result.isError).toBe(true);
    expect(r.result.content![0].text).toMatch(/turned subagents off/);
    expect(t.agy.sessions).toHaveLength(0);
  });

  it('el modo sin permisos de la principal pasa a la sesión hija', async () => {
    const t = await setup();
    await t.mgr.handle({ type: 'set-settings', settings: { mode: 'bypassPermissions' } });
    void t.rpc('tools/call', { name: 'delegate', arguments: { agent: 'gemini', task: 'x' } }).catch(() => {});
    await tick();
    expect(t.agy.sessions[0].opts!.settings.mode).toBe('bypassPermissions');
  });
});

describe('Tareas en segundo plano propias de la IA (Claude)', () => {
  it('cuenta las tareas, avisa al acabar y marca como ocupado el turno que Claude abre solo', async () => {
    const t = await setup();
    t.parent.h!.event({ type: 'background-tasks', tasks: [{ id: 'b1', title: 'Run the build' }] });
    expect(t.posted.filter((m) => m.type === 'tasks').at(-1)).toMatchObject({ tasks: [{ id: 'b1', kind: 'background', title: 'Run the build' }] });
    t.parent.h!.event({ type: 'turn-end', status: 'done' });
    t.parent.h!.event({ type: 'background-done', id: 'b1', title: 'Run the build', status: 'completed' });
    t.parent.h!.event({ type: 'background-tasks', tasks: [] });
    expect(t.notify).toHaveBeenCalledWith('Claude · background task finished: Run the build', expect.any(String));
    expect(t.mgr.activeConversation.busy).toBe(false);
    t.parent.h!.event({ type: 'text-delta', id: 'auto', text: 'The build passed.' });
    expect(t.mgr.activeConversation.busy).toBe(true);
    t.parent.h!.event({ type: 'turn-end', status: 'done' });
    expect(t.mgr.activeConversation.busy).toBe(false);
  });
});

describe('taskReport', () => {
  it('toma lo dicho tras la última herramienta y los archivos editados', () => {
    const r = taskReport([
      { kind: 'assistant', id: 'a', text: 'Voy a mirar.' },
      { kind: 'tool', id: 't', name: 'Patch', input: {}, diffs: [{ path: 'src/a.ts' }], status: 'done' },
      { kind: 'assistant', id: 'b', text: 'Listo.' },
    ]);
    expect(r).toEqual({ text: 'Listo.', files: ['src/a.ts'], error: undefined });
  });
});
