<script lang="ts">
  import { getChat } from '../lib/state.svelte';
  import { t } from '../lib/i18n.svelte';
  import type { TranscriptItem } from '@shared/protocol';
  import { toolSummary } from '@shared/transcript';
  import { renderCode } from '../lib/markdown';
  import { hl } from '../lib/hl.svelte';
  import DiffView from './DiffView.svelte';
  import Icon from './Icon.svelte';

  const { post } = getChat();

  let { item }: { item: Extract<TranscriptItem, { kind: 'tool' }> } = $props();
  let open = $state(false);

  const input = $derived((item.input ?? {}) as Record<string, unknown>);
  const summary = $derived(toolSummary(item.name, item.input, item.title));
  const filePath = $derived(typeof input.file_path === 'string' ? input.file_path : '');
  const KIND_ICON: Record<string, string> = { execute: 'terminal', read: 'file', edit: 'file', delete: 'trash', move: 'file', search: 'search', fetch: 'globe', think: 'bulb' };
  const icon = $derived(
    item.toolKind && KIND_ICON[item.toolKind] ? KIND_ICON[item.toolKind]
    : item.name === 'Bash' || item.name === 'bash' ? 'terminal'
    : ['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Patch'].includes(item.name) ? 'file'
    : ['Grep', 'Glob'].includes(item.name) ? 'search'
    : item.name.startsWith('Web') ? 'globe'
    : 'tool',
  );
  const output = $derived((item.output ?? '').length > 8000 ? item.output!.slice(0, 8000) + '\n…' : (item.output ?? ''));

  function code(s: string, lang: string) {
    void hl.version;
    return renderCode(s, lang);
  }
  function ext(p: string) {
    return p.split('.').pop() ?? '';
  }
</script>

<div class="tool" class:open>
  <button type="button" class="row" aria-expanded={open} onclick={() => (open = !open)}>
    <span class="status {item.status}">
      {#if item.status === 'running'}<span class="spinner"></span>
      {:else if item.status === 'done'}<Icon name="check" size={13} />
      {:else}<Icon name="x" size={13} />{/if}
    </span>
    <Icon name={icon} size={14} class="ticon" />
    <span class="summary">{summary}</span>
    <Icon name="chevron-right" size={12} class="chev" />
  </button>

  {#if open}
    <div class="detail">
      {#if filePath}
        <button type="button" class="path" onclick={() => post({ type: 'open-file', path: filePath })} title={t('Open in editor')}>{filePath}</button>
      {/if}
      {#if item.diffs?.length}
        {#each item.diffs as d (d.path)}
          <DiffView path={d.path} unified={d.unified} before={d.before ?? ''} after={d.after ?? ''} />
        {/each}
      {:else if (item.name === 'Bash' || item.toolKind === 'execute') && typeof input.command === 'string'}
        <div class="block">{@html code(input.command, 'bash')}</div>
      {:else if item.name === 'Edit' && typeof input.old_string === 'string'}
        <DiffView before={input.old_string} after={String(input.new_string ?? '')} />
      {:else if item.name === 'Write' && typeof input.content === 'string'}
        <div class="block scroll">{@html code(input.content.slice(0, 6000), ext(filePath))}</div>
      {:else if item.name !== 'Read' && Object.keys(input).length}
        <div class="block scroll">{@html code(JSON.stringify(input, null, 2), 'json')}</div>
      {/if}
      {#if output}
        <div class="label">{item.status === 'error' ? t('Error') : t('Output')}</div>
        <pre class="pre out" class:err={item.status === 'error'}>{output}</pre>
      {/if}
    </div>
  {/if}
</div>

<style>
  .tool { animation: appear 0.16s var(--ease); }
  .row {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    min-height: 26px;
    padding: 2px 6px;
    margin-left: -6px;
    border-radius: var(--radius-sm);
    color: var(--muted);
    text-align: left;
    font-size: var(--fs-sm);
  }
  .row:hover { background: var(--hover); color: var(--fg); }
  .summary { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row :global(.chev) { opacity: 0; transition: transform 0.15s, opacity 0.15s; }
  .row:hover :global(.chev), .open .row :global(.chev) { opacity: 0.7; }
  .open .row :global(.chev) { transform: rotate(90deg); }
  .status { width: 14px; display: grid; place-items: center; flex: none; }
  .status.done { color: var(--ok); }
  .status.error { color: var(--danger); }
  .spinner {
    width: 11px; height: 11px; border-radius: 50%;
    border: 1.5px solid var(--border-strong); border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  .detail {
    margin: 4px 0 8px 21px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    animation: appear 0.14s var(--ease);
  }
  .path {
    align-self: flex-start;
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--link);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .path:hover { text-decoration: underline; }
  .block { border: 1px solid var(--border); border-radius: var(--radius-sm); overflow: hidden; background: var(--surface); }
  .scroll { max-height: 260px; overflow: auto; }
  .label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
  .out {
    max-height: 240px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-word;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--muted);
    font-size: 12px;
  }
  .out.err { color: var(--danger); }
</style>
