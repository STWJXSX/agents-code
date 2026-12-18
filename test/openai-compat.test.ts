import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenAiCompatAdapter } from '../src/adapters/openai-compat';
import type { AgentEvent } from '../src/shared/protocol';

const dirs: string[] = [];

async function tmpDir(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'agents-code-oai-'));
  dirs.push(d);
  return d;
}

afterEach(async () => {
  while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
});

function sseResponse(events: unknown[]): Response {
  const payload = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(new ReadableStream({
    start(ctrl) {
      ctrl.enqueue(new TextEncoder().encode(payload));
      ctrl.close();
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

describe('OpenAiCompatAdapter', () => {
  it('detects localhost without API key and loads models', async () => {
    const storage = await tmpDir();
    const mockFetch: typeof fetch = async (url) => {
      if (String(url).endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'qwen2.5-coder:14b' }] }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const adapter = new OpenAiCompatAdapter({
      getBaseUrl: () => 'http://localhost:11434/v1',
      getKey: () => undefined,
      getDefaultModel: () => undefined,
      storageDir: () => storage,
      fetch: mockFetch,
    });

    const st = await adapter.detect();
    expect(st.installed).toBe(true);
    expect(st.version).toBe('localhost:11434');
    expect(adapter.models().map((m) => m.id)).toEqual(['qwen2.5-coder:14b']);
  });

  it('requires API key for remote endpoints', async () => {
    const storage = await tmpDir();
    const adapter = new OpenAiCompatAdapter({
      getBaseUrl: () => 'https://openrouter.ai/api/v1',
      getKey: () => undefined,
      getDefaultModel: () => undefined,
      storageDir: () => storage,
    });
    const st = await adapter.detect();
    expect(st.installed).toBe(false);
  });

  it('streams reasoning, executes tool calls, and streams final answer', async () => {
    const cwd = await tmpDir();
    const storage = await tmpDir();
    await fs.writeFile(path.join(cwd, 'hello.txt'), 'world\n');

    let step = 0;
    const mockFetch: typeof fetch = async () => {
      step++;
      if (step === 1) {
        return sseResponse([
          { choices: [{ delta: { reasoning_content: 'Let me read the file.' } }] },
          {
            choices: [{
              delta: {
                tool_calls: [{
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'read_file', arguments: '{"path":"hello.txt"}' },
                }],
              },
            }],
          },
        ]);
      }
      return sseResponse([
        { choices: [{ delta: { content: 'The file says world.' } }], usage: { prompt_tokens: 100, completion_tokens: 12 } },
      ]);
    };

    const adapter = new OpenAiCompatAdapter({
      getBaseUrl: () => 'http://localhost:11434/v1',
      getKey: () => undefined,
      getDefaultModel: () => 'test-model',
      storageDir: () => storage,
      fetch: mockFetch,
    });

    const events: AgentEvent[] = [];
    let done!: () => void;
    const finished = new Promise<void>((r) => (done = r));

    const session = adapter.start(
      {
        cwd,
        settings: { provider: 'openai', model: 'test-model', effort: '', mode: 'default', thinking: true, subagents: false, speed: '', ultracode: false },
      },
      {
        event: (e) => {
          events.push(e);
          if (e.type === 'turn-end') done();
        },
        nativeId: () => {},
        context: () => {},
        quota: () => {},
        exit: () => {},
      },
    );

    session.send({ text: 'Read hello.txt', images: [] });
    await finished;

    expect(events.some((e) => e.type === 'thinking-delta' && e.text.includes('read the file'))).toBe(true);
    expect(events.some((e) => e.type === 'tool-start' && e.name === 'read_file')).toBe(true);
    expect(events.some((e) => e.type === 'tool-end' && !e.isError)).toBe(true);
    expect(events.some((e) => e.type === 'text-delta' && e.text === 'The file says world.')).toBe(true);

    const q = await adapter.quota();
    expect(q.message).toContain('100 in');
    expect(q.message).toContain('12 out');
  });
});
