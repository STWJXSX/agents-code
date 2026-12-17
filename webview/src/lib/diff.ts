export interface DiffLine {
  type: 'same' | 'add' | 'del' | 'hunk';
  text: string;
}

/** Lee un diff unificado (el que da Codex). Si no lo parece, todo el texto cuenta como añadido. */
export function parseUnified(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  const lines = diff.replace(/\n$/, '').split('\n');
  const looksUnified = lines.some((l) => l.startsWith('@@'));
  for (const l of lines) {
    if (!looksUnified) { out.push({ type: 'add', text: l }); continue; }
    if (l.startsWith('---') || l.startsWith('+++') || l.startsWith('diff ') || l.startsWith('index ')) continue;
    if (l.startsWith('@@')) { if (out.length) out.push({ type: 'hunk', text: '' }); continue; }
    if (l.startsWith('+')) out.push({ type: 'add', text: l.slice(1) });
    else if (l.startsWith('-')) out.push({ type: 'del', text: l.slice(1) });
    else if (l.startsWith('\\')) continue;
    else out.push({ type: 'same', text: l.slice(1) });
  }
  return out;
}

/** Diff por líneas (LCS). Suficiente para los fragmentos de una edición. */
export function lineDiff(a: string, b: string): DiffLine[] {
  const x = a.split('\n');
  const y = b.split('\n');
  // Fragmentos enormes: sin LCS, todo quitado y todo añadido.
  if (x.length * y.length > 250_000) {
    return [...x.map((text) => ({ type: 'del' as const, text })), ...y.map((text) => ({ type: 'add' as const, text }))];
  }
  const n = x.length;
  const m = y.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ type: 'same', text: x[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: x[i] }); i++; }
    else { out.push({ type: 'add', text: y[j] }); j++; }
  }
  while (i < n) out.push({ type: 'del', text: x[i++] });
  while (j < m) out.push({ type: 'add', text: y[j++] });
  return out;
}
