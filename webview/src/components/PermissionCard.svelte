<script lang="ts">
  import { getChat } from '../lib/state.svelte';
  import { t } from '../lib/i18n.svelte';
  import type { PermissionDecision, TranscriptItem } from '@shared/protocol';
  import { toolSummary } from '@shared/transcript';
  import { renderCode } from '../lib/markdown';
  import { hl } from '../lib/hl.svelte';
  import DiffView from './DiffView.svelte';
  import Icon from './Icon.svelte';
  import Markdown from './Markdown.svelte';

  const { post } = getChat();

  let { item }: { item: Extract<TranscriptItem, { kind: 'permission' }> } = $props();

  const input = $derived((item.input ?? {}) as Record<string, unknown>);
  const isPlan = $derived(item.tool === 'ExitPlanMode');
  const summary = $derived(toolSummary(item.tool, item.input));
  const command = $derived(typeof input.command === 'string' ? input.command : '');

  function decide(decision: PermissionDecision) {
    post({ type: 'permission', id: item.id, decision });
  }
  function code(s: string, lang: string) {
    void hl.version;
    return renderCode(s, lang);
  }
  const resolvedText: Record<string, string> = {
    allow: 'Allowed', always: 'Always allowed', deny: 'Denied', cancelled: 'Cancelled',
  };
</script>

{#if item.status === 'pending'}
  <div class="card" role="group" aria-label={t('Permission request')}>
    <div class="head">
      <Icon name={isPlan ? 'plan' : 'shield'} size={15} />
      <span class="title">{isPlan ? t('Plan ready for review') : item.title}</span>
    </div>
    {#if item.detail && !isPlan}<div class="detail">{item.detail}</div>{/if}

    <div class="preview">
      {#if isPlan && typeof input.plan === 'string'}
        <div class="plan"><Markdown source={input.plan} /></div>
      {:else if item.diffs?.length}
        {#each item.diffs as d (d.path)}
          <DiffView path={d.path} unified={d.unified} before={d.before ?? ''} after={d.after ?? ''} />
        {/each}
      {:else if command}
        <div class="block">{@html code(command, 'bash')}</div>
      {:else if item.tool === 'Edit' && typeof input.old_string === 'string'}
        <div class="file">{input.file_path}</div>
        <DiffView before={input.old_string} after={String(input.new_string ?? '')} />
      {:else if item.tool === 'Write' && typeof input.content === 'string'}
        <div class="file">{input.file_path}</div>
        <div class="block scroll">{@html code(input.content.slice(0, 4000), String(input.file_path ?? '').split('.').pop() ?? '')}</div>
      {:else if summary !== item.tool}
        <div class="file">{summary}</div>
      {/if}
    </div>

    <div class="actions">
      <button type="button" class="btn primary" onclick={() => decide('allow')}>
        {isPlan ? t('Approve plan') : t('Allow')}
      </button>
      {#if !isPlan && !item.noAlways}
        <button type="button" class="btn" onclick={() => decide('always')} title={t("Don't ask again for this in this session")}>{t('Always allow')}</button>
      {/if}
      <button type="button" class="btn" onclick={() => decide('deny')}>{isPlan ? t('Keep planning') : t('Deny')}</button>
    </div>
  </div>
{:else}
  <div class="resolved {item.status}">
    <Icon name={item.status === 'deny' || item.status === 'cancelled' ? 'x' : 'check'} size={13} />
    <span>{t(resolvedText[item.status])} · {isPlan ? t('plan') : item.title}</span>
  </div>
{/if}

<style>
  .card {
    border: 1px solid color-mix(in srgb, var(--accent) 55%, var(--border));
    background: color-mix(in srgb, var(--accent) 6%, transparent);
    border-radius: var(--radius);
    padding: 11px 12px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    animation: appear 0.18s var(--ease);
  }
  .head { display: flex; align-items: center; gap: 8px; font-weight: 600; }
  .head :global(svg) { color: var(--accent); }
  .title { overflow-wrap: anywhere; }
  .detail { color: var(--muted); font-size: var(--fs-sm); }
  .preview:empty { display: none; }
  .preview { display: flex; flex-direction: column; gap: 6px; }
  .file { font-family: var(--mono); font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
  .block { border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); overflow: hidden; }
  .scroll { max-height: 220px; overflow: auto; }
  .plan { max-height: 360px; overflow: auto; padding: 8px 10px; border-radius: var(--radius-sm); background: var(--surface); }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .resolved {
    display: flex; align-items: center; gap: 7px;
    font-size: var(--fs-sm); color: var(--muted);
  }
  .resolved.allow :global(svg), .resolved.always :global(svg) { color: var(--ok); }
  .resolved.deny :global(svg) { color: var(--danger); }
</style>
