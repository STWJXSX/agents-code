<script lang="ts">
  import { t } from '../lib/i18n.svelte';
  import Icon from './Icon.svelte';

  let { text, live = false }: { text: string; live?: boolean } = $props();
  let open = $state(false);
</script>

<div class="thinking">
  <button type="button" class="row" aria-expanded={open} onclick={() => (open = !open)}>
    <Icon name="bulb" size={14} />
    <span class:shimmer={live}>{live ? t('Thinking…') : t('Thinking')}</span>
    <Icon name="chevron-right" size={12} class="chev {open ? 'rot' : ''}" />
  </button>
  {#if open}
    <div class="body">{text}</div>
  {/if}
</div>

<style>
  .row {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 2px 6px;
    margin-left: -6px;
    border-radius: var(--radius-sm);
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  .row:hover { background: var(--hover); color: var(--fg); }
  .row :global(.chev) { opacity: 0.7; transition: transform 0.15s; }
  .row :global(.rot) { transform: rotate(90deg); }
  .shimmer {
    background: linear-gradient(90deg, var(--muted) 30%, var(--fg) 50%, var(--muted) 70%);
    background-size: 200% 100%;
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    animation: shimmer 1.8s linear infinite;
  }
  .body {
    margin: 4px 0 4px 2px;
    padding: 2px 0 2px 12px;
    border-left: 2px solid var(--border);
    color: var(--muted);
    font-size: var(--fs-sm);
    white-space: pre-wrap;
    max-height: 320px;
    overflow: auto;
    animation: appear 0.14s var(--ease);
  }
</style>
