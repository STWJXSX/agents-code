<script lang="ts">
  import { PROVIDER_NAMES } from '@shared/protocol';
  import { t } from '../lib/i18n.svelte';
  import { getChat } from '../lib/state.svelte';
  import Icon from './Icon.svelte';
  import ProviderLogo from './ProviderLogo.svelte';

  const { app, post } = getChat();

  let { split, onToggleSplit }: { split: boolean; onToggleSplit?: () => void } = $props();
  const splitLabel = $derived(split ? t('Close split view') : t('Split chat'));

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
    title={t('Conversations (search and history)')}
    onclick={() => { app.settingsOpen = false; app.skillsOpen = false; app.historyOpen = !app.historyOpen; }}
  >
    <Icon name="history" size={18} />
    {#if app.conversation && app.items.length}
      <ProviderLogo id={app.conversation.provider} size={16} />
    {/if}
    <span class="title">{app.items.length ? app.conversation?.title : t('New conversation')}</span>
    <Icon name="chevron" size={14} class="chev" />
  </button>
  {#if app.tasks.length}
    <div class="tasks-wrap" bind:this={wrap}>
      <button
        type="button"
        class="tasks-btn"
        class:open={tasksOpen}
        aria-expanded={tasksOpen}
        title={app.tasks.length === 1 ? t('{n} task running', { n: app.tasks.length }) : t('{n} tasks running', { n: app.tasks.length })}
        onclick={() => (tasksOpen = !tasksOpen)}
      >
        <span class="pulse"></span>{app.tasks.length}
      </button>
      {#if tasksOpen}
        <div class="tasks" role="dialog" aria-label={t('Running tasks')}>
          <div class="tasks-title">{t('Running tasks')}</div>
          {#each app.tasks as task (task.id)}
            <div class="task">
              <button
                type="button"
                class="task-main"
                title={t('Open the conversation')}
                onclick={() => { tasksOpen = false; post({ type: 'open-conversation', id: task.conversationId }); }}
              >
                <span class="tlogo"><ProviderLogo id={task.provider} size={16} /></span>
                <span class="ttext">
                  <span class="tname">{task.title}</span>
                  <span class="tmeta">
                    {task.kind === 'delegate' ? t('{provider} subagent', { provider: PROVIDER_NAMES[task.provider] }) : t('{provider} · background', { provider: PROVIDER_NAMES[task.provider] })}
                    {#if task.conversationId !== app.conversation?.id} · {t('in “{title}”', { title: task.conversationTitle })}{/if}
                    · {elapsed(task.startedAt)}
                  </span>
                </span>
              </button>
              <button type="button" class="icon-btn" title={t('Stop')} aria-label={t('Stop {title}', { title: task.title })} onclick={() => post({ type: 'task-stop', id: task.id, conversationId: task.conversationId })}>
                <Icon name="stop" size={14} />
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
    title={t('New conversation')}
    aria-label={t('New conversation')}
    onclick={() => { app.historyOpen = false; app.skillsOpen = false; app.settingsOpen = false; post({ type: 'new-conversation' }); }}
  >
    <Icon name="compose" size={20} />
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
      <Icon name="split" size={20} />
    </button>
  {/if}
  <button
    type="button"
    class="icon-btn"
    class:split-open={app.skillsOpen}
    title={t('Skills')}
    aria-label={t('Skills')}
    aria-expanded={app.skillsOpen}
    onclick={() => {
      app.historyOpen = false;
      app.settingsOpen = false;
      app.skillsOpen = !app.skillsOpen;
      if (app.skillsOpen) post({ type: 'skills-list' });
    }}
  >
    <Icon name="sparkles" size={20} />
  </button>
  <button
    type="button"
    class="icon-btn"
    title={t('Settings')}
    aria-label={t('Settings')}
    aria-expanded={app.settingsOpen}
    onclick={() => {
      app.historyOpen = false;
      app.skillsOpen = false;
      app.settingsOpen = !app.settingsOpen;
      if (app.settingsOpen) post({ type: 'accounts-refresh' });
    }}
  >
    <Icon name="settings" size={20} />
  </button>
</header>

<style>
  header {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: var(--header-pad, 10px 10px 10px 8px);
    border-bottom: 1px solid var(--glass-border);
    background: var(--glass-strong);
    backdrop-filter: var(--blur);
    -webkit-backdrop-filter: var(--blur);
    box-shadow: 0 1px 0 var(--glass-hi) inset;
    position: relative;
    z-index: 5;
    flex: none;
  }
  .split-open { color: var(--accent); background: var(--accent-soft); }
  .history {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    flex: 1;
    height: 38px;
    padding: 0 12px;
    border-radius: 12px;
    font-size: calc(var(--fs) + 0.5px);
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
    display: inline-flex; align-items: center; gap: 7px; height: 32px; padding: 0 13px;
    border-radius: 16px; font-size: 12.5px; font-variant-numeric: tabular-nums;
    color: var(--fg); background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .tasks-btn:hover, .tasks-btn.open { background: color-mix(in srgb, var(--accent) 24%, transparent); }
  .pulse { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); animation: pulse 1.2s ease-in-out infinite; }
  .tasks {
    position: absolute; right: 0; top: calc(100% + 6px); z-index: 30;
    width: min(330px, calc(100vw - 24px)); max-height: 60vh; overflow: auto;
    padding: 6px; border-radius: var(--radius); border: 1px solid var(--border-strong);
    background: var(--glass-strong); backdrop-filter: var(--blur); box-shadow: var(--shadow);
    animation: appear 0.12s var(--ease);
  }
  .tasks-title { padding: 4px 8px 6px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
  .task { display: flex; align-items: center; gap: 2px; }
  .task-main {
    flex: 1; min-width: 0; display: flex; align-items: flex-start; gap: 8px;
    padding: 6px 8px; border-radius: var(--radius-sm); text-align: left;
  }
  .task-main:hover { background: var(--hover); }
  .tlogo { margin-top: 3px; flex: none; }
  .tdot { width: 7px; height: 7px; border-radius: 50%; margin-top: 6px; flex: none; }
  .ttext { min-width: 0; display: flex; flex-direction: column; }
  .tname { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tmeta { font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
