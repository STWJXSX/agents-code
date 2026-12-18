import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CheckpointTracker, diffLineCounts, parsePorcelainZ } from '../src/checkpoints';

const dirs: string[] = [];

async function makeRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agents-code-ckpt-'));
  dirs.push(dir);
  execFileSync('git', ['init'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  await fs.writeFile(path.join(dir, 'a.txt'), 'line1\nline2\nline3\n');
  await fs.writeFile(path.join(dir, 'b.txt'), 'hello\nworld\n');
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
  return dir;
}

afterEach(async () => {
  while (dirs.length) {
    const d = dirs.pop()!;
    await fs.rm(d, { recursive: true, force: true });
  }
});

describe('CheckpointTracker', () => {
  it('parses porcelain -z output including renames', () => {
    const set = parsePorcelainZ(' M foo.ts\0?? new.ts\0R  dest.ts\0src.ts\0');
    expect([...set].sort()).toEqual(['dest.ts', 'foo.ts', 'new.ts', 'src.ts']);
  });

  it('computes line diff counts accurately', () => {
    expect(diffLineCounts(null, Buffer.from('a\nb\n'))).toEqual({ added: 2, removed: 0 });
    expect(diffLineCounts(Buffer.from('a\nb\nc\n'), null)).toEqual({ added: 0, removed: 3 });
    expect(diffLineCounts(Buffer.from('a\nb\nc\n'), Buffer.from('a\nx\ny\nc\n'))).toEqual({ added: 2, removed: 1 });
  });

  it('tracks added, modified, and deleted files and restores them on undo', async () => {
    const repo = await makeRepo();
    const tracker = new CheckpointTracker(repo);

    await tracker.beginTurn();
    await fs.writeFile(path.join(repo, 'a.txt'), 'line1\nchanged\nline3\nline4\n');
    await fs.rm(path.join(repo, 'b.txt'));
    await fs.writeFile(path.join(repo, 'c.txt'), 'brand\nnew\n');
    const changes = await tracker.endTurn();

    expect(changes.map((c) => [c.path, c.status, c.added, c.removed])).toEqual([
      ['a.txt', 'modified', 2, 1],
      ['b.txt', 'deleted', 0, 2],
      ['c.txt', 'added', 2, 0],
    ]);

    // Undo deleted file restores it
    await tracker.undo('b.txt');
    expect(await fs.readFile(path.join(repo, 'b.txt'), 'utf8')).toBe('hello\nworld\n');

    // Keep modified file removes it from pending without reverting
    tracker.keep('a.txt');
    expect(tracker.list().map((c) => c.path)).toEqual(['c.txt']);
    expect(await fs.readFile(path.join(repo, 'a.txt'), 'utf8')).toContain('changed');

    // Undo added file deletes it
    await tracker.undoAll();
    expect(tracker.list()).toEqual([]);
    await expect(fs.stat(path.join(repo, 'c.txt'))).rejects.toThrow();
  });

  it('preserves pre-existing uncommitted user edits on undo', async () => {
    const repo = await makeRepo();
    // User already edited a.txt before the AI turn
    await fs.writeFile(path.join(repo, 'a.txt'), 'user-edit\nline2\nline3\n');

    const tracker = new CheckpointTracker(repo);
    await tracker.beginTurn();
    // AI edits a.txt further
    await fs.writeFile(path.join(repo, 'a.txt'), 'user-edit\nai-edit\nline3\n');
    const changes = await tracker.endTurn();

    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ path: 'a.txt', status: 'modified', added: 1, removed: 1 });

    // Undo restores the USER's pre-turn edit, not HEAD!
    await tracker.undo('a.txt');
    expect(await fs.readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('user-edit\nline2\nline3\n');
  });
});
