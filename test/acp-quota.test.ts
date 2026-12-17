import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agyLogDir, agyPort, agySummaryToQuota, vibeAccountToQuota } from '../src/adapters/acp-quota';

describe('cuotas ACP', () => {
  it('agy: grupos y ventanas de RetrieveUserQuotaSummary (respuesta real, 19-11-2026)', () => {
    const q = agySummaryToQuota({
      response: {
        groups: [
          { displayName: 'Gemini Models', buckets: [
            { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.875, resetTime: '2026-11-26T00:10:36Z' },
            { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.56844884, resetTime: '2026-11-19T17:53:14Z' },
          ] },
          { displayName: 'Claude and GPT models', buckets: [{ bucketId: '3p-5h', window: '5h', remainingFraction: 1, resetTime: '2026-11-19T17:49:54Z' }] },
          { displayName: 'Gemini 4 Argon', buckets: [{ bucketId: 'argon', displayName: 'Gemini 4 Argon Weekly Limit', window: 'weekly', remainingFraction: 1 }] },
        ],
      },
    }, 'Google AI Pro');
    expect(q.status).toBe('ok');
    expect(q.plan).toBe('Google AI Pro');
    expect(q.windows.map((w) => [w.label, w.utilization])).toEqual([
      ['Gemini · Weekly', 12.5], ['Gemini · 5-hour', 43.2], ['Claude/GPT · 5-hour', 0], ['Argon · Weekly', 0],
    ]);
    expect(q.windows[1].resetsAt).toBe(Date.parse('2026-11-19T17:53:14Z'));
    expect(agySummaryToQuota({}).status).toBe('no-data');
  });

  it('agy: busca el puerto HTTP solo en el log del proceso y perfil indicado', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agy-log-'));
    try {
      const first = agyLogDir(path.join(dir, 'first'));
      const second = agyLogDir(path.join(dir, 'second'));
      mkdirSync(first, { recursive: true });
      mkdirSync(second, { recursive: true });
      writeFileSync(path.join(first, 'acp-server-20261119_134953-345.log'),
        'Language server listening on random port at 45425 for HTTPS (gRPC)\nLanguage server listening on random port at 33857 for HTTP\n');
      writeFileSync(path.join(second, 'acp-server-20261119_120000-345.log'), 'listening on random port at 25832 for HTTP\n');
      expect(await agyPort(345, first)).toBe(33857);
      expect(await agyPort(345, second)).toBe(25832);
      expect(await agyPort(456, second)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Vibe: plan y presupuesto mensual de _account/read (respuesta real)', () => {
    const q = vibeAccountToQuota({ status: 'ready', plan: { name: 'EDU', title: 'Student' }, budget: { usagePercentage: 20.719260176, resetAt: '2026-12-01T00:00:00Z', paygEnabled: false } });
    expect(q).toMatchObject({ provider: 'vibe', status: 'ok', plan: 'Student' });
    expect(q.windows).toEqual([{ id: 'vibe-monthly', label: 'Monthly', utilization: 20.7, resetsAt: Date.parse('2026-12-01T00:00:00Z') }]);
    expect(vibeAccountToQuota({ status: 'ready', budget: null }).status).toBe('no-data');
    expect(vibeAccountToQuota({ status: 'unauthenticated' }).status).toBe('signed-out');
  });
});
