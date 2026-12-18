<script lang="ts">
  import { i18n, t } from '../lib/i18n.svelte';
  import { getChat } from '../lib/state.svelte';
  import ContextPanel from './ContextPanel.svelte';

  const { app, post } = getChat();

  const R = 6.5;
  const C = 2 * Math.PI * R;
  const pct = $derived(app.context ? Math.max(0, Math.min(100, app.context.percent)) : 0);
  const color = $derived(
    pct >= 85 ? 'var(--vscode-charts-red, #f14c4c)'
    : pct >= 60 ? 'var(--vscode-charts-yellow, #cca700)'
    : 'var(--vscode-charts-green, #89d185)',
  );
  const fmt = (n: number) => n.toLocaleString(i18n.locale);
  const label = $derived(app.context ? `${pct < 10 ? pct.toFixed(1) : Math.round(pct)}%` : '—');
  const title = $derived(
    app.context
      ? t('Context: {used} / {total} tokens ({label}) · click for details and usage limits', { used: fmt(app.context.used), total: fmt(app.context.total), label })
      : t('Context and usage limits'),
  );

  function toggle() {
    app.contextOpen = !app.contextOpen;
    if (app.contextOpen) post({ type: 'quotas-refresh' });
  }
</script>

<div class="wrap">
  <button
    type="button"
    class="ring"
    class:open={app.contextOpen}
    {title}
    aria-label={title}
    aria-expanded={app.contextOpen}
    aria-haspopup="dialog"
    onclick={toggle}
  >
    <span class="pct">{label}</span>
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={R} class="track" />
      <circle cx="8" cy="8" r={R} class="bar" stroke={color} stroke-dasharray={C} stroke-dashoffset={C * (1 - pct / 100)} />
    </svg>
  </button>
  {#if app.contextOpen}<ContextPanel onclose={() => (app.contextOpen = false)} />{/if}
</div>

<style>
  .wrap { position: relative; }
  .ring {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 11.5px; color: var(--muted); font-variant-numeric: tabular-nums;
    padding: 2px 6px; border-radius: var(--radius-sm);
  }
  .ring:hover, .ring.open { background: var(--hover); color: var(--fg); }
  circle { fill: none; stroke-width: 2; }
  .track { stroke: var(--border-strong); }
  .bar {
    transform: rotate(-90deg);
    transform-origin: 50% 50%;
    stroke-linecap: round;
    transition: stroke-dashoffset 0.6s var(--ease), stroke 0.3s;
  }
</style>
