<script lang="ts">
  import { t } from '../lib/i18n.svelte';
  import { getChat } from '../lib/state.svelte';
  import Icon from './Icon.svelte';

  const { app, post } = getChat();
  let open = $state(true);

  const totalAdded = $derived(app.changes.reduce((sum, c) => sum + c.added, 0));
  const totalRemoved = $derived(app.changes.reduce((sum, c) => sum + c.removed, 0));

  function splitPath(rel: string): { name: string; dir: string } {
    const idx = rel.lastIndexOf('/');
    if (idx < 0) return { name: rel, dir: '' };
    return { name: rel.slice(idx + 1), dir: rel.slice(0, idx) };
  }

  function statusLabel(status: 'added' | 'modified' | 'deleted'): string {
    if (status === 'added') return t('ADDED');
    if (status === 'deleted') return t('DELETED');
    return t('MODIFIED');
  }
</script>

{#if app.changes.length > 0}
  <div class="changes-wrap">
    <div class="changes-card">
      <div class="head">
        <button
          type="button"
          class="toggle-btn"
          aria-expanded={open}
          onclick={() => (open = !open)}
        >
          <span class="chev" class:collapsed={!open}><Icon name="chevron" size={14} /></span>
          <span class="count">
            {app.changes.length === 1
              ? t('{n} file', { n: app.changes.length })
              : t('{n} files', { n: app.changes.length })}
          </span>
          <span class="stats">
            <span class="add">+{totalAdded}</span>
            <span class="rem">-{totalRemoved}</span>
          </span>
        </button>

        <div class="head-actions">
          <button
            type="button"
            class="act-pill undo"
            disabled={app.busy}
            title={t('Revert all AI file changes in this conversation')}
            onclick={() => post({ type: 'change-undo-all' })}
          >
            {t('Undo all')}
          </button>
          <button
            type="button"
            class="act-pill keep"
            title={t('Keep all changes and clear this list')}
            onclick={() => post({ type: 'change-keep-all' })}
          >
            {t('Keep all')}
          </button>
        </div>
      </div>

      {#if open}
        <ul class="list">
          {#each app.changes as c (c.path)}
            {@const parts = splitPath(c.path)}
            <li class="row">
              <button
                type="button"
                class="file-btn"
                title={t('View diff: {path}', { path: c.path })}
                onclick={() => post({ type: 'change-open', path: c.path })}
              >
                <span class="ficon"><Icon name="file" size={14} /></span>
                <span class="fname">{parts.name}</span>
                {#if parts.dir}
                  <span class="fdir">{parts.dir}</span>
                {/if}
              </button>

              <span class="badge {c.status}">{statusLabel(c.status)}</span>
              <span class="stats row-stats">
                <span class="add">+{c.added}</span>
                <span class="rem">-{c.removed}</span>
              </span>

              <div class="row-actions">
                <button
                  type="button"
                  class="icon-act"
                  title={t('Open diff')}
                  aria-label={t('Open diff')}
                  onclick={() => post({ type: 'change-open', path: c.path })}
                >
                  <Icon name="open" size={13} />
                </button>
                <button
                  type="button"
                  class="icon-act"
                  disabled={app.busy}
                  title={t('Undo change')}
                  aria-label={t('Undo change')}
                  onclick={() => post({ type: 'change-undo', path: c.path })}
                >
                  <Icon name="undo" size={13} />
                </button>
                <button
                  type="button"
                  class="icon-act"
                  title={t('Keep change')}
                  aria-label={t('Keep change')}
                  onclick={() => post({ type: 'change-keep', path: c.path })}
                >
                  <Icon name="check" size={13} />
                </button>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </div>
{/if}

<style>
  .changes-wrap {
    padding: 0 10px 6px;
  }

  .changes-card {
    max-width: var(--chat-max-w, 860px);
    margin: 0 auto;
    border-radius: var(--radius-card);
    border: 1px solid var(--border-strong);
    background: var(--glass);
    backdrop-filter: var(--blur);
    -webkit-backdrop-filter: var(--blur);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.14);
    overflow: hidden;
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px 6px 10px;
    min-height: 36px;
  }

  .toggle-btn {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    flex: 1;
    text-align: left;
    color: var(--fg);
    font-weight: 600;
    font-size: 0.92em;
    padding: 2px 4px;
    border-radius: var(--radius-sm);
  }
  .toggle-btn:hover { background: var(--surface-hover); }

  .chev {
    display: inline-flex;
    color: var(--muted);
    transition: transform 0.15s ease;
  }
  .chev.collapsed { transform: rotate(-90deg); }

  .count { white-space: nowrap; }

  .stats {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--vscode-editor-font-family, ui-monospace, monospace);
    font-size: 0.85em;
    font-weight: 600;
    white-space: nowrap;
  }
  .add { color: #3fb950; }
  .rem { color: #f85149; }

  .head-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .act-pill {
    height: 26px;
    padding: 0 11px;
    border-radius: 999px;
    font-size: 0.85em;
    font-weight: 600;
    white-space: nowrap;
    transition: filter 0.12s, background 0.12s, opacity 0.12s;
  }
  .act-pill:disabled { opacity: 0.45; cursor: not-allowed; }
  .act-pill.undo {
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--fg);
  }
  .act-pill.undo:hover:not(:disabled) { background: var(--surface-hover); }
  .act-pill.keep {
    background: var(--fg);
    color: var(--bg);
  }
  .act-pill.keep:hover { filter: brightness(0.92); }

  .list {
    list-style: none;
    margin: 0;
    padding: 2px 6px 6px;
    border-top: 1px solid var(--border);
    max-height: 170px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 4px;
    border-radius: var(--radius-sm);
    min-width: 0;
  }
  .row:hover { background: var(--surface); }

  .file-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
    text-align: left;
    padding: 2px 2px;
  }

  .ficon {
    display: inline-flex;
    color: var(--muted);
    flex-shrink: 0;
  }

  .fname {
    font-weight: 600;
    font-size: 0.9em;
    color: var(--fg);
    white-space: nowrap;
    flex-shrink: 0;
  }

  .fdir {
    color: var(--muted);
    font-size: 0.82em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }

  .badge {
    font-size: 0.68em;
    font-weight: 700;
    letter-spacing: 0.04em;
    padding: 2px 7px;
    border-radius: 999px;
    flex-shrink: 0;
    text-transform: uppercase;
  }
  .badge.added {
    background: rgba(63, 185, 80, 0.16);
    color: #3fb950;
  }
  .badge.modified {
    background: rgba(88, 166, 255, 0.16);
    color: #58a6ff;
  }
  .badge.deleted {
    background: rgba(248, 81, 73, 0.18);
    color: #f85149;
  }

  .row-stats { font-size: 0.82em; flex-shrink: 0; }

  .row-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .icon-act {
    width: 24px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-sm);
    color: var(--muted);
    transition: background 0.12s, color 0.12s;
  }
  .icon-act:hover:not(:disabled) {
    background: var(--surface-hover);
    color: var(--fg);
  }
  .icon-act:disabled { opacity: 0.4; cursor: not-allowed; }
</style>
