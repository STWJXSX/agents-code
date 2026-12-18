<script lang="ts">
  import type { TranscriptItem } from '@shared/protocol';
  import { PROVIDER_NAMES } from '@shared/protocol';
  import { getChat, PROVIDER_COLORS } from '../lib/state.svelte';
  import { t } from '../lib/i18n.svelte';
  import Icon from './Icon.svelte';
  import Markdown from './Markdown.svelte';

  const { app, post } = getChat();

  let { item }: { item: Extract<TranscriptItem, { kind: 'subagent' }> } = $props();
  let open = $state(false);
  let fixing = $state(false);
  let fix = $state('');

  const running = $derived(item.status === 'running');
  // Subagente de otra IA (herramienta `delegate`): Agents Code controla su sesión.
  const d = $derived(item.delegate);
  const canStop = $derived(!!d || app.capabilities.stopSubagent);
  const direct = $derived(!!d || app.capabilities.messageSubagent);
  const recent = $derived(item.lines.slice(-3));
  const statusText: Record<string, string> = { running: 'Working', completed: 'Done', failed: 'Failed', stopped: 'Stopped' };

  function sendFix() {
    const t = fix.trim();
    if (!t) return;
    post({ type: 'subagent-message', id: item.id, text: t });
    fix = '';
    fixing = false;
  }
</script>

<div class="card" class:running style:--ai={d ? PROVIDER_COLORS[d.provider] : null}>
  <button type="button" class="head" aria-expanded={open} onclick={() => (open = !open)}>
    {#if d}
      <span class="aidot" title={PROVIDER_NAMES[d.provider]}></span>
    {:else}
      <Icon name="agents" size={15} class="ai" />
    {/if}
    <span class="title">{item.title}</span>
    <span class="pill {item.status}">
      {#if running}<span class="dotpulse"></span>{/if}{t(statusText[item.status])}
    </span>
    <Icon name="chevron-right" size={12} class="chev {open ? 'rot' : ''}" />
  </button>

  {#if d}
    <div class="sub">
      <span class="who">{PROVIDER_NAMES[d.provider]}{d.model ? ` · ${d.model}` : ''}</span>
      {#if d.background}<span class="type">{t('background')}</span>{/if}
      <span class="grow"></span>
      <button type="button" class="link small" title={t("Open the subagent's conversation")} onclick={() => post({ type: 'open-conversation', id: d.childId })}>
        <Icon name="open" size={12} />{t('Open')}
      </button>
    </div>
  {:else if item.agentType || item.summary}
    <div class="sub">
      {#if item.summary}<span>{item.summary}</span>{/if}
      {#if item.agentType && item.agentType !== 'general-purpose'}<span class="type">{item.agentType}</span>{/if}
    </div>
  {/if}

  {#if open}
    <div class="body">
      {#if item.prompt}<div class="prompt">{item.prompt}</div>{/if}
      {#each item.lines as l, i (i)}<div class="line">{l}</div>{/each}
      {#if item.result}<div class="result"><Markdown source={item.result} /></div>{/if}
    </div>
  {:else if recent.length && running}
    <div class="body">
      {#each recent as l, i (i)}<div class="line">{l}</div>{/each}
    </div>
  {/if}

  {#if running}
    <div class="foot">
      {#if fixing}
        <!-- svelte-ignore a11y_autofocus -->
        <input
          class="fix"
          autofocus
          bind:value={fix}
          placeholder={direct ? t('Instruction for this subagent…') : t('This goes to the main agent…')}
          onkeydown={(e) => {
            if (e.key === 'Enter') sendFix();
            if (e.key === 'Escape') { e.stopPropagation(); fixing = false; }
          }}
        />
        <button type="button" class="icon-btn" title={t('Send')} aria-label={t('Send correction')} onclick={sendFix}><Icon name="send" size={14} /></button>
      {:else}
        <button type="button" class="link" onclick={() => (fixing = true)}><Icon name="pencil" size={13} />{t('Correct…')}</button>
        <span class="grow"></span>
      {/if}
      {#if canStop}
        <button type="button" class="icon-btn" title={t('Stop this subagent')} aria-label={t('Stop this subagent')} onclick={() => post({ type: 'subagent-stop', id: item.id })}>
          <Icon name="stop" size={13} />
        </button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .card {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    padding: 4px 6px 6px;
    animation: appear 0.18s var(--ease);
  }
  .card.running { border-color: color-mix(in srgb, var(--accent) 40%, var(--border)); }
  .head {
    display: flex; align-items: center; gap: 8px; width: 100%;
    padding: 5px 6px; border-radius: var(--radius-sm); text-align: left;
  }
  .head:hover { background: var(--hover); }
  .head :global(.ai) { color: var(--accent); }
  .card.running[style*='--ai'] { border-color: color-mix(in srgb, var(--ai) 45%, var(--border)); }
  .aidot { width: 9px; height: 9px; margin: 0 3px; border-radius: 50%; background: var(--ai); flex: none; }
  .who { color: var(--fg); opacity: 0.85; }
  .link.small { padding: 1px 6px; font-size: 11.5px; }
  .head :global(.chev) { opacity: 0.6; transition: transform 0.15s; }
  .head :global(.rot) { transform: rotate(90deg); }
  .title { flex: 1; min-width: 0; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pill {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: 11px; padding: 1px 8px; border-radius: 10px;
    background: var(--surface-2); color: var(--muted); white-space: nowrap;
  }
  .pill.completed { color: var(--ok); }
  .pill.failed { color: var(--danger); }
  .dotpulse { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); animation: pulse 1.2s ease-in-out infinite; }
  .sub { display: flex; gap: 8px; padding: 0 6px 2px 29px; font-size: var(--fs-sm); color: var(--muted); }
  .type { opacity: 0.8; font-family: var(--mono); font-size: 11px; }
  .body { padding: 2px 6px 2px 29px; display: flex; flex-direction: column; gap: 2px; }
  .line, .prompt {
    font-size: 12px; color: var(--muted);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .prompt { white-space: pre-wrap; margin-bottom: 4px; max-height: 120px; overflow: auto; }
  .result { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--border); font-size: var(--fs-sm); }
  .foot { display: flex; align-items: center; gap: 4px; padding: 4px 0 0 23px; }
  .grow { flex: 1; }
  .link {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: var(--fs-sm); color: var(--muted); padding: 3px 6px; border-radius: var(--radius-sm);
  }
  .link:hover { background: var(--hover); color: var(--fg); }
  .fix {
    flex: 1; min-width: 0; padding: 4px 8px; border-radius: var(--radius-sm);
    border: 1px solid var(--focus); background: var(--input-bg); font-size: var(--fs-sm);
  }
</style>
