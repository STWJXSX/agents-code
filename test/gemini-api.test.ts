import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyEdit, cleanSchema, GeminiApiAdapter, globToRegExp, mergeParts, modelEfforts, pickDefaultModel, toModelInfo } from '../src/adapters/gemini-api';
import type { SessionHandlers } from '../src/adapters/types';
import type { AgentEvent, SessionSettings } from '../src/shared/protocol';

function sseResponse(chunks: unknown[]): Response {
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function handlers() {
  const events: AgentEvent[] = [];
  let resolveEnd!: () => void;
  let ended = new Promise<void>((r) => (resolveEnd = r));
  const h: SessionHandlers = {
    event: (e) => {
      events.push(e);
      if (e.type === 'turn-end') resolveEnd();
    },
    nativeId: () => {},
    context: () => {},
    quota: () => {},
    exit: () => {},
  };
  return {
    h, events,
    ended: () => ended,
    reset: () => { ended = new Promise<void>((r) => (resolveEnd = r)); },
  };
}

const SETTINGS: SessionSettings = { provider: 'gemini', model: 'gemini-2.5-flash', effort: 'medium', mode: 'default', thinking: true, subagents: false, speed: '', ultracode: false };

describe('Gemini API', () => {
  it('filtra y ordena los modelos de la API', async () => {
    const fetchMock = (async () => new Response(JSON.stringify({
      models: [
        { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', inputTokenLimit: 1048576, supportedGenerationMethods: ['generateContent'], thinking: true },
        { name: 'models/gemini-2.0-flash', displayName: 'Gemini 2.0 Flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3-pro-preview', displayName: 'Gemini 3 Pro', supportedGenerationMethods: ['generateContent'], thinking: true },
        { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: ['generateContent'] },
      ],
    }))) as typeof fetch;
    const a = new GeminiApiAdapter({ getKey: () => 'k', storageDir: () => tmpdir(), fetch: fetchMock });
    const status = await a.detect();
    expect(status).toMatchObject({ id: 'gemini', installed: true, loggedIn: true });
    expect(a.models().map((m) => m.id)).toEqual(['gemini-3-pro-preview', 'gemini-2.5-flash', 'gemini-2.0-flash']);
    expect(a.models()[0].efforts).toEqual(['low', 'high']);
    expect(a.models().at(-1)!.older).toBe(true);
    expect(a.defaults().model).toBe('gemini-2.5-flash');
  });

  it('sin API key no está disponible', async () => {
    const a = new GeminiApiAdapter({ getKey: () => undefined, storageDir: () => tmpdir() });
    expect((await a.detect()).installed).toBe(false);
  });

  it('una API key inválida se marca como no iniciada', async () => {
    const fetchMock = (async () => new Response(JSON.stringify({ error: { message: 'API key not valid.', status: 'INVALID_ARGUMENT' } }), { status: 400 })) as typeof fetch;
    const a = new GeminiApiAdapter({ getKey: () => 'bad', storageDir: () => tmpdir(), fetch: fetchMock });
    expect(await a.detect()).toMatchObject({ installed: true, loggedIn: false });
    expect((await a.quota()).status).toBe('signed-out');
  });

  it('bucle de herramientas: lee un archivo, pide permiso para editarlo y guarda el historial', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gemini-api-'));
    writeFileSync(join(dir, 'a.txt'), 'hello world\n');
    const bodies: { contents: { role: string; parts: Record<string, unknown>[] }[] }[] = [];
    const replies = [
      [{ candidates: [{ content: { parts: [{ text: 'Let me look', thought: true }] } }] },
        { candidates: [{ content: { parts: [{ functionCall: { name: 'read_file', args: { path: 'a.txt' } }, thoughtSignature: 'sig1' }] } }] }],
      [{ candidates: [{ content: { parts: [{ functionCall: { name: 'edit_file', args: { path: 'a.txt', old_string: 'world', new_string: 'gemini' } } }] } }] }],
      [{ candidates: [{ content: { parts: [{ text: 'Done' }] } }] }, { candidates: [{ content: { parts: [{ text: '!' }] }, finishReason: 'STOP' }], usageMetadata: { totalTokenCount: 1234 } }],
    ];
    const fetchMock = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return sseResponse(replies[bodies.length - 1]);
    }) as typeof fetch;
    const a = new GeminiApiAdapter({ getKey: () => 'k', storageDir: () => dir, fetch: fetchMock });
    const t = handlers();
    const s = a.start({ cwd: dir, settings: SETTINGS }, t.h);
    s.send({ text: 'change world to gemini', images: [] });
    // Espera a la petición de permiso de la edición.
    for (let i = 0; i < 100 && !t.events.some((e) => e.type === 'permission-request'); i++) await new Promise((r) => setTimeout(r, 5));
    const perm = t.events.find((e) => e.type === 'permission-request') as Extract<AgentEvent, { type: 'permission-request' }>;
    expect(perm).toMatchObject({ tool: 'Edit', diffs: [{ before: 'hello world\n', after: 'hello gemini\n' }] });
    s.answerPermission(perm.id, 'allow');
    await t.ended();
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('hello gemini\n');
    expect(t.events.filter((e) => e.type === 'text-delta').map((e) => (e as { text: string }).text).join('')).toBe('Done!');
    expect(t.events.some((e) => e.type === 'thinking-delta')).toBe(true);
    expect(t.events.at(-1)).toEqual({ type: 'turn-end', status: 'done' });
    // La firma de razonamiento vuelve a la API y la respuesta de la herramienta lleva el contenido.
    const second = bodies[1].contents;
    expect(second[1].parts.some((p) => p.thoughtSignature === 'sig1')).toBe(true);
    expect(JSON.stringify(second[2].parts[0])).toContain('hello world');
  });

  it('en modo plan no se edita', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gemini-api-'));
    writeFileSync(join(dir, 'b.txt'), 'x');
    let n = 0;
    const fetchMock = (async () => sseResponse(n++ === 0
      ? [{ candidates: [{ content: { parts: [{ functionCall: { name: 'write_file', args: { path: 'b.txt', content: 'y' } } }] } }] }]
      : [{ candidates: [{ content: { parts: [{ text: 'plan' }] }, finishReason: 'STOP' }] }])) as typeof fetch;
    const a = new GeminiApiAdapter({ getKey: () => 'k', storageDir: () => dir, fetch: fetchMock });
    const t = handlers();
    a.start({ cwd: dir, settings: { ...SETTINGS, mode: 'plan' } }, t.h).send({ text: 'go', images: [] });
    await t.ended();
    expect(readFileSync(join(dir, 'b.txt'), 'utf8')).toBe('x');
    expect(t.events.find((e) => e.type === 'tool-end')).toMatchObject({ isError: true });
  });

  it('429 termina el turno como cuota', async () => {
    const fetchMock = (async () => new Response(JSON.stringify({ error: { message: 'Resource exhausted', status: 'RESOURCE_EXHAUSTED' } }), { status: 429 })) as typeof fetch;
    const a = new GeminiApiAdapter({ getKey: () => 'k', storageDir: () => mkdtempSync(join(tmpdir(), 'g-')), fetch: fetchMock });
    const t = handlers();
    a.start({ cwd: tmpdir(), settings: SETTINGS }, t.h).send({ text: 'hi', images: [] });
    await t.ended();
    expect(t.events.at(-1)).toMatchObject({ type: 'turn-end', status: 'error', reason: 'quota' });
  });

  it('utilidades', () => {
    expect(applyEdit('a b a', 'a', 'c', false)).toMatchObject({ error: expect.stringContaining('2 times') });
    expect(applyEdit('a b a', 'a', 'c', true)).toEqual({ text: 'c b c', count: 2 });
    expect(applyEdit('x\r\ny\r\n', 'x\ny', 'z', false)).toEqual({ text: 'z\r\n', count: 1 });
    expect(globToRegExp('src/**/*.ts').test('src/a/b.ts')).toBe(true);
    expect(globToRegExp('src/**/*.ts').test('src/b.ts')).toBe(true);
    expect(globToRegExp('*.{ts,js}').test('a.js')).toBe(true);
    expect(mergeParts([{ text: 'a' }, { text: 'b' }, { text: '', thoughtSignature: 's' }])).toEqual([{ text: 'ab', thoughtSignature: 's' }]);
    expect(cleanSchema({ type: 'object', additionalProperties: false, $schema: 'x', properties: { a: { type: ['string', 'null'] } } }))
      .toEqual({ type: 'object', properties: { a: { type: 'string', nullable: true } } });
    expect(toModelInfo({ name: 'models/gemini-3-flash', supportedGenerationMethods: ['generateContent'] })!.efforts).toEqual(['minimal', 'low', 'medium', 'high']);
    expect(modelEfforts('gemini-3-pro-preview', true)).toEqual(['low', 'high']);
    expect(modelEfforts('gemini-3.1-pro-preview', true)).toEqual(['low', 'medium', 'high']);
    expect(modelEfforts('gemini-3.7-flash', true)).toEqual(['low', 'medium', 'high']);
    expect(modelEfforts('gemini-3.5-flash-lite', true)).toEqual(['minimal', 'low', 'medium', 'high']);
    expect(modelEfforts('gemini-4-carbon', true)).toEqual(['low', 'medium', 'high']);
    expect(modelEfforts('gemini-4-neon', true)).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(modelEfforts('gemini-4-hydrogen', true)).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(modelEfforts('gemini-2.5-pro', true)).toEqual(['low', 'medium', 'high']);
    expect(modelEfforts('gemini-2.5-flash', true)).toEqual(['none', 'low', 'medium', 'high']);
    expect(modelEfforts('gemini-pro-latest', true)).toEqual(['low', 'medium', 'high']);
    expect(modelEfforts('gemini-3.1-pro-preview', false)).toEqual([]);
    expect(pickDefaultModel([])).toBe('gemini-2.5-flash');
  });
});
