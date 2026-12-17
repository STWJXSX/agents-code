// Regenera los tipos del protocolo de Codex con el binario instalado (el de la extensión de ChatGPT).
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const dir = join(homedir(), '.vscode', 'extensions');
const ext = readdirSync(dir).filter((d) => d.startsWith('openai.chatgpt-')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
if (!ext) throw new Error('No se encuentra la extensión de ChatGPT (openai.chatgpt-*)');
const bin = process.env.CODEX_BIN ?? join(dir, ext, 'bin', 'linux-x86_64', 'codex');
const out = 'src/adapters/codex/protocol';
rmSync(out, { recursive: true, force: true });
// --experimental: el modo Plan (collaborationMode) solo existe en la API experimental, como en la extensión oficial.
execFileSync(bin, ['app-server', 'generate-ts', '--experimental', '--out', out], { stdio: 'inherit' });
console.log(`Tipos de Codex regenerados desde ${bin}`);
