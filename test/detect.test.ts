import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareVersions, expandHome, findInExtensions } from '../src/util/detect';

describe('detección de binarios', () => {
  it('compara versiones numéricamente', () => {
    expect(compareVersions('2.1.327', '2.1.99')).toBeGreaterThan(0);
    expect(compareVersions('26.1111.21308', '26.999.1')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });

  it('elige la versión más alta de la extensión', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ac-ext-'));
    for (const v of ['2.1.99', '2.1.327', '2.1.300']) {
      const d = join(dir, `anthropic.claude-code-${v}-linux-x64`, 'resources', 'native-binary');
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'claude'), '#!/bin/sh\n');
      chmodSync(join(d, 'claude'), 0o755);
    }
    const p = await findInExtensions('anthropic.claude-code-', 'resources/native-binary/claude', [dir]);
    expect(p).toContain('2.1.327');
  });

  it('expande ~ en rutas personalizadas', () => {
    expect(expandHome('~/.opencode/bin/opencode')).toBe(join(homedir(), '.opencode/bin/opencode'));
    expect(expandHome('~')).toBe(homedir());
    expect(expandHome('/usr/local/bin/codex')).toBe('/usr/local/bin/codex');
  });
});
