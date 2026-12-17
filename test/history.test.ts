import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HistoryStore } from '../src/history';
import type { ConversationMeta, HistoryFilter } from '../src/shared/protocol';

const NOW = new Date('2026-11-19T12:00:00').getTime();
const meta = (id: string, p: Partial<ConversationMeta>): ConversationMeta => ({
  id, title: id, provider: 'claude', cwd: '/x/web', project: 'web', createdAt: NOW, updatedAt: NOW, favorite: false, ...p,
});
const f = (p: Partial<HistoryFilter> = {}): HistoryFilter => ({ text: '', providers: [], project: 'all', date: 'all', favorites: false, ...p });

async function seeded() {
  const dir = mkdtempSync(join(tmpdir(), 'ac-hist-'));
  const s = new HistoryStore(dir);
  await s.save(meta('a', { title: 'Arreglar login' }), [{ kind: 'user', id: '1', text: 'el botón de sesión no funciona', images: [] }]);
  await s.save(meta('b', { title: 'Tests del exporter', project: 'exporter', provider: 'codex', updatedAt: NOW - 3 * 86_400_000 }), [
    { kind: 'assistant', id: '2', text: 'He añadido la canción de prueba' },
  ]);
  await s.save(meta('c', { title: 'Deploy stack', project: 'stack', favorite: true, updatedAt: NOW - 40 * 86_400_000 }), []);
  await s.flush();
  return { s, dir };
}

describe('HistoryStore', () => {
  it('busca en título y contenido, sin distinguir tildes', async () => {
    const { s } = await seeded();
    expect(s.query(f({ text: 'login' }), 'web', NOW).map((r) => r.id)).toEqual(['a']);
    const r = s.query(f({ text: 'cancion' }), 'web', NOW);
    expect(r.map((x) => x.id)).toEqual(['b']);
    expect(r[0].snippet).toContain('canción');
  });

  it('filtra por IA, proyecto, fecha y favoritas', async () => {
    const { s } = await seeded();
    expect(s.query(f({ providers: ['codex'] }), 'web', NOW).map((r) => r.id)).toEqual(['b']);
    expect(s.query(f({ project: 'current' }), 'web', NOW).map((r) => r.id)).toEqual(['a']);
    expect(s.query(f({ date: '7d' }), 'web', NOW).map((r) => r.id)).toEqual(['a', 'b']);
    expect(s.query(f({ date: 'today' }), 'web', NOW).map((r) => r.id)).toEqual(['a']);
    expect(s.query(f({ favorites: true }), 'web', NOW).map((r) => r.id)).toEqual(['c']);
  });

  it('reconstruye el índice desde los archivos y permite renombrar y borrar', async () => {
    const { s, dir } = await seeded();
    await s.update('a', { title: 'Login arreglado', favorite: true });
    await s.delete('c');
    await s.flush();
    const again = new HistoryStore(dir);
    await again.load();
    expect(again.query(f(), 'web', NOW).map((r) => [r.id, r.title, r.favorite])).toEqual([
      ['a', 'Login arreglado', true],
      ['b', 'Tests del exporter', false],
    ]);
    expect(again.projects()).toEqual(['exporter', 'web']);
  });
});
