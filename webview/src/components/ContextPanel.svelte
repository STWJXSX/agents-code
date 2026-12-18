<script lang="ts">
  import type { QuotaInfo } from '@shared/protocol';
  import { PROVIDER_NAMES } from '@shared/protocol';
  import { onMount } from 'svelte';
  import { i18n, t } from '../lib/i18n.svelte';
  import { getChat, PROVIDER_COLORS } from '../lib/state.svelte';
  import Icon from './Icon.svelte';

  const { app, post } = getChat();

  let { onclose }: { onclose: () => void } = $props();
  let el: HTMLDivElement;

  onMount(() => {
    el.focus();
    const outside = (e: PointerEvent) => {
      if (!el.parentElement?.contains(e.target as Node)) onclose();
    };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  });

  const fmt = (n: number) => n.toLocaleString(i18n.locale);
  const ctx = $derived(app.context);
  const pct = $derived(ctx ? Math.max(0, Math.min(100, ctx.percent)) : 0);
  const model = $derived(app.models.find((m) => m.id === app.settings.model));
  const modelName = $derived(app.settings.model === 'default' ? (model?.description || t('Default')) : (model?.name ?? app.settings.model));
  const canCompact = $derived(['claude', 'codex', 'agy', 'gemini'].includes(app.settings.provider) && !!app.items.length && !app.busy);

  // Filas del desglose: sin ceros ni herramientas diferidas (no ocupan contexto).
  const rows = $derived((ctx?.breakdown ?? []).filter((r) => r.tokens > 0 && r.kind !== 'deferred'));
  const PALETTE = ['#7aa2f7', '#bb9af7', '#e0af68', '#9ece6a', '#f7768e', '#2ac3de', '#ff9e64', '#73daca'];
  function rowColor(i: number, kind: string) {
    if (kind === 'free') return 'var(--border-strong)';
    if (kind === 'buffer') return 'var(--muted)';
    return PALETTE[i % PALETTE.length];
  }
  const total = $derived(ctx?.total ?? 0);

  function barColor(u: number) {
    return u >= 90 ? 'var(--vscode-charts-red, #f14c4c)' : u >= 70 ? 'var(--vscode-charts-yellow, #cca700)' : 'var(--accent)';
  }

  function resets(ms?: number): string {
    if (!ms) return '';
    const d = new Date(ms);
    const diff = ms - Date.now();
    if (diff <= 0) return t('resetting');
    if (diff < 86_400_000) {
      const h = Math.floor(diff / 3_600_000);
      const m = Math.floor((diff % 3_600_000) / 60_000);
      return t('resets in {time}', { time: `${h ? `${h} h ` : ''}${m} min` });
    }
    return t('resets {date}', { date: `${d.toLocaleDateString(i18n.locale, { weekday: 'short', day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString(i18n.locale, { hour: '2-digit', minute: '2-digit' })}` });
  }

  function ago(ms?: number): string {
    if (!ms) return '';
    const s = Math.round((Date.now() - ms) / 1000);
    if (s < 60) return t('just now');
    if (s < 3600) return t('{n} min ago', { n: Math.round(s / 60) });
    return t('{n} h ago', { n: Math.round(s / 3600) });
  }

  const STATUS_TEXT: Record<QuotaInfo['status'], string> = {
    ok: '', 'no-data': 'No data', 'not-installed': 'Not installed', 'signed-out': 'Signed out', error: 'Unavailable',
  };

  function isCommand(s?: string) {
    return !!s && /^(curl|npm|pipx|uv|brew)\b/.test(s);
  }

  const updated = $derived(Math.max(0, ...app.quotas.map((q) => q.updatedAt ?? 0)));
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  class="panel"
  bind:this={el}
  role="dialog"
  aria-label={t('Context and usage limits')}
  tabindex="-1"
  onkeydown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); onclose(); } }}
>
  <section>
    <div class="head">
      <span class="title">{t('Context')}</span>
      <span class="sub">{PROVIDER_NAMES[app.settings.provider]} · {modelName}</span>
    </div>
    {#if ctx}
      <div class="meter" aria-hidden="true">
        {#if rows.length}
          {#each rows as r, i (r.name)}
            {#if r.kind !== 'free'}<span style:width="{(r.tokens / total) * 100}%" style:background={rowColor(i, r.kind)}></span>{/if}
          {/each}
        {:else}
          <span style:width="{pct}%" style:background="var(--accent)"></span>
        {/if}
      </div>
      <div class="totals">
        <strong>{fmt(ctx.used)}</strong> / {fmt(ctx.total)} tokens
        <span class="pct">{pct < 10 ? pct.toFixed(1) : Math.round(pct)}%</span>
      </div>
      {#if ctx.reportedAt || ctx.cacheReadTokens !== undefined}
        <div class="measurement">
          {#if ctx.reportedAt}
            <span>{t('Last reported {date}', { date: new Date(ctx.reportedAt).toLocaleString(i18n.locale) })}</span>
          {/if}
          {#if ctx.cacheReadTokens !== undefined}
            <span>{t('{n} cached input tokens in the last request', { n: fmt(ctx.cacheReadTokens) })}</span>
          {/if}
        </div>
      {/if}
      {#if rows.length}
        <ul class="rows">
          {#each rows as r, i (r.name)}
            <li>
              <span class="dot" style:background={rowColor(i, r.kind)}></span>
              <span class="name">{r.name}</span>
              <span class="num">{fmt(r.tokens)}</span>
            </li>
          {/each}
        </ul>
      {/if}
    {:else}
      <div class="empty">{t('No data yet. It appears after the first reply.')}</div>
    {/if}
    {#if canCompact}
      <div class="actions">
        <button type="button" class="btn" onclick={() => { post({ type: 'compact' }); onclose(); }} title={t('Summarise the conversation to free up context')}>{t('Compact')}</button>
      </div>
    {/if}
  </section>

  <section>
    <div class="head">
      <span class="title">{t('Usage limits')}</span>
      <span class="sub">{#if app.quotasLoading}{t('Updating…')}{:else if updated}{t('Updated {ago}', { ago: ago(updated) })}{/if}</span>
      <button
        type="button"
        class="icon-btn"
        title={t('Refresh')}
        aria-label={t('Refresh usage limits')}
        disabled={app.quotasLoading}
        onclick={() => post({ type: 'quotas-refresh' })}
      >
        <Icon name="refresh" size={13} class={app.quotasLoading ? 'spin' : ''} />
      </button>
    </div>
    {#if !app.quotas.length}
      <div class="empty">{t('No AIs enabled. Open Settings to choose your AIs.')}</div>
    {/if}
    {#each app.quotas as q (q.provider)}
      <div class="quota">
        <div class="qhead">
          <span class="dot" style:background={PROVIDER_COLORS[q.provider]}></span>
          <span class="pname">{PROVIDER_NAMES[q.provider]}</span>
          {#if q.plan}<span class="plan">{q.plan}</span>{/if}
          {#if q.status !== 'ok'}
            <span class="status {q.status}">{t(STATUS_TEXT[q.status])}</span>
          {/if}
        </div>
        {#if q.status === 'ok'}
          {#each q.windows as w (w.id)}
            <div class="win">
              <span class="wlabel">{w.label}</span>
              <span class="track"><span class="fill" style:width="{w.utilization ?? 0}%" style:background={barColor(w.utilization ?? 0)}></span></span>
              <span class="wpct">{w.utilization == null ? '—' : `${w.utilization}%`}</span>
              {#if w.resetsAt}<span class="reset">{resets(w.resetsAt)}</span>{/if}
            </div>
          {/each}
        {:else if q.status === 'signed-out'}
          <div class="note">
            {q.message ?? t('Not signed in.')}
            <button type="button" class="btn small" onclick={() => { post({ type: 'login', provider: q.provider }); onclose(); }}>{t('Sign in')}</button>
          </div>
        {:else if q.status === 'not-installed'}
          <div class="note">
            {#if isCommand(q.message)}
              <code>{q.message}</code>
              <button type="button" class="btn small" onclick={() => post({ type: 'install', provider: q.provider })}>{t('Install')}</button>
            {:else if q.message}{q.message}{/if}
          </div>
        {:else if q.status === 'error' && q.message}
          <div class="note">{q.message}</div>
        {:else if q.status === 'no-data'}
          <div class="note">{q.message ? t(q.message) : t("This tool doesn't report its limits.")}</div>
        {/if}
      </div>
    {/each}
  </section>
</div>

<style>
  .panel {
    position: absolute;
    right: 0;
    bottom: calc(100% + 6px);
    z-index: 40;
    width: min(360px, calc(100vw - 20px));
    max-height: min(560px, 75vh);
    overflow-y: auto;
    border-radius: var(--radius);
    background: var(--vscode-editorWidget-background, var(--bg));
    border: 1px solid var(--border-strong);
    box-shadow: 0 10px 32px rgba(0, 0, 0, 0.35);
    animation: appear 0.14s var(--ease);
  }
  section { padding: 12px 14px; }
  section + section { border-top: 1px solid var(--border); }
  .head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  .title { font-weight: 600; }
  .sub { flex: 1; min-width: 0; color: var(--muted); font-size: var(--fs-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .icon-btn { width: 22px; height: 22px; }
  .meter {
    display: flex; height: 8px; border-radius: 4px; overflow: hidden;
    background: var(--surface-2);
  }
  .meter span { height: 100%; transition: width 0.5s var(--ease); }
  .totals { margin-top: 6px; font-size: var(--fs-sm); color: var(--muted); font-variant-numeric: tabular-nums; display: flex; gap: 6px; align-items: baseline; }
  .measurement { display: flex; flex-direction: column; margin-top: 4px; color: var(--muted); font-size: var(--fs-sm); }
  .totals strong { color: var(--fg); font-weight: 600; }
  .pct { margin-left: auto; color: var(--fg); }
  .rows { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-direction: column; gap: 3px; }
  .rows li { display: flex; align-items: center; gap: 8px; font-size: var(--fs-sm); }
  .name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .num { color: var(--muted); font-variant-numeric: tabular-nums; }
  .dot { width: 8px; height: 8px; border-radius: 2px; flex: none; }
  .empty, .note { color: var(--muted); font-size: var(--fs-sm); }
  .note { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding-left: 16px; }
  .note code { font-family: var(--mono); font-size: 11px; background: var(--surface-2); padding: 2px 6px; border-radius: 4px; overflow-wrap: anywhere; }
  .actions { margin-top: 12px; display: flex; justify-content: flex-end; }
  .quota + .quota { margin-top: 12px; }
  .qhead { display: flex; align-items: center; gap: 8px; margin-bottom: 5px; }
  .qhead .dot { border-radius: 50%; }
  .pname { font-weight: 500; }
  .plan {
    font-size: 10.5px; padding: 0 6px; border-radius: 8px; background: var(--surface-2); color: var(--muted);
    text-transform: capitalize;
  }
  .status { margin-left: auto; font-size: 11px; color: var(--muted); }
  .status.signed-out { color: var(--warn); }
  .status.error { color: var(--danger); }
  .win {
    display: grid;
    grid-template-columns: minmax(70px, auto) 1fr 38px;
    align-items: center;
    column-gap: 8px;
    padding-left: 16px;
    font-size: var(--fs-sm);
  }
  .win + .win { margin-top: 4px; }
  .wlabel { color: var(--muted); white-space: nowrap; }
  .track { height: 6px; border-radius: 3px; background: var(--surface-2); overflow: hidden; }
  .fill { display: block; height: 100%; border-radius: 3px; transition: width 0.5s var(--ease); }
  .wpct { text-align: right; font-variant-numeric: tabular-nums; }
  .reset { grid-column: 2 / 4; font-size: 11px; color: var(--muted); }
  .btn.small { height: 22px; padding: 0 9px; }
</style>
