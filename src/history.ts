import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ContextInfo, ConversationMeta, HistoryFilter, HistoryResult, QueuedMessage, TranscriptItem } from './shared/protocol';
import { plainText } from './shared/transcript';

/** Texto indexado por conversación (para buscar sin abrir cada archivo). */
const MAX_INDEXED_TEXT = 20_000;
const INDEX_VERSION = 1;

interface IndexEntry extends ConversationMeta {
  text: string;
}

interface SavedConversation {
  meta: ConversationMeta;
  items: TranscriptItem[];
  context?: ContextInfo;
  queue?: QueuedMessage[];
}

export function dataDir(): string {
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'agents-code');
}

export class HistoryStore {
  private index = new Map<string, IndexEntry>();
  private writes = new Map<string, Promise<void>>();
  private indexTimer?: NodeJS.Timeout;
  private loaded?: Promise<void>;

  constructor(private readonly dir = dataDir()) {}

  private get convDir() {
    return path.join(this.dir, 'conversations');
  }
  private get indexPath() {
    return path.join(this.dir, 'index.json');
  }
  private file(id: string) {
    if (!/^[\w-]+$/.test(id)) throw new Error(`ID de conversación no válido: ${id}`);
    return path.join(this.convDir, `${id}.json`);
  }

  load(): Promise<void> {
    this.loaded ??= this.doLoad();
    return this.loaded;
  }

  private async doLoad() {
    await fs.mkdir(this.convDir, { recursive: true });
    try {
      const raw = JSON.parse(await fs.readFile(this.indexPath, 'utf8'));
      if (raw?.version === INDEX_VERSION && Array.isArray(raw.entries)) {
        for (const e of raw.entries as IndexEntry[]) this.index.set(e.id, e);
        return;
      }
    } catch {
      /* no hay índice o está dañado: se reconstruye */
    }
    await this.rebuild();
  }

  /** Reconstruye el índice leyendo todas las conversaciones. */
  async rebuild(): Promise<void> {
    this.index.clear();
    for (const f of await fs.readdir(this.convDir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const c = JSON.parse(await fs.readFile(path.join(this.convDir, f), 'utf8'));
        this.index.set(c.meta.id, { ...c.meta, text: plainText(c.items).slice(0, MAX_INDEXED_TEXT) });
      } catch {
        /* archivo dañado: se ignora */
      }
    }
    await this.writeIndex();
  }

  async save(meta: ConversationMeta, items: TranscriptItem[], context?: ContextInfo, queue?: QueuedMessage[]): Promise<void> {
    const id = meta.id;
    const write = this.writeConversation({ meta, items, context, queue: queue?.length ? queue : undefined });
    this.writes.set(id, write);
    try {
      await write;
    } finally {
      if (this.writes.get(id) === write) this.writes.delete(id);
    }
  }

  private async writeConversation(conversation: SavedConversation) {
    await this.load();
    const { meta, items } = conversation;
    const entry = { ...meta, text: plainText(items).slice(0, MAX_INDEXED_TEXT) };
    await writeAtomic(this.file(meta.id), JSON.stringify(conversation));
    this.index.set(meta.id, entry);
    this.scheduleIndex();
  }

  async get(id: string): Promise<SavedConversation | undefined> {
    await this.writes.get(id)?.catch(() => {});
    try {
      return JSON.parse(await fs.readFile(this.file(id), 'utf8'));
    } catch {
      return undefined;
    }
  }

  meta(id: string): ConversationMeta | undefined {
    const e = this.index.get(id);
    if (!e) return undefined;
    const { text: _text, ...meta } = e;
    return meta;
  }

  async update(id: string, patch: Partial<Pick<ConversationMeta, 'title' | 'favorite'>>): Promise<void> {
    const c = await this.get(id);
    if (!c) return;
    Object.assign(c.meta, patch);
    await this.save(c.meta, c.items, c.context, c.queue);
  }

  async delete(id: string): Promise<void> {
    await this.writes.get(id)?.catch(() => {});
    await fs.rm(this.file(id), { force: true });
    this.index.delete(id);
    this.scheduleIndex();
  }

  projects(): string[] {
    return [...new Set([...this.index.values()].map((e) => e.project))].sort((a, b) => a.localeCompare(b));
  }

  query(f: HistoryFilter, currentProject: string, now = Date.now()): HistoryResult[] {
    const terms = normalize(f.text).split(/\s+/).filter(Boolean);
    const since =
      f.date === 'today' ? startOfDay(now)
      : f.date === '7d' ? now - 7 * 86_400_000
      : f.date === '30d' ? now - 30 * 86_400_000
      : 0;
    const project = f.project === 'current' ? currentProject : f.project;
    const out: HistoryResult[] = [];

    for (const e of this.index.values()) {
      if (f.providers.length && !f.providers.includes(e.provider)) continue;
      if (project !== 'all' && e.project !== project) continue;
      if (e.updatedAt < since) continue;
      if (f.favorites && !e.favorite) continue;
      let snippet: string | undefined;
      if (terms.length) {
        const title = normalize(e.title);
        const body = normalize(e.text);
        if (!terms.every((t) => title.includes(t) || body.includes(t))) continue;
        const inBody = terms.find((t) => !title.includes(t) && body.includes(t)) ?? (title.includes(terms[0]) ? undefined : terms[0]);
        if (inBody) snippet = makeSnippet(e.text, body.indexOf(inBody), inBody.length);
      }
      const { text: _text, ...meta } = e;
      out.push({ ...meta, snippet });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  private scheduleIndex() {
    clearTimeout(this.indexTimer);
    this.indexTimer = setTimeout(() => void this.writeIndex(), 400);
  }

  async flush(): Promise<void> {
    await Promise.allSettled(this.writes.values());
    if (this.indexTimer) {
      clearTimeout(this.indexTimer);
      this.indexTimer = undefined;
      await this.writeIndex();
    }
  }

  private async writeIndex() {
    await writeAtomic(this.indexPath, JSON.stringify({ version: INDEX_VERSION, entries: [...this.index.values()] }));
  }
}

let tmpCounter = 0;
/** Escrituras pendientes por archivo: se encadenan para que no se pisen. */
const writeChains = new Map<string, Promise<void>>();

function writeAtomic(file: string, data: string): Promise<void> {
  const prev = writeChains.get(file) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${++tmpCounter}.tmp`;
    await fs.writeFile(tmp, data, 'utf8');
    await fs.rename(tmp, file);
  });
  writeChains.set(file, next);
  void next.finally(() => {
    if (writeChains.get(file) === next) writeChains.delete(file);
  }).catch(() => {});
  return next;
}

/** Minúsculas y sin tildes, para que "cancion" encuentre "canción". */
export function normalize(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

function startOfDay(t: number) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function makeSnippet(text: string, at: number, len: number): string {
  // normalize() no cambia la longitud en textos con tildes precompuestas, así que las posiciones coinciden.
  const start = Math.max(0, at - 40);
  const end = Math.min(text.length, at + len + 60);
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ').trim() + (end < text.length ? '…' : '');
}
