<script lang="ts">
  import { PROVIDER_NAMES } from '@shared/protocol';
  import { t } from '../lib/i18n.svelte';
  import { getChat } from '../lib/state.svelte';
  import Markdown from './Markdown.svelte';
  import Notice from './Notice.svelte';
  import PermissionCard from './PermissionCard.svelte';
  import QuestionCard from './QuestionCard.svelte';
  import SubagentCard from './SubagentCard.svelte';
  import Thinking from './Thinking.svelte';
  import ToolLine from './ToolLine.svelte';
  import UserBubble from './UserBubble.svelte';

  const { app, post } = getChat();

  let scroller: HTMLDivElement;
  let stick = true;

  const last = $derived(app.items[app.items.length - 1]);
  const provider = $derived(app.providers.find((p) => p.id === app.settings.provider));
  const waiting = $derived(app.items.some((i) => (i.kind === 'permission' && i.status === 'pending') || (i.kind === 'question' && i.answers === undefined)));
  const showWorking = $derived(app.busy && !waiting && !(last?.kind === 'assistant' || last?.kind === 'thinking'));
  const canEdit = $derived(!!app.conversation && !app.conversation.parentId && app.settings.provider !== 'agy2');

  function onscroll() {
    stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
  }

  // Seguir al final mientras llega texto, salvo que el usuario haya subido.
  $effect.pre(() => {
    void app.items.length;
    const tail = last && (last.kind === 'assistant' || last.kind === 'thinking') ? last.text.length : 0;
    void tail;
    void showWorking;
    if (!scroller) return;
    const should = stick;
    requestAnimationFrame(() => {
      if (should && scroller) scroller.scrollTop = scroller.scrollHeight;
    });
  });

  // Al cambiar de conversación, ir al final.
  $effect(() => {
    void app.conversation?.id;
    stick = true;
    requestAnimationFrame(() => scroller && (scroller.scrollTop = scroller.scrollHeight));
  });
</script>

<div class="chat" bind:this={scroller} {onscroll} role="log" aria-live="polite" aria-label={t('Conversation')}>
  {#if !app.items.length}
    <div class="empty">
      <div class="logo" aria-hidden="true">
        <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M12 3l1.8 4.6L18 9.4l-4.2 1.8L12 16l-1.8-4.8L6 9.4l4.2-1.8z"/><path d="M18.5 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg>
      </div>
      <div class="hello">{t('What are we working on?')}</div>
      {#if provider && !provider.installed}
        <div class="warn">{t('{provider} is not installed.', { provider: PROVIDER_NAMES[provider.id] })}</div>
        {#if provider.installHint && /^(curl|npm|pipx|uv|brew)\b/.test(provider.installHint)}
          <code class="cmd">{provider.installHint}</code>
          <button type="button" class="btn" onclick={() => post({ type: 'install', provider: provider.id })}>{t('Install in a terminal')}</button>
        {:else if provider.installHint}
          <div class="hint">{provider.installHint}</div>
        {/if}
      {:else if provider}
        <div class="hint">{PROVIDER_NAMES[provider.id]}{provider.version ? ` ${provider.version}` : ''} · {app.currentProject}</div>
        {#if provider.loggedIn === false}
          <button type="button" class="btn" onclick={() => post({ type: 'login' })}>{t('Sign in to {name}', { name: PROVIDER_NAMES[provider.id] })}</button>
        {/if}
      {/if}
    </div>
  {/if}

  <div class="items">
    {#each app.items as item, i (item.kind + item.id)}
      {@const live = app.busy && i === app.items.length - 1}
      <div class="item {item.kind}">
        {#if item.kind === 'user'}
          {#key app.conversation?.id}
            {@const conversationId = app.conversation?.id}
            <UserBubble {item} onSave={canEdit && conversationId
              ? (text) => post({ type: 'edit-message', conversationId, id: item.id, text })
              : undefined} />
          {/key}
        {:else if item.kind === 'assistant'}<Markdown source={item.text} streaming={live} />
        {:else if item.kind === 'thinking'}<Thinking text={item.text} {live} />
        {:else if item.kind === 'tool'}<ToolLine {item} />
        {:else if item.kind === 'permission'}<PermissionCard {item} />
        {:else if item.kind === 'question'}<QuestionCard {item} />
        {:else if item.kind === 'subagent'}<SubagentCard {item} />
        {:else if item.kind === 'notice'}<Notice level={item.level} text={item.text} action={item.action} />
        {/if}
      </div>
    {/each}

    {#if showWorking}
      <div class="working" role="status"><span class="dots"><i></i><i></i><i></i></span><span class="working-label">{t('Working…')}</span></div>
    {/if}
  </div>
</div>

<style>
  .chat {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: var(--pad) var(--pad) 8px;
    scroll-behavior: auto;
  }
  .items { display: flex; flex-direction: column; max-width: var(--chat-max-w, 860px); margin: 0 auto; }
  .item { min-width: 0; }
  /* Ritmo vertical: más aire antes de cada mensaje del usuario y de cada respuesta. */
  .item + .item { margin-top: 10px; }
  .item.tool + .item.tool, .item.thinking + .item.tool, .item.tool + .item.thinking { margin-top: 2px; }
  .item.user:not(:first-child) { margin-top: 22px; }
  .item.assistant { animation: appear 0.16s var(--ease); }

  .empty {
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
    min-height: 60%; text-align: center; padding: 24px 8px; color: var(--muted);
    animation: appear 0.3s var(--ease);
  }
  .logo { color: var(--accent); opacity: 0.9; margin-bottom: 4px; }
  .hello { font-size: 1.15em; color: var(--fg); font-weight: 500; }
  .hint { font-size: var(--fs-sm); }
  .warn { font-size: var(--fs-sm); color: var(--warn); max-width: 280px; }
  .cmd {
    font-family: var(--mono); font-size: 11.5px; padding: 4px 8px; border-radius: var(--radius-sm);
    background: var(--surface-2); color: var(--fg); max-width: 100%; overflow-wrap: anywhere; user-select: all;
  }
  .empty .btn { margin-top: 4px; }

  .working {
    display: flex; align-items: center; gap: 8px; margin-top: 10px;
    font-size: var(--fs-sm); color: var(--muted); animation: appear 0.2s var(--ease);
  }
  .dots { display: inline-flex; align-items: center; gap: 4px; height: 12px; }
  .dots i {
    width: 6px; height: 6px; border-radius: 50%; background: var(--accent);
    animation: dot-wave 1.2s ease-in-out infinite !important;
  }
  .dots i:nth-child(2) { animation-delay: 0.16s !important; }
  .dots i:nth-child(3) { animation-delay: 0.32s !important; }
  .working-label {
    background: linear-gradient(90deg, var(--muted) 0%, var(--muted) 40%, var(--fg) 50%, var(--muted) 60%, var(--muted) 100%);
    background-size: 200% 100%;
    -webkit-background-clip: text; background-clip: text; color: transparent;
    animation: shimmer 2s linear infinite !important;
  }
  @keyframes dot-wave {
    0%, 60%, 100% { transform: translateY(0) scale(0.85); opacity: 0.4; }
    30% { transform: translateY(-5px) scale(1); opacity: 1; }
  }
</style>
