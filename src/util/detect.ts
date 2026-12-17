import { execFile } from 'node:child_process';
import { promises as fs, constants } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Compara versiones tipo 2.1.327 o 26.1111.21308 (ignora sufijos). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10));
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = Number.isNaN(pa[i]) ? 0 : (pa[i] ?? 0);
    const y = Number.isNaN(pb[i]) ? 0 : (pb[i] ?? 0);
    if (x !== y) return x - y;
  }
  return 0;
}

async function isExecutable(p: string): Promise<boolean> {
  try {
    await fs.access(p, constants.X_OK);
    return (await fs.stat(p)).isFile();
  } catch {
    return false;
  }
}

/** Busca un ejecutable en el PATH. */
export async function whichBinary(name: string): Promise<string | undefined> {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, name);
    if (await isExecutable(p)) return p;
  }
  return undefined;
}

/**
 * Busca un binario dentro de las extensiones de VS Code instaladas.
 * `prefix` es el inicio del nombre de la carpeta (p. ej. "anthropic.claude-code-")
 * y `rel` la ruta del binario dentro de ella. Se queda con la versión más alta.
 */
export async function findInExtensions(prefix: string, rel: string, extDirs = defaultExtensionDirs()): Promise<string | undefined> {
  const found: { version: string; p: string }[] = [];
  for (const dir of extDirs) {
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.startsWith(prefix)) continue;
      const version = e.slice(prefix.length).split('-')[0];
      const p = path.join(dir, e, rel);
      if (await isExecutable(p)) found.push({ version, p });
    }
  }
  found.sort((a, b) => compareVersions(b.version, a.version));
  return found[0]?.p;
}

export function defaultExtensionDirs(): string[] {
  const home = os.homedir();
  return [
    path.join(home, '.vscode', 'extensions'),
    path.join(home, '.vscode-insiders', 'extensions'),
    path.join(home, '.vscode-oss', 'extensions'),
  ];
}

/** Expande `~` inicial al directorio home del usuario. */
export function expandHome(p: string): string {
  const trimmed = p.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return path.join(os.homedir(), trimmed.slice(2));
  return trimmed;
}

/** Carpetas habituales de instaladores que VS Code puede no tener en su PATH. */
export function userBinDirs(): string[] {
  const home = os.homedir();
  return [
    path.join(home, '.local', 'bin'),
    path.join(home, 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, '.opencode', 'bin'),
    path.join(home, '.gemini', 'antigravity-cli', 'bin'),
    '/usr/local/bin',
  ];
}

/** Ruta del binario: ajuste del usuario > PATH > ~/.local/bin y similares > extensiones de VS Code. */
export async function locateBinary(name: string, configured: string | undefined, extPrefix?: string, extRel?: string): Promise<string | undefined> {
  if (configured?.trim()) {
    const expanded = expandHome(configured);
    if (await isExecutable(expanded)) return expanded;
  }
  const inPath = await whichBinary(name);
  if (inPath) return inPath;
  for (const dir of userBinDirs()) {
    const p = path.join(dir, name);
    if (await isExecutable(p)) return p;
  }
  if (extPrefix && extRel) return findInExtensions(extPrefix, extRel);
  return undefined;
}

export function binaryVersion(bin: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 8000 }, (err, stdout) => {
      if (err) return resolve(undefined);
      const m = /\d+\.\d+\.\d+[\w.-]*/.exec(stdout);
      resolve(m?.[0]);
    });
  });
}
