<script lang="ts">
  import type { ChatPaneId } from '@shared/protocol';
  import { PROVIDER_NAMES } from '@shared/protocol';
  import { untrack } from 'svelte';
  import { t } from '../lib/i18n.svelte';
  import { type createApp, PROVIDER_COLORS, setChat } from '../lib/state.svelte';
  import { ui } from '../lib/ui.svelte';
  import { paneTransport } from '../lib/vscode';
  import AccountsPanel from './AccountsPanel.svelte';
  import ChangesBar from './ChangesBar.svelte';
  import Chat from './Chat.svelte';
  import Composer from './Composer.svelte';
  import Header from './Header.svelte';
  import HistoryPanel from './HistoryPanel.svelte';
  import SetupPanel from './SetupPanel.svelte';
  import SkillsPanel from './SkillsPanel.svelte';

  let { app, pane, split, onToggleSplit, onFocus }: {
    app: ReturnType<typeof createApp>;
    pane: ChatPaneId;
    split: boolean;
    onToggleSplit?: () => void;
    onFocus: () => void;
  } = $props();

  const transport = untrack(() => paneTransport(pane));
  untrack(() => setChat({ app, ...transport }));
  const accent = $derived(ui.prefs.accent || app.accent || PROVIDER_COLORS[app.settings.provider]);
</script>

<section
  class="pane"
  class:secondary={pane === 'secondary'}
  hidden={pane === 'secondary' && !split}
  aria-label={pane === 'primary' ? t('Primary chat') : t('Second chat')}
  style:--accent={accent}
  onfocusin={onFocus}
>
  <Header {split} {onToggleSplit} />
  <div class="body">
    {#if app.ready}
      <Chat />
      {#if app.settings.provider === 'agy2'}
        <div class="archive">{t('Archived conversation · Gemini 2')}</div>
      {:else}
        {#if app.recovery && !app.busy && app.conversation}
          <div class="recovery" role="status">
            {#if app.recovery.kind === 'quota'}
              {t('{provider} reached a usage limit. You can switch AI below and send your next message.', { provider: PROVIDER_NAMES[app.settings.provider] })}
            {:else}
              {t('Send your next message to continue this conversation.')}
            {/if}
          </div>
        {/if}
        {#if ui.prefs.changesBar}
          <ChangesBar />
        {/if}
        <Composer />
      {/if}
    {/if}
    {#if app.historyOpen}<HistoryPanel />{/if}
    {#if app.skillsOpen}<SkillsPanel />{/if}
    {#if app.settingsOpen}<AccountsPanel />{/if}
    {#if app.ready && !app.config.setupDone}<SetupPanel />{/if}
  </div>
</section>

<style>
  .pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; position: relative; }
  .pane[hidden] { display: none; }
  .pane:focus-within { z-index: 1; }
  .secondary { border-inline-start: 1px solid var(--border-strong); }
  .body { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .archive { padding: 10px 12px; color: var(--muted); border-top: 1px solid var(--border); }
  .recovery { margin: 0 10px 8px; padding: 9px 10px; border: 1px solid var(--border-strong); border-radius: var(--radius); background: var(--surface); }

  @media (max-width: 659px) {
    .secondary { border-inline-start: 0; border-block-start: 1px solid var(--border-strong); }
  }
</style>
