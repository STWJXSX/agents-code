<script lang="ts">
  import type { DiffLine } from '../lib/diff';
  import { lineDiff, parseUnified } from '../lib/diff';
  import { t } from '../lib/i18n.svelte';

  let { before = '', after = '', unified, path }: { before?: string; after?: string; unified?: string; path?: string } = $props();
  const lines = $derived<DiffLine[]>(unified !== undefined ? parseUnified(unified) : lineDiff(before, after));
  const added = $derived(lines.filter((l) => l.type === 'add').length);
  const removed = $derived(lines.filter((l) => l.type === 'del').length);
</script>

<div class="diff" role="figure" aria-label={path ? t('Changes to {path}', { path }) : t('Changes')}>
  {#if path}
    <div class="head"><span class="p">{path}</span><span class="add">+{added}</span><span class="del">−{removed}</span></div>
  {/if}
  <div class="body">
    {#each lines as l, i (i)}
      {#if l.type === 'hunk'}
        <div class="l hunk">⋯</div>
      {:else}
        <div class="l {l.type}"><span class="sign">{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>{l.text || ' '}</div>
      {/if}
    {/each}
  </div>
</div>

<style>
  .diff {
    font-family: var(--mono);
    font-size: 12px;
    line-height: 1.5;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    overflow: hidden;
    background: var(--surface);
  }
  .head {
    display: flex; gap: 8px; align-items: center;
    padding: 4px 10px; border-bottom: 1px solid var(--border);
    font-family: var(--font); font-size: 11.5px; color: var(--muted);
  }
  .p { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .head .add { color: var(--ok); }
  .head .del { color: var(--danger); }
  .body { overflow: auto; max-height: 300px; padding: 6px 0; }
  .l { white-space: pre; padding: 0 10px 0 0; min-width: max-content; }
  .sign { display: inline-block; width: 22px; text-align: center; color: var(--muted); user-select: none; }
  .l.add { background: var(--vscode-diffEditor-insertedLineBackground, rgba(46, 160, 67, 0.15)); }
  .l.add .sign { color: var(--ok); }
  .l.del { background: var(--vscode-diffEditor-removedLineBackground, rgba(248, 81, 73, 0.15)); }
  .l.del .sign { color: var(--danger); }
  .same { color: var(--muted); }
  .hunk { color: var(--muted); padding-left: 10px; opacity: 0.7; }
</style>
