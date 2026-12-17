import { readdir, readFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ProviderId, QuotaInfo, QuotaWindow } from '../shared/protocol';

// ACP no tiene un método estándar para los límites de la cuenta, pero las dos herramientas
// los exponen por su cuenta (verificado el 19-11-2026):
//  · agy 1.5.11: el proceso `agy acp` levanta un servidor local (el mismo "language server"
//    del IDE Antigravity) con `RetrieveUserQuotaSummary`, lo que enseña `/quota` en su TUI.
//    El puerto aparece en su log: ~/.gemini/antigravity-cli/log/acp-server-<fecha>-<pid>.log.
//  · vibe-acp 1.29.0: método de extensión ACP `_account/read` (con `sessionId`), el que usa la
//    propia extensión de Mistral; da el plan y el presupuesto mensual de Vibe Code.

// ─────────────────────────── agy ───────────────────────────

const AGY_SERVICE = 'exa.language_server_pb.LanguageServerService';

interface AgyBucket { bucketId?: string; displayName?: string; window?: string; remainingFraction?: number; resetTime?: string }
interface AgyGroup { displayName?: string; buckets?: AgyBucket[] }
export interface AgyQuotaSummary { response?: { groups?: AgyGroup[] } }
interface AgyUserStatus {
  email?: string;
  userTier?: { name?: string };
  planStatus?: { planInfo?: { planName?: string } };
}

export function agyLogDir(geminiDir = path.join(os.homedir(), '.gemini')): string {
  return path.join(geminiDir, 'antigravity-cli', 'log');
}

/** Puerto HTTP del proceso ACP en el directorio de su perfil. */
export async function agyPort(pid: number, dir = agyLogDir()): Promise<number | undefined> {
  const files = await readdir(dir).catch(() => [] as string[]);
  const logs = files
    .filter((f) => f.startsWith('acp-server-') && f.endsWith(`-${pid}.log`))
    .sort((a, b) => b.localeCompare(a));
  for (const f of logs) {
    const text = await readFile(path.join(dir, f), 'utf8').catch(() => '');
    const m = /listening on random port at (\d+) for HTTP$/m.exec(text.slice(0, 200_000));
    if (m) return Number(m[1]);
  }
  return undefined;
}

async function agyCall<T>(port: number, method: string): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${port}/${AGY_SERVICE}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`agy ${method}: HTTP ${r.status}`);
  return (await r.json()) as T;
}

export async function agyQuota(port: number, provider: ProviderId): Promise<QuotaInfo> {
  const [summary, u] = await Promise.all([
    agyCall<AgyQuotaSummary>(port, 'RetrieveUserQuotaSummary'),
    agyUserStatus(port).catch(() => undefined),
  ]);
  return agySummaryToQuota(summary, u?.userTier?.name ?? u?.planStatus?.planInfo?.planName, provider);
}

export async function agyUserStatus(port: number): Promise<AgyUserStatus | undefined> {
  return (await agyCall<{ userStatus?: AgyUserStatus }>(port, 'GetUserStatus')).userStatus;
}

export function agySummaryToQuota(s: AgyQuotaSummary, plan?: string, provider: ProviderId = 'agy'): QuotaInfo {
  const windows: QuotaWindow[] = [];
  for (const g of s.response?.groups ?? []) {
    const group = (g.displayName ?? '').replace(/\s+models$/i, '').replace(/^Claude and GPT$/i, 'Claude/GPT').replace(/^Gemini [\d.]+ (?=\S)/, '').trim();
    for (const b of g.buckets ?? []) {
      if (typeof b.remainingFraction !== 'number') continue;
      const win = b.window === '5h' ? '5-hour' : b.window === 'weekly' ? 'Weekly' : (b.displayName ?? b.window ?? '');
      windows.push({
        id: b.bucketId ?? `${group}:${win}`,
        label: group ? `${group} · ${win}` : win,
        utilization: Math.round((1 - b.remainingFraction) * 1000) / 10,
        resetsAt: b.resetTime ? Date.parse(b.resetTime) || undefined : undefined,
      });
    }
  }
  return { provider, status: windows.length ? 'ok' : 'no-data', windows, plan };
}

// ─────────────────────────── Vibe ───────────────────────────

export interface VibeAccount {
  status?: string;
  plan?: { name?: string; title?: string } | null;
  budget?: { usagePercentage?: number; resetAt?: string | null; paygEnabled?: boolean } | null;
}

export function vibeAccountToQuota(a: VibeAccount, provider: ProviderId = 'vibe'): QuotaInfo {
  if (a.status && a.status !== 'ready') return { provider, status: 'signed-out', windows: [] };
  const plan = a.plan?.title ?? a.plan?.name ?? undefined;
  const b = a.budget;
  const windows: QuotaWindow[] = typeof b?.usagePercentage === 'number'
    ? [{
        id: 'vibe-monthly',
        label: b.paygEnabled ? 'Monthly · pay as you go' : 'Monthly',
        utilization: Math.round(b.usagePercentage * 10) / 10,
        resetsAt: b.resetAt ? Date.parse(b.resetAt) || undefined : undefined,
      }]
    : [];
  return { provider, status: windows.length ? 'ok' : 'no-data', windows, plan, message: windows.length ? undefined : 'Mistral did not report a Vibe budget for this account.' };
}
