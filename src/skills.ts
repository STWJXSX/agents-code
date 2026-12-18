import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ActiveProviderId, SkillInfo } from './shared/protocol';
import { PROVIDERS } from './shared/protocol';

const HOME = os.homedir();

export const SKILL_DIRS: Record<ActiveProviderId, string> = {
  claude: path.join(HOME, '.claude', 'skills'),
  codex: path.join(HOME, '.codex', 'skills'),
  agy: path.join(HOME, '.gemini', 'antigravity-cli', 'skills'),
  gemini: path.join(HOME, '.gemini', 'skills'),
  geminicli: path.join(HOME, '.gemini', 'cli-skills'),
  qwen: path.join(HOME, '.qwen', 'skills'),
  openai: path.join(HOME, '.agents', 'openai-skills'),
  vibe: path.join(HOME, '.vibe', 'skills'),
  opencode: path.join(HOME, '.config', 'opencode', 'skills'),
};

/** Shared backup dir so a skill remains visible even if temporarily disabled for all AIs. */
const ARCHIVE_DIR = path.join(HOME, '.agents', 'skills');

export function slugifySkill(name: string): string {
  const s = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'custom-skill';
}

export function parseSkillMd(raw: string, fallbackId: string): { name: string; description: string; content: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!m) return { name: fallbackId, description: '', content: raw.trim() };

  let name = fallbackId;
  let description = '';
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    const val = kv[2].replace(/^['"]|['"]$/g, '').trim();
    if (kv[1] === 'name' && val) name = val;
    else if (kv[1] === 'description') description = val;
  }
  return { name, description, content: m[2].trim() };
}

export function formatSkillMd(name: string, description: string, content: string): string {
  const safeName = name.replace(/\r?\n/g, ' ').trim();
  const safeDesc = description.replace(/\r?\n/g, ' ').trim();
  const body = content.trim();
  return `---\nname: ${safeName}\ndescription: ${safeDesc}\n---\n\n${body}\n`;
}

async function readSkillFromDir(dir: string, id: string): Promise<{ name: string; description: string; content: string } | null> {
  try {
    const raw = await fs.readFile(path.join(dir, id, 'SKILL.md'), 'utf8');
    return parseSkillMd(raw, id);
  } catch {
    return null;
  }
}

async function listDirSlugs(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.') && e.name !== 'synced')
      .map((e) => e.name);
  } catch {
    return [];
  }
}

export async function listSkills(): Promise<SkillInfo[]> {
  const map = new Map<string, SkillInfo>();

  for (const provider of PROVIDERS) {
    const dir = SKILL_DIRS[provider];
    const slugs = await listDirSlugs(dir);
    for (const id of slugs) {
      const parsed = await readSkillFromDir(dir, id);
      if (!parsed) continue;
      const existing = map.get(id);
      if (existing) {
        if (!existing.providers.includes(provider)) existing.providers.push(provider);
      } else {
        map.set(id, {
          id,
          name: parsed.name,
          description: parsed.description,
          content: parsed.content,
          providers: [provider],
        });
      }
    }
  }

  // Include archived skills (0 providers enabled).
  for (const id of await listDirSlugs(ARCHIVE_DIR)) {
    if (map.has(id)) continue;
    const parsed = await readSkillFromDir(ARCHIVE_DIR, id);
    if (!parsed) continue;
    map.set(id, {
      id,
      name: parsed.name,
      description: parsed.description,
      content: parsed.content,
      providers: [],
    });
  }

  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function writeSkillToDir(dir: string, id: string, md: string): Promise<void> {
  const target = path.join(dir, id);
  await fs.mkdir(target, { recursive: true });
  await fs.writeFile(path.join(target, 'SKILL.md'), md, 'utf8');
}

async function removeSkillFromDir(dir: string, id: string): Promise<void> {
  await fs.rm(path.join(dir, id), { recursive: true, force: true });
}

export async function saveSkill(input: {
  id?: string;
  name: string;
  description: string;
  content: string;
  providers: ActiveProviderId[];
}): Promise<SkillInfo[]> {
  const id = input.id ? slugifySkill(input.id) : slugifySkill(input.name);
  const md = formatSkillMd(input.name || id, input.description, input.content);

  await writeSkillToDir(ARCHIVE_DIR, id, md);
  for (const provider of PROVIDERS) {
    if (input.providers.includes(provider)) {
      await writeSkillToDir(SKILL_DIRS[provider], id, md);
    } else {
      await removeSkillFromDir(SKILL_DIRS[provider], id);
    }
  }
  return listSkills();
}

export async function toggleSkillProvider(id: string, provider: ActiveProviderId, enabled: boolean): Promise<SkillInfo[]> {
  const safeId = slugifySkill(id);
  if (enabled) {
    let md: string | null = null;
    for (const dir of [ARCHIVE_DIR, ...Object.values(SKILL_DIRS)]) {
      try {
        md = await fs.readFile(path.join(dir, safeId, 'SKILL.md'), 'utf8');
        break;
      } catch {
        // try next
      }
    }
    if (md) {
      await writeSkillToDir(ARCHIVE_DIR, safeId, md);
      await writeSkillToDir(SKILL_DIRS[provider], safeId, md);
    }
  } else {
    // Back up to archive before removing so it stays manageable with 0 AIs enabled.
    try {
      const md = await fs.readFile(path.join(SKILL_DIRS[provider], safeId, 'SKILL.md'), 'utf8');
      await writeSkillToDir(ARCHIVE_DIR, safeId, md);
    } catch {
      // ignore if already missing
    }
    await removeSkillFromDir(SKILL_DIRS[provider], safeId);
  }
  return listSkills();
}

export async function deleteSkill(id: string): Promise<SkillInfo[]> {
  const safeId = slugifySkill(id);
  await removeSkillFromDir(ARCHIVE_DIR, safeId);
  for (const provider of PROVIDERS) {
    await removeSkillFromDir(SKILL_DIRS[provider], safeId);
  }
  return listSkills();
}
