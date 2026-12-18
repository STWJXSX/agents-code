import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type { FileChange } from './shared/protocol';

const execFileAsync = promisify(execFile);
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;

interface PendingEntry {
  path: string;
  absPath: string;
  /** File bytes before the first unaccepted AI edit in this conversation; null = did not exist. */
  before: Buffer | null;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
}

interface TurnSnapshot {
  root: string;
  dirtyPaths: Set<string>;
  dirtyBytes: Map<string, Buffer | null>;
}

async function git(cwd: string, args: string[], encoding: 'utf8' | 'buffer' = 'utf8'): Promise<string | Buffer> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    maxBuffer: 16 * 1024 * 1024,
    encoding: encoding === 'buffer' ? 'buffer' : 'utf8',
    windowsHide: true,
  });
  return stdout;
}

async function gitRoot(cwd: string): Promise<string | null> {
  try {
    const out = String(await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
    return out || null;
  } catch {
    return null;
  }
}

/** Parses `git status --porcelain -uall -z` into repo-relative forward-slash paths. */
export function parsePorcelainZ(raw: string): Set<string> {
  const paths = new Set<string>();
  const parts = raw.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const p = entry.slice(3);
    if (p) paths.add(p);
    // Renames/copies emit an extra NUL-terminated original path.
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const orig = parts[i + 1];
      if (orig) paths.add(orig);
      i++;
    }
  }
  return paths;
}

async function readFileBytes(absPath: string): Promise<Buffer | null> {
  try {
    const st = await fs.stat(absPath);
    if (!st.isFile() || st.size > MAX_SNAPSHOT_BYTES) return null;
    return await fs.readFile(absPath);
  } catch {
    return null;
  }
}

async function readHeadBytes(root: string, relPath: string): Promise<Buffer | null> {
  try {
    const buf = await git(root, ['show', `HEAD:${relPath}`], 'buffer');
    if (!Buffer.isBuffer(buf) || buf.length > MAX_SNAPSHOT_BYTES) return null;
    return buf;
  } catch {
    return null;
  }
}

function buffersEqual(a: Buffer | null, b: Buffer | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.equals(b);
}

function isBinary(buf: Buffer): boolean {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function splitLines(buf: Buffer): string[] {
  const text = buf.toString('utf8');
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function diffLineCounts(before: Buffer | null, after: Buffer | null): { added: number; removed: number } {
  if (before === null && after === null) return { added: 0, removed: 0 };
  if (before === null && after !== null) {
    return isBinary(after) ? { added: 0, removed: 0 } : { added: splitLines(after).length, removed: 0 };
  }
  if (before !== null && after === null) {
    return isBinary(before) ? { added: 0, removed: 0 } : { added: 0, removed: splitLines(before).length };
  }
  if (!before || !after || isBinary(before) || isBinary(after)) return { added: 0, removed: 0 };

  const a = splitLines(before);
  const b = splitLines(after);

  // Fast trim of common prefix & suffix.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const subA = a.slice(start, endA + 1);
  const subB = b.slice(start, endB + 1);
  if (!subA.length && !subB.length) return { added: 0, removed: 0 };

  // LCS for reasonably sized changed regions; multiset fallback for huge diffs.
  if (subA.length * subB.length <= 250_000) {
    const m = subA.length;
    const n = subB.length;
    let prev = new Uint32Array(n + 1);
    let curr = new Uint32Array(n + 1);
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        curr[j] = subA[i - 1] === subB[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], curr[j - 1]);
      }
      const tmp = prev;
      prev = curr;
      curr = tmp;
      curr.fill(0);
    }
    const common = prev[n];
    return { added: n - common, removed: m - common };
  }

  const freq = new Map<string, number>();
  for (const line of subA) freq.set(line, (freq.get(line) ?? 0) + 1);
  let common = 0;
  for (const line of subB) {
    const c = freq.get(line) ?? 0;
    if (c > 0) {
      freq.set(line, c - 1);
      common++;
    }
  }
  return { added: subB.length - common, removed: subA.length - common };
}

/**
 * Tracks file changes made by any AI during a conversation and supports
 * per-file or all-at-once Undo (restore pre-AI snapshot) and Keep.
 */
export class CheckpointTracker {
  private pending = new Map<string, PendingEntry>();
  private turn: TurnSnapshot | null = null;
  private beginPromise: Promise<void> | null = null;

  constructor(private readonly cwd: string) {}

  list(): FileChange[] {
    return [...this.pending.values()]
      .map(({ path: p, absPath, status, added, removed }) => ({ path: p, absPath, status, added, removed }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  getBefore(relPath: string): { absPath: string; before: Buffer | null; status: FileChange['status'] } | undefined {
    const e = this.pending.get(relPath);
    return e ? { absPath: e.absPath, before: e.before, status: e.status } : undefined;
  }

  /** Capture dirty file bytes before a turn starts so Undo never wipes user's prior uncommitted edits. */
  beginTurn(): Promise<void> {
    const run = async () => {
      const root = await gitRoot(this.cwd);
      if (!root) {
        this.turn = null;
        return;
      }
      try {
        const raw = String(await git(root, ['status', '--porcelain', '-uall', '-z']));
        const dirtyPaths = parsePorcelainZ(raw);
        const dirtyBytes = new Map<string, Buffer | null>();
        await Promise.all(
          [...dirtyPaths].map(async (rel) => {
            dirtyBytes.set(rel, await readFileBytes(path.join(root, rel)));
          }),
        );
        this.turn = { root, dirtyPaths, dirtyBytes };
      } catch {
        this.turn = null;
      }
    };
    const p = run();
    this.beginPromise = p;
    return p;
  }

  /** Diff current workspace state against the pre-turn snapshot and merge into pending changes. */
  async endTurn(): Promise<FileChange[]> {
    if (this.beginPromise) {
      await this.beginPromise.catch(() => {});
      this.beginPromise = null;
    }
    const snap = this.turn;
    this.turn = null;
    if (!snap) return this.list();

    try {
      const raw = String(await git(snap.root, ['status', '--porcelain', '-uall', '-z']));
      const afterDirty = parsePorcelainZ(raw);
      const candidates = new Set<string>([...snap.dirtyPaths, ...afterDirty, ...this.pending.keys()]);

      await Promise.all(
        [...candidates].map(async (rel) => {
          const absPath = path.join(snap.root, rel);
          const after = await readFileBytes(absPath);

          const existing = this.pending.get(rel);
          let turnBefore: Buffer | null;
          if (snap.dirtyPaths.has(rel)) {
            turnBefore = snap.dirtyBytes.get(rel) ?? null;
          } else {
            turnBefore = await readHeadBytes(snap.root, rel);
          }

          // If unchanged during this turn and not previously pending, ignore.
          if (!existing && buffersEqual(turnBefore, after)) return;

          const baseBefore = existing ? existing.before : turnBefore;

          // If the file is back to its original pre-AI state, remove from pending.
          if (buffersEqual(baseBefore, after)) {
            this.pending.delete(rel);
            return;
          }

          const status: FileChange['status'] =
            baseBefore === null ? 'added' : after === null ? 'deleted' : 'modified';
          const { added, removed } = diffLineCounts(baseBefore, after);

          this.pending.set(rel, {
            path: rel,
            absPath,
            before: baseBefore,
            status,
            added,
            removed,
          });
        }),
      );
    } catch {
      // Ignore git errors cleanly.
    }

    return this.list();
  }

  async undo(relPath: string): Promise<FileChange[]> {
    const entry = this.pending.get(relPath);
    if (!entry) return this.list();
    if (entry.before === null) {
      await fs.rm(entry.absPath, { force: true });
    } else {
      await fs.mkdir(path.dirname(entry.absPath), { recursive: true });
      await fs.writeFile(entry.absPath, entry.before);
    }
    this.pending.delete(relPath);
    return this.list();
  }

  async undoAll(): Promise<FileChange[]> {
    const keys = [...this.pending.keys()];
    for (const rel of keys) {
      await this.undo(rel);
    }
    return this.list();
  }

  keep(relPath: string): FileChange[] {
    this.pending.delete(relPath);
    return this.list();
  }

  keepAll(): FileChange[] {
    this.pending.clear();
    return this.list();
  }
}
