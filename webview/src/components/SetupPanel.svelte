<script lang="ts">
  import type { ActiveProviderId } from '@shared/protocol';
  import { GEMINI_KEY_URL, PROVIDER_NAMES, PROVIDERS } from '@shared/protocol';
  import { t } from '../lib/i18n.svelte';
  import { getChat, PROVIDER_COLORS, PROVIDER_META } from '../lib/state.svelte';
  import Icon from './Icon.svelte';

  const { app, post } = getChat();

  // Pre-select installed providers on first launch.
  let selected = $state<ActiveProviderId[]>([]);
  let paths = $state<Partial<Record<ActiveProviderId, string>>>({});
  let expandedPaths = $state<Partial<Record<ActiveProviderId, boolean>>>({});
  let geminiKey = $state('');
  let initialized = false;

  $effect(() => {
    if (initialized || !app.ready) return;
    initialized = true;
    const installed = PROVIDERS.filter((id) => app.providers.some((p) => p.id === id && p.installed));
    selected = app.config.enabled.length ? [...app.config.enabled] : installed;
    paths = { ...app.config.paths };
    for (const id of PROVIDERS) {
      if (paths[id]) expandedPaths[id] = true;
    }
  });

  function toggle(id: ActiveProviderId) {
    if (selected.includes(id)) selected = selected.filter((x) => x !== id);
    else selected = PROVIDERS.filter((x) => x === id || selected.includes(x));
  }

  function finish() {
    if (!selected.length) return;
    const cleanPaths: Partial<Record<ActiveProviderId, string>> = {};
    for (const id of PROVIDERS) {
      if (id !== 'gemini') cleanPaths[id] = (paths[id] ?? '').trim();
    }
    post({
      type: 'save-config',
      config: {
        enabled: [...selected],
        paths: cleanPaths,
        ...(geminiKey.trim() ? { geminiApiKey: geminiKey.trim() } : {}),
        setupDone: true,
      },
    });
  }
</script>

<div class="setup" role="dialog" aria-label={t('Welcome setup')}>
  <div class="inner">
    <div class="hero">
      <div class="logo" aria-hidden="true">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round">
          <path d="M12 3l1.8 4.6L18 9.4l-4.2 1.8L12 16l-1.8-4.8L6 9.4l4.2-1.8z"/>
          <path d="M18.5 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>
        </svg>
      </div>
      <h2>{t('Welcome to Agents Code')}</h2>
      <p class="lead">
        {t('Select the coding AIs you have installed or want to use. Only enabled AIs will appear in the AI selector and usage limits. You can change this anytime in Settings.')}
      </p>
    </div>

    <div class="list" role="group" aria-label={t('Available AIs')}>
      {#each PROVIDERS as id (id)}
        {@const status = app.providers.find((p) => p.id === id)}
        {@const checked = selected.includes(id)}
        {@const showPath = !!expandedPaths[id]}
        <div class="card" class:checked>
          <div class="row">
            <label class="toggle">
              <input
                type="checkbox"
                checked={checked}
                aria-label={t('Enable {name}', { name: PROVIDER_NAMES[id] })}
                onchange={() => toggle(id)}
              />
              <span class="dot" style:background={PROVIDER_COLORS[id]}></span>
              <span class="info">
                <span class="name">{PROVIDER_NAMES[id]}</span>
                <span class="sub">{t(PROVIDER_META[id].subtitle)}</span>
              </span>
            </label>
            <span class="badge" class:ok={status?.installed}>
              {#if id === 'gemini'}
                {status?.installed ? t('API key set') : geminiKey.trim() ? t('Key entered') : t('Needs API key')}
              {:else if status?.installed}
                {status.version ? t('Installed v{version}', { version: status.version }) : t('Installed')}
              {:else}
                {t('Not detected')}
              {/if}
            </span>
            <button
              type="button"
              class="path-toggle"
              class:active={showPath || !!paths[id]?.trim()}
              title={id === 'gemini' ? t('Enter your Gemini API key') : t('Configure custom binary path')}
              aria-expanded={showPath}
              onclick={() => (expandedPaths[id] = !showPath)}
            >
              {id === 'gemini' ? t('API key') : t('Path')}
            </button>
          </div>
          {#if showPath && id === 'gemini'}
            <div class="path-row">
              <input
                type="password"
                class="path-input"
                autocomplete="off"
                spellcheck="false"
                aria-label={t('Gemini API key')}
                placeholder={app.config.geminiApiKeySet ? t('Saved key ••••{hint} — paste to replace', { hint: app.config.geminiApiKeyHint ?? '' }) : t('Paste your Gemini API key')}
                bind:value={geminiKey}
                oninput={() => { if (geminiKey.trim() && !checked) toggle(id); }}
              />
            </div>
            <p class="key-hint">{t('Get a free key at ')}<a href={GEMINI_KEY_URL}>Google AI Studio</a>{t(". It is stored in VS Code's secret storage.")}</p>
          {:else if showPath}
            <div class="path-row">
              <input
                type="text"
                class="path-input"
                aria-label={t('{name} binary path', { name: PROVIDER_NAMES[id] })}
                placeholder={status?.path ? t('Auto: {path}', { path: status.path }) : t('Auto ({bin})', { bin: PROVIDER_META[id].bin })}
                bind:value={paths[id]}
              />
              {#if paths[id]}
                <button type="button" class="icon-btn" title={t('Use auto-detection')} aria-label={t('Clear {name} path', { name: PROVIDER_NAMES[id] })} onclick={() => (paths[id] = '')}>
                  <Icon name="x" size={12} />
                </button>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>

    <div class="footer">
      <button type="button" class="btn" onclick={() => post({ type: 'redetect' })}>
        <Icon name="refresh" size={13} />
        {t('Detect again')}
      </button>
      <span class="grow"></span>
      {#if !selected.length}
        <span class="hint">{t('Select at least one AI')}</span>
      {/if}
      <button type="button" class="btn primary" disabled={!selected.length} onclick={finish}>
        {t('Continue')}
      </button>
    </div>
  </div>
</div>

<style>
  .setup {
    position: absolute;
    inset: 0;
    z-index: 15;
    overflow: auto;
    padding: 18px 14px 20px;
    background: var(--vscode-sideBar-background, var(--vscode-editor-background));
    display: flex;
    justify-content: center;
  }
  .inner {
    width: 100%;
    max-width: 480px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .hero { text-align: center; display: flex; flex-direction: column; align-items: center; gap: 6px; padding-top: 4px; }
  .logo { color: var(--accent); opacity: 0.9; }
  h2 { margin: 0; font-size: 16px; font-weight: 600; }
  .lead { margin: 0; font-size: var(--fs-sm); color: var(--muted); line-height: 1.45; max-width: 400px; }

  .list { display: flex; flex-direction: column; gap: 7px; }
  .card {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    padding: 8px 10px;
    transition: border-color 0.12s;
  }
  .card.checked { border-color: color-mix(in srgb, var(--accent) 55%, var(--border-strong)); }
  .row { display: flex; align-items: center; gap: 8px; }
  .toggle {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
  }
  .toggle input { margin: 0; accent-color: var(--accent); flex: none; }
  .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
  .info { display: flex; flex-direction: column; min-width: 0; }
  .name { font-weight: 500; font-size: 13px; }
  .sub { font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .badge {
    font-size: 11px;
    color: var(--muted);
    padding: 2px 6px;
    border-radius: 6px;
    background: var(--surface-2);
    white-space: nowrap;
    flex: none;
  }
  .badge.ok { color: var(--vscode-charts-green, #73c991); }
  .path-toggle {
    font-size: 11px;
    color: var(--muted);
    padding: 2px 6px;
    border-radius: 5px;
    border: 1px solid transparent;
    flex: none;
  }
  .path-toggle:hover, .path-toggle.active { background: var(--hover); color: var(--fg); border-color: var(--border); }

  .path-row { display: flex; align-items: center; gap: 6px; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--border); }
  .path-input {
    flex: 1;
    min-width: 0;
    font-family: var(--mono);
    font-size: 11.5px;
    padding: 4px 8px;
    border-radius: 6px;
    border: 1px solid var(--vscode-input-border, var(--border-strong));
    background: var(--input-bg);
    color: var(--vscode-input-foreground, var(--fg));
  }
  .path-input:focus { outline: none; border-color: var(--focus); }

  .key-hint { margin: 6px 0 0; font-size: 11px; color: var(--muted); }
  .key-hint a { color: var(--vscode-textLink-foreground, var(--accent)); }

  .footer { display: flex; align-items: center; gap: 8px; padding-top: 4px; flex-wrap: wrap; }
  .grow { flex: 1; }
  .hint { font-size: 11.5px; color: var(--muted); }
  .btn { display: inline-flex; align-items: center; gap: 6px; }
  .btn.primary { background: var(--accent); color: var(--on-accent); border-color: transparent; font-weight: 500; }
  .btn.primary:disabled { opacity: 0.45; }
</style>
