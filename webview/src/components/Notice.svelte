<script lang="ts">
  import { getChat } from '../lib/state.svelte';
  import { t } from '../lib/i18n.svelte';
  import type { NoticeAction } from '@shared/protocol';
  import Icon from './Icon.svelte';

  const { post } = getChat();
  let { level, text, action }: { level: 'info' | 'warn' | 'error'; text: string; action?: NoticeAction } = $props();
</script>

<div class="notice {level}" role={level === 'error' ? 'alert' : 'status'}>
  <Icon name={level === 'info' ? 'info' : 'alert'} size={14} />
  <span class="t">{text}</span>
  {#if action === 'login'}
    <button type="button" class="btn small" onclick={() => post({ type: 'login' })}><Icon name="login" size={13} />{t('Sign in')}</button>
  {:else if action === 'implement-plan'}
    <button type="button" class="btn small primary" title={t('Leave Plan mode and ask the AI to implement the plan')} onclick={() => post({ type: 'implement-plan' })}>
      <Icon name="play" size={12} />{t('Implement plan')}
    </button>
  {/if}
</div>

<style>
  .notice {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    padding: 7px 10px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-sm);
    color: var(--muted);
    background: var(--surface);
    animation: appear 0.16s var(--ease);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .notice :global(svg) { margin-top: 2px; flex: none; }
  .t { flex: 1; min-width: 0; }
  .warn { color: var(--warn); background: color-mix(in srgb, var(--warn) 9%, transparent); }
  .error { color: var(--danger); background: color-mix(in srgb, var(--danger) 9%, transparent); }
  .btn.small { height: 22px; padding: 0 9px; color: var(--fg); align-self: center; }
  .btn.small :global(svg) { margin: 0; }
  .btn.small.primary { color: var(--vscode-button-foreground); }
</style>
