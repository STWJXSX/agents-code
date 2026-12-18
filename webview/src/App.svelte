<script lang="ts">
  import type { ChatPaneId, HostToView } from '@shared/protocol';
  import { onMount } from 'svelte';
  import ChatPane from './components/ChatPane.svelte';
  import { createApp, receive } from './lib/state.svelte';
  import { ui } from './lib/ui.svelte';
  import { getLocal, paneTransport, post, setLocal } from './lib/vscode';

  const initialSplit = getLocal('split', false);
  let split = $state(initialSplit);
  let secondaryOpened = $state(initialSplit);
  let focusedPane: ChatPaneId = 'primary';
  const primary = createApp();
  const secondary = createApp();
  const secondView = paneTransport('secondary');

  onMount(() => {
    ui.init();
    const onmsg = (e: MessageEvent<HostToView>) => {
      const msg = e.data;
      if (msg.type === 'focus-input') {
        active().app.focusTick++;
      } else if (msg.type === 'providers' || msg.type === 'config' || msg.type === 'accounts' || msg.type === 'quotas' || msg.type === 'tasks' || msg.type === 'skills') {
        receive(primary, msg);
        receive(secondary, msg);
      } else {
        receive(msg.pane === 'secondary' ? secondary : primary, msg);
      }
    };
    window.addEventListener('message', onmsg);
    post({ type: 'ready' });
    if (initialSplit) secondView.post({ type: 'ready' });
    return () => window.removeEventListener('message', onmsg);
  });

  function active() {
    return split && focusedPane === 'secondary'
      ? { app: secondary, post: secondView.post }
      : { app: primary, post };
  }

  function toggleSplit() {
    split = !split;
    setLocal('split', split);
    if (split) {
      if (!secondaryOpened) {
        secondaryOpened = true;
        secondView.post({ type: 'ready' });
      }
      secondary.focusTick++;
    } else {
      focusedPane = 'primary';
      primary.focusTick++;
    }
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    const { app, post } = active();
    if (app.settingsOpen) app.settingsOpen = false;
    else if (app.skillsOpen) app.skillsOpen = false;
    else if (app.historyOpen) app.historyOpen = false;
    else if (app.busy) post({ type: 'interrupt' });
  }
</script>

<svelte:window {onkeydown} />

<main class:split>
  <ChatPane app={primary} pane="primary" {split} onToggleSplit={toggleSplit} onFocus={() => (focusedPane = 'primary')} />
  {#if secondaryOpened}
    <ChatPane app={secondary} pane="secondary" {split} onFocus={() => (focusedPane = 'secondary')} />
  {/if}
</main>

<style>
  main { height: 100%; display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); }
  main.split { grid-template-columns: repeat(2, minmax(0, 1fr)); }

  @media (max-width: 659px) {
    main.split {
      grid-template: repeat(2, minmax(260px, 1fr)) / minmax(0, 1fr);
      --chat-draft-min-height: 2.6em;
      --chat-draft-max-height: min(26vh, 180px);
      overflow-y: auto;
    }
  }
</style>
