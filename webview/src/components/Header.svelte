<script lang="ts">
  import { PROVIDER_NAMES } from '@shared/protocol';
  import { getChat, PROVIDER_COLORS } from '../lib/state.svelte';
  import Icon from './Icon.svelte';

  const { app, post } = getChat();

  let { split, onToggleSplit }: { split: boolean; onToggleSplit?: () => void } = $props();
  const splitLabel = $derived(split ? 'Close split view' : 'Split chat');

  let tasksOpen = $state(false);
  let now = $state(Date.now());
  let wrap = $state<HTMLDivElement>();

  $effect(() => {
    if (!tasksOpen) return;
    now = Date.now();
    const t = setInterval(() => (now = Date.now()), 1000);
    const onDown = (e: PointerEvent) => { if (wrap && !wrap.contains(e.target as Node)) tasksOpen = false; };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') tasksOpen = false; };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => { clearInterval(t); window.removeEventListener('pointerdown', onDown, true); window.removeEventListener('keydown', onKey); };
  });
  $effect(() => { if (!app.tasks.length) tasksOpen = false; });

  function elapsed(from: number) {
    const s = Math.max(0, Math.floor((now - from) / 1000));
    return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  }
</script>

<header>
  <button
    type="button"
    class="history"
    class:open={app.historyOpen}
    aria-expanded={app.historyOpen}
    title="Conversations (search and history)"
    onclick={() => { app.settingsOpen = false; app.historyOpen = !app.historyOpen; }}
  >
    <Icon name="history" size={15} />
    {#if app.conversation && app.items.length}
      <span class="dot" style:background={PROVIDER_COLORS[app.conversation.provider]}></span>
    {/if}
    <span class="title">{app.items.length ? app.conversation?.title : 'New conversation'}</span>
    <Icon name="chevron" size={12} class="chev" />
  </button>
  {#if app.tasks.length}
    <div class="tasks-wrap" bind:this={wrap}>
      <button
        type="button"
        class="tasks-btn"
        class:open={tasksOpen}
        aria-expanded={tasksOpen}
        title="{app.tasks.length} task{app.tasks.length === 1 ? '' : 's'} running"
        onclick={() => (tasksOpen = !tasksOpen)}
      >
        <span class="pulse"></span>{app.tasks.length}
      </button>
      {#if tasksOpen}
        <div class="tasks" role="dialog" aria-label="Running tasks">
          <div class="tasks-title">Running tasks</div>
          {#each app.tasks as t (t.id)}
            <div class="task">
              <button
                type="button"
                class="task-main"
                title="Open the conversation"
                onclick={() => { tasksOpen = false; post({ type: 'open-conversation', id: t.conversationId }); }}
              >
                <span class="tdot" style:background={PROVIDER_COLORS[t.provider]}></span>
                <span class="ttext">
                  <span class="tname">{t.title}</span>
                  <span class="tmeta">
                    {t.kind === 'delegate' ? `${PROVIDER_NAMES[t.provider]} subagent` : `${PROVIDER_NAMES[t.provider]} · background`}
                    {#if t.conversationId !== app.conversation?.id} · in “{t.conversationTitle}”{/if}
                    · {elapsed(t.startedAt)}
                  </span>
                </span>
              </button>
              <button type="button" class="icon-btn" title="Stop" aria-label="Stop {t.title}" onclick={() => post({ type: 'task-stop', id: t.id, conversationId: t.conversationId })}>
                <Icon name="stop" size={12} />
              </button>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
  <button
    type="button"
    class="icon-btn"
    title="New conversation"
    aria-label="New conversation"
    onclick={() => { app.historyOpen = false; app.settingsOpen = false; post({ type: 'new-conversation' }); }}
  >
    <Icon name="plus" size={16} />
  </button>
  {#if onToggleSplit}
    <button
      type="button"
      class="icon-btn"
      class:split-open={split}
      title={splitLabel}
      aria-label={splitLabel}
      aria-pressed={split}
      onclick={onToggleSplit}
    >
      <Icon name="split" size={16} />
    </button>
  {/if}
  <button
    type="button"
    class="icon-btn"
    title="Settings"
    aria-label="Settings"
    aria-expanded={app.settingsOpen}
    onclick={() => {
      app.historyOpen = false;
      app.settingsOpen = !app.settingsOpen;
      if (app.settingsOpen) post({ type: 'accounts-refresh' });
    }}
  >
    <Icon name="settings" size={16} />
  </button>
</header>

<style>
  header {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px 6px 6px;
    border-bottom: 1px solid var(--border);
    flex: none;
  }
  .split-open { color: var(--accent); background: var(--accent-soft); }
  .history {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    flex: 1;
    height: 28px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    color: var(--fg);
    text-align: left;
  }
  .history:hover, .history.open { background: var(--hover); }
  .history :global(svg:first-child) { color: var(--muted); }
  .title { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
  .dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
  .history :global(.chev) { opacity: 0.55; flex: none; transition: transform 0.15s; }
  .history.open :global(.chev) { transform: rotate(180deg); }

  .tasks-wrap { position: relative; flex: none; }
  .tasks-btn {
    display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 9px;
    border-radius: 12px; font-size: 11.5px; font-variant-numeric: tabular-nums;
    color: var(--fg); background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .tasks-btn:hover, .tasks-btn.open { background: color-mix(in srgb, var(--accent) 24%, transparent); }
  .pulse { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); animation: pulse 1.2s ease-in-out infinite; }
  .tasks {
    position: absolute; right: 0; top: calc(100% + 6px); z-index: 30;
    width: min(330px, calc(100vw - 24px)); max-height: 60vh; overflow: auto;
    padding: 6px; border-radius: var(--radius); border: 1px solid var(--border-strong);
    background: var(--vscode-menu-background, var(--surface)); box-shadow: 0 8px 24px rgb(0 0 0 / 0.28);
    animation: appear 0.12s var(--ease);
  }
  .tasks-title { padding: 4px 8px 6px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
  .task { display: flex; align-items: center; gap: 2px; }
  .task-main {
    flex: 1; min-width: 0; display: flex; align-items: flex-start; gap: 8px;
    padding: 6px 8px; border-radius: var(--radius-sm); text-align: left;
  }
  .task-main:hover { background: var(--hover); }
  .tdot { width: 7px; height: 7px; border-radius: 50%; margin-top: 6px; flex: none; }
  .ttext { min-width: 0; display: flex; flex-direction: column; }
  .tname { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tmeta { font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
