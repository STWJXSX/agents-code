import { describe, expect, it } from 'vitest';
import type { TranscriptItem } from '../src/shared/protocol';
import { applyEvent, toolSummary } from '../src/shared/transcript';

describe('transcripción', () => {
  it('acumula deltas y cierra lo pendiente al terminar con error', () => {
    const items: TranscriptItem[] = [];
    applyEvent(items, { type: 'text-delta', id: 'a', text: 'Ho' });
    applyEvent(items, { type: 'text-delta', id: 'a', text: 'la' });
    applyEvent(items, { type: 'tool-start', id: 't', name: 'Bash', input: { command: 'ls' } });
    applyEvent(items, { type: 'permission-request', id: 'p', tool: 'Bash', title: 'x', detail: '', input: {} });
    applyEvent(items, { type: 'turn-end', status: 'error', error: 'falló' });
    expect(items[0]).toMatchObject({ kind: 'assistant', text: 'Hola' });
    expect(items[1]).toMatchObject({ status: 'error' });
    expect(items[2]).toMatchObject({ status: 'cancelled' });
    expect(items[3]).toMatchObject({ kind: 'notice', level: 'error', text: 'falló' });
  });

  it('resume herramientas en una línea', () => {
    expect(toolSummary('Read', { file_path: '/home/u/p/src/app.ts' })).toBe('Read src/app.ts');
    expect(toolSummary('Bash', { command: 'npm test', description: 'Ejecutar tests' })).toBe('Ejecutar tests');
    expect(toolSummary('mcp__github__create_issue', {})).toBe('github · create_issue');
  });
});
