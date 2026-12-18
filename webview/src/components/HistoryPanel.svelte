<script lang="ts">
  import type { HistoryFilter, HistoryResult, ProviderId } from '@shared/protocol';
  import { PROVIDER_NAMES } from '@shared/protocol';
  import { onMount } from 'svelte';
  import { escapeHtml } from '../lib/markdown';
  import { i18n, t } from '../lib/i18n.svelte';
  import ProviderLogo from "./ProviderLogo.svelte";
  import { getChat } from '../lib/state.svelte';
  import Chip from './Chip.svelte';
  import Icon from './Icon.svelte';
  import type { MenuItem } from './Menu.svelte';

  const listId = $props.id();
  const { app, getLocal, post, setLocal } = getChat();

  let filter = $state<HistoryFilter>({
    text: '',
    ...getLocal<Omit<HistoryFilter, 'text'>>('historyFilter', { providers: [], project: 'current', date: 'all', favorites: false }),
  });
  let search: HTMLInputElement;
  let list = $state<HTMLDivElement>();
  let active = $state(0);
  let renaming = $state<string | null>(null);
  let renameText = $state('');
  let confirmDelete = $state<string | null>(null);
  let timer: ReturnType<typeof setTimeout>;

  onMount(() => {
    search.focus();
    query();
  });

  function query() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const { text: _t, ...persist } = $state.snapshot(filter);
      setLocal('historyFilter', persist);
      app.historyRequest++;
      post({ type: 'history-query', filter: $state.snapshot(filter), requestId: app.historyRequest });
    }, 90);
  }

  $effect(() => {
    void filter.text; void filter.providers.length; void filter.project; void filter.date; void filter.favorites;
    active = 0;
    query();
  });

  // ─────────── Grupos por fecha ───────────
  const groups = $derived.by(() => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const t0 = today.getTime();
    const day = 86_400_000;
    const weekStart = t0 - ((today.getDay() + 6) % 7) * day;
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1).getTime();
    const order = ['Today', 'Yesterday', 'This week', 'This month', 'Older'];
    const map = new Map<string, HistoryResult[]>();
    for (const r of app.history) {
      const g = r.updatedAt >= t0 ? 'Today'
        : r.updatedAt >= t0 - day ? 'Yesterday'
        : r.updatedAt >= weekStart ? 'This week'
        : r.updatedAt >= monthStart ? 'This month'
        : 'Older';
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(r);
    }
    return order.filter((g) => map.has(g)).map((g) => ({ name: g, rows: map.get(g)! }));
  });
  const flat = $derived(groups.flatMap((g) => g.rows));

  function time(r: HistoryResult) {
    const d = new Date(r.updatedAt);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return d.getTime() >= today.getTime() - 86_400_000
      ? d.toLocaleTimeString(i18n.locale, { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString(i18n.locale, { day: 'numeric', month: 'short' });
  }

  /** Resalta los términos buscados (sobre texto ya escapado). */
  function mark(s: string): string {
    const terms = filter.text.trim().split(/\s+/).filter(Boolean);
    let html = escapeHtml(s);
    if (!terms.length) return html;
    const norm = (x: string) => x.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
    const plain = norm(s);
    const ranges: [number, number][] = [];
    for (const t of terms.map(norm)) {
      let i = plain.indexOf(t);
      while (i >= 0 && t) { ranges.push([i, i + t.length]); i = plain.indexOf(t, i + t.length); }
    }
    if (!ranges.length) return html;
    ranges.sort((a, b) => a[0] - b[0]);
    let out = '';
    let pos = 0;
    for (const [a, b] of ranges) {
      if (a < pos) continue;
      out += escapeHtml(s.slice(pos, a)) + '<mark>' + escapeHtml(s.slice(a, b)) + '</mark>';
      pos = b;
    }
    html = out + escapeHtml(s.slice(pos));
    return html;
  }

  function open(r: HistoryResult) {
    post({ type: 'open-conversation', id: r.id });
    app.historyOpen = false;
  }

  function onkeydown(e: KeyboardEvent) {
    if (renaming) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(flat.length - 1, active + 1); scrollActive(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); scrollActive(); }
    else if (e.key === 'Enter' && flat[active]) { e.preventDefault(); open(flat[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); app.historyOpen = false; }
  }
  function scrollActive() {
    queueMicrotask(() => list?.querySelector('.row.active')?.scrollIntoView({ block: 'nearest' }));
  }

  function startRename(r: HistoryResult) {
    renaming = r.id;
    renameText = r.title;
  }
  function saveRename(r: HistoryResult) {
    if (renameText.trim() && renameText !== r.title) {
      post({ type: 'history-rename', id: r.id, title: renameText.trim() });
      r.title = renameText.trim();
    }
    renaming = null;
  }

  // ─────────── Filtros ───────────
  const providerItems = $derived<MenuItem[]>(
    app.config.enabled.map((id) => ({
      value: id, label: PROVIDER_NAMES[id], logo: id, checked: filter.providers.includes(id),
    })),
  );
  const providerLabel = $derived(
    filter.providers.length === 0 ? t('All AIs')
    : filter.providers.length === 1 ? PROVIDER_NAMES[filter.providers[0]]
    : t('{n} AIs', { n: filter.providers.length }),
  );
  const projectItems = $derived<MenuItem[]>([
    { value: 'current', label: t('This project'), hint: app.currentProject, checked: filter.project === 'current' },
    { value: 'all', label: t('All projects'), checked: filter.project === 'all' },
    ...app.projects.filter((p) => p !== app.currentProject).map((p, i) => ({
      value: p, label: p, icon: 'file', checked: filter.project === p, separatorBefore: i === 0,
    })),
  ]);
  const projectLabel = $derived(filter.project === 'current' ? t('This project') : filter.project === 'all' ? t('All projects') : filter.project);
  const DATE_LABEL = { all: 'Any date', today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days' } as const;
  const dateItems = $derived<MenuItem[]>(
    (Object.keys(DATE_LABEL) as (keyof typeof DATE_LABEL)[]).map((k) => ({ value: k, label: t(DATE_LABEL[k]), checked: filter.date === k })),
  );
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="panel" {onkeydown}>
  <div class="top">
    <label class="search">
      <Icon name="search" size={19} />
      <input
        bind:this={search}
        bind:value={filter.text}
        placeholder={t('Search conversations…')}
        autocomplete="off" spellcheck="false"
        aria-label={t('Search conversations')}
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
      />
      {#if filter.text}
        <button type="button" class="clear" aria-label={t('Clear search')} onclick={() => { filter.text = ''; search.focus(); }}><Icon name="x" size={15} /></button>
      {/if}
    </label>
    <div class="filters">
      <Chip label={providerLabel} placement="down" keepOpen items={providerItems} active={filter.providers.length > 0}
        onselect={(v) => {
          const id = v as ProviderId;
          filter.providers = filter.providers.includes(id) ? filter.providers.filter((x) => x !== id) : [...filter.providers, id];
        }} />
      <Chip label={projectLabel} placement="down" items={projectItems} active={filter.project !== 'all'} onselect={(v) => (filter.project = v)} />
      <Chip label={t(DATE_LABEL[filter.date])} placement="down" items={dateItems} active={filter.date !== 'all'} onselect={(v) => (filter.date = v as HistoryFilter['date'])} />
      <button
        type="button"
        class="fav"
        class:on={filter.favorites}
        aria-pressed={filter.favorites}
        title={t('Favorites only')}
        aria-label={t('Favorites only')}
        onclick={() => (filter.favorites = !filter.favorites)}
      >
        <Icon name="star" size={18} filled={filter.favorites} />
      </button>
    </div>
  </div>

  <div class="list" id={listId} role="listbox" aria-label={t('Conversations')} bind:this={list}>
    {#if !flat.length}
      <div class="none">{filter.text || filter.favorites || filter.providers.length || filter.date !== 'all' ? t('Nothing matches these filters.') : t('No conversations in this project yet.')}</div>
    {/if}
    {#each groups as g (g.name)}
      <div class="group"><span>{t(g.name)}</span><span class="gline"></span><span class="gcount">{g.rows.length}</span></div>
      {#each g.rows as r (r.id)}
        {@const idx = flat.indexOf(r)}
        <div
          class="row"
          class:active={idx === active}
          class:current={r.id === app.conversation?.id}
          role="option"
          tabindex="-1"
          aria-selected={idx === active}
          onclick={() => renaming !== r.id && confirmDelete !== r.id && open(r)}
          onkeydown={() => {}}
          onmouseenter={() => (active = idx)}
        >
          <span title={PROVIDER_NAMES[r.provider]} class="plogo"><ProviderLogo id={r.provider} size={18} /></span>
          <div class="main">
            {#if renaming === r.id}
              <!-- svelte-ignore a11y_autofocus -->
              <input
                class="rename"
                autofocus
                bind:value={renameText}
                onclick={(e) => e.stopPropagation()}
                onkeydown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') saveRename(r);
                  if (e.key === 'Escape') renaming = null;
                }}
                onblur={() => saveRename(r)}
              />
            {:else}
              <div class="title">{@html mark(r.title)}</div>
              {#if r.snippet}<div class="snippet">{@html mark(r.snippet)}</div>{/if}
            {/if}
          </div>

          {#if confirmDelete === r.id}
            <div class="confirm">
              <span>{t('Delete?')}</span>
              <button type="button" class="btn danger" onclick={(e) => { e.stopPropagation(); post({ type: 'history-delete', id: r.id }); app.history = app.history.filter((x) => x.id !== r.id); confirmDelete = null; }}>{t('Yes')}</button>
              <button type="button" class="btn" onclick={(e) => { e.stopPropagation(); confirmDelete = null; }}>{t('No')}</button>
            </div>
          {:else}
            <span class="meta">{filter.project === 'current' ? '' : r.project + ' · '}{time(r)}</span>
            <div class="actions">
              <button type="button" class="icon-btn" title={t('Rename')} aria-label={t('Rename')} onclick={(e) => { e.stopPropagation(); startRename(r); }}><Icon name="pencil" size={16} /></button>
              <button type="button" class="icon-btn" title={t('Delete')} aria-label={t('Delete')} onclick={(e) => { e.stopPropagation(); confirmDelete = r.id; }}><Icon name="trash" size={16} /></button>
            </div>
            <button
              type="button"
              class="icon-btn star"
              class:on={r.favorite}
              title={r.favorite ? t('Remove from favorites') : t('Add to favorites')}
              aria-label={r.favorite ? t('Remove from favorites') : t('Add to favorites')}
              aria-pressed={r.favorite}
              onclick={(e) => { e.stopPropagation(); r.favorite = !r.favorite; post({ type: 'history-favorite', id: r.id, favorite: r.favorite }); }}
            >
              <Icon name="star" size={16} filled={r.favorite} />
            </button>
          {/if}
        </div>
      {/each}
    {/each}
  </div>
</div>

<style>
  .panel {
    position: absolute; inset: 0; z-index: 20; display: flex; flex-direction: column;
    background:
      radial-gradient(520px 320px at 100% -5%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 70%),
      var(--bg);
    animation: appear 0.14s var(--ease);
  }
  .top {
    padding: 14px 14px 12px; display: flex; flex-direction: column; gap: 12px;
    background: var(--glass-strong); backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur);
    border-bottom: 1px solid var(--glass-border);
  }
  .search {
    display: flex; align-items: center; gap: 10px;
    padding: 0 14px; height: 46px; border-radius: 16px;
    border: 1px solid var(--glass-border);
    background: color-mix(in srgb, var(--fg) 7%, transparent);
    box-shadow: 0 1px 0 var(--glass-hi) inset;
    color: var(--muted); cursor: text;
    transition: border-color 0.2s, background 0.2s, box-shadow 0.2s, color 0.2s;
  }
  .search:focus-within {
    color: var(--fg);
    border-color: color-mix(in srgb, var(--fg) 38%, transparent);
    background: color-mix(in srgb, var(--fg) 10%, transparent);
    box-shadow: 0 1px 0 var(--glass-hi) inset, 0 0 0 4px color-mix(in srgb, var(--fg) 8%, transparent);
  }
  .search input {
    flex: 1; min-width: 0; height: 100%; border: 0; background: transparent;
    font-size: calc(var(--fs) + 1.5px); color: var(--vscode-input-foreground, var(--fg));
  }
  .search input, .search input:focus, .search input:focus-visible { outline: none !important; box-shadow: none; }
  .search input::placeholder { color: var(--muted); }
  .clear { color: var(--muted); display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; background: var(--surface-2); }
  .clear:hover { background: var(--hover); color: var(--fg); }
  .filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .fav { display: grid; place-items: center; width: 36px; height: 34px; border-radius: 999px; color: var(--muted); margin-left: auto; border: 1px solid var(--glass-border); background: var(--glass); transition: all 0.15s; }
  .fav:hover { background: var(--hover); color: var(--fg); }
  .fav.on { color: var(--vscode-charts-yellow, #e2c08d); border-color: color-mix(in srgb, var(--vscode-charts-yellow, #e2c08d) 50%, transparent); }

  .list { flex: 1; overflow-y: auto; padding: 4px 10px 18px; }
  .none { padding: 40px 12px; text-align: center; color: var(--muted); }
  .group {
    display: flex; align-items: center; gap: 12px;
    padding: 22px 10px 8px;
    font-size: 11.5px; font-weight: 650; letter-spacing: 0.09em; text-transform: uppercase; color: var(--muted);
  }
  .group:first-child { padding-top: 14px; }
  .gline { flex: 1; height: 1px; background: linear-gradient(90deg, var(--border-strong), transparent); }
  .gcount { font-size: 11px; font-weight: 500; letter-spacing: 0; padding: 1px 8px; border-radius: 999px; background: var(--surface-2); }
  .row {
    display: flex; align-items: center; gap: 12px;
    padding: 10px 10px 10px 12px; margin-bottom: 2px; border-radius: 14px; cursor: pointer;
    min-height: 48px; border: 1px solid transparent;
    transition: background 0.12s, border-color 0.12s;
  }
  .row.active { background: var(--glass); border-color: var(--glass-border); }
  .row.current { background: color-mix(in srgb, var(--accent) 10%, transparent); }
  .row.current .title { color: var(--accent); }
  .plogo { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 9px; background: var(--surface-2); flex: none; }
  .main { flex: 1; min-width: 0; }
  .title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: calc(var(--fs) + 0.5px); }
  .snippet { margin-top: 1px; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .main :global(mark) { background: color-mix(in srgb, var(--accent) 35%, transparent); color: inherit; border-radius: 3px; padding: 0 1px; }
  .meta { font-size: 12px; color: var(--muted); white-space: nowrap; flex: none; font-variant-numeric: tabular-nums; }
  .actions { display: none; gap: 2px; }
  .row.active .actions { display: flex; }
  .row.active .meta { display: none; }
  .icon-btn { width: 32px; height: 32px; border-radius: 10px; }
  .star { opacity: 0; }
  .row.active .star, .star.on { opacity: 1; }
  .star.on { color: var(--vscode-charts-yellow, #e2c08d); }
  .rename { width: 100%; height: 30px; padding: 0 10px; border-radius: 9px; border: 1px solid var(--border-strong); background: var(--input-bg); outline: none; }
  .confirm { display: flex; align-items: center; gap: 6px; font-size: var(--fs-sm); }
  .confirm .btn { height: 28px; padding: 0 12px; }
</style>
