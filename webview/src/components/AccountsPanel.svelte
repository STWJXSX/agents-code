<script lang="ts">
  import type { ActiveProviderId } from '@shared/protocol';
  import { GEMINI_KEY_URL, PROVIDER_NAMES, PROVIDERS } from '@shared/protocol';
  import { getChat, PROVIDER_COLORS, PROVIDER_META } from '../lib/state.svelte';
  import Icon from './Icon.svelte';

  const { app, post } = getChat();

  let draftPaths = $state<Partial<Record<ActiveProviderId, string>>>({});
  let draftAutoCompact = $state('');
  let draftGeminiKey = $state('');
  let dirty = $state(false);

  $effect(() => {
    const next: Partial<Record<ActiveProviderId, string>> = {};
    for (const id of PROVIDERS) next[id] = app.config.paths[id] ?? '';
    draftPaths = next;
    draftAutoCompact = app.config.agyAutoCompact ?? '';
    draftGeminiKey = '';
    dirty = false;
  });

  const enabled = $derived(app.config.enabled);

  function toggleProvider(id: ActiveProviderId) {
    const isOn = enabled.includes(id);
    if (isOn && enabled.length <= 1) return; // keep at least one AI enabled
    const next = isOn
      ? enabled.filter((x) => x !== id)
      : PROVIDERS.filter((x) => x === id || enabled.includes(x));
    post({ type: 'save-config', config: { enabled: next, setupDone: true } });
    if (!isOn) post({ type: 'accounts-refresh' });
  }

  function savePaths() {
    const clean: Partial<Record<ActiveProviderId, string>> = {};
    for (const id of PROVIDERS) clean[id] = (draftPaths[id] ?? '').trim();
    post({
      type: 'save-config',
      config: {
        paths: clean,
        agyAutoCompact: draftAutoCompact.trim(),
        ...(draftGeminiKey.trim() ? { geminiApiKey: draftGeminiKey.trim() } : {}),
        setupDone: true,
      },
    });
    draftGeminiKey = '';
    dirty = false;
  }

  function removeGeminiKey() {
    post({ type: 'save-config', config: { geminiApiKey: '' } });
  }

  function keyLabel() {
    const c = app.config;
    if (!c.geminiApiKeySet) return 'No API key';
    return `API key ••••${c.geminiApiKeyHint ?? ''}${c.geminiApiKeySource === 'env' ? ' (from GEMINI_API_KEY)' : ''}`;
  }

  function isCommand(s?: string) {
    return !!s && /^(curl|npm|pipx|uv|brew)\b/.test(s);
  }
</script>

<div class="panel" role="dialog" aria-label="Settings">
  <div class="panel-header">
    <h2>Settings</h2>
    <button class="icon-btn" type="button" title="Detect AIs & refresh accounts" aria-label="Refresh settings" onclick={() => { post({ type: 'redetect' }); post({ type: 'accounts-refresh' }); }}>
      <Icon name="refresh" size={15} />
    </button>
    <button class="icon-btn" type="button" title="Open in VS Code Settings" aria-label="Open VS Code Settings" onclick={() => post({ type: 'open-vscode-settings' })}>
      <Icon name="settings" size={14} />
    </button>
    <button class="icon-btn" type="button" title="Close settings" aria-label="Close settings" onclick={() => (app.settingsOpen = false)}>
      <Icon name="x" size={15} />
    </button>
  </div>

  <section aria-label="AI Providers">
    <div class="sec-head">
      <h3>AI Providers &amp; Paths</h3>
      {#if dirty}
        <button type="button" class="btn primary small" onclick={savePaths}>Save</button>
      {/if}
    </div>
    <p class="sec-desc">Enable the AIs you use. Only enabled AIs appear in the selector and usage limits. Leave a path empty for auto-detection.</p>

    {#each PROVIDERS as provider (provider)}
      {@const status = app.providers.find((entry) => entry.id === provider)}
      {@const isOn = enabled.includes(provider)}
      <div class="provider-card" class:disabled={!isOn}>
        <div class="provider-top">
          <label class="toggle">
            <input
              type="checkbox"
              checked={isOn}
              disabled={isOn && enabled.length <= 1}
              aria-label="Enable {PROVIDER_NAMES[provider]}"
              onchange={() => toggleProvider(provider)}
            />
            <span class="dot" style:background={PROVIDER_COLORS[provider]}></span>
            <span class="pname">{PROVIDER_NAMES[provider]}</span>
          </label>
          <span class="badge" class:ok={status?.installed} class:warn={provider === 'gemini' && status?.loggedIn === false}>
            {#if provider === 'gemini'}
              {status?.loggedIn === false ? 'Invalid key' : status?.installed ? 'API key set' : 'No API key'}
            {:else if status?.installed}
              {status.version ? `v${status.version}` : 'Installed'}
            {:else}
              Not found
            {/if}
          </span>
          {#if provider !== 'gemini' && !status?.installed && isCommand(status?.installHint)}
            <button type="button" class="btn small" onclick={() => post({ type: 'install', provider })}>Install</button>
          {/if}
        </div>
        {#if provider === 'gemini'}
          <div class="path-row">
            <input
              type="password"
              class="path-input"
              autocomplete="off"
              spellcheck="false"
              aria-label="Gemini API key"
              placeholder={app.config.geminiApiKeySet ? `${keyLabel()} — paste a new key to replace it` : 'Paste your Gemini API key'}
              bind:value={draftGeminiKey}
              oninput={() => (dirty = true)}
              onkeydown={(e) => { if (e.key === 'Enter') savePaths(); }}
            />
            {#if app.config.geminiApiKeySource === 'settings'}
              <button type="button" class="icon-btn" title="Remove the saved API key" aria-label="Remove Gemini API key" onclick={removeGeminiKey}>
                <Icon name="trash" size={12} />
              </button>
            {/if}
          </div>
          <p class="key-hint">
            Stored securely in VS Code's secret storage. Get a free key at <a href={GEMINI_KEY_URL}>Google AI Studio</a>.
          </p>
        {:else}
        <div class="path-row">
          <input
            type="text"
            class="path-input"
            aria-label="{PROVIDER_NAMES[provider]} binary path"
            placeholder={status?.path ? `Auto: ${status.path}` : `Auto (${PROVIDER_META[provider].bin})`}
            bind:value={draftPaths[provider]}
            oninput={() => (dirty = true)}
            onkeydown={(e) => { if (e.key === 'Enter') savePaths(); }}
          />
          {#if draftPaths[provider]}
            <button
              type="button"
              class="icon-btn"
              title="Reset to auto-detect"
              aria-label="Clear {PROVIDER_NAMES[provider]} path"
              onclick={() => { draftPaths[provider] = ''; savePaths(); }}
            >
              <Icon name="x" size={12} />
            </button>
          {/if}
        </div>
        {/if}
        {#if provider === 'agy' && isOn}
          <div class="extra-row">
            <label class="extra-label" for="agy-compact">Auto-compact</label>
            <input
              id="agy-compact"
              type="text"
              class="path-input compact-input"
              placeholder="200K"
              bind:value={draftAutoCompact}
              oninput={() => (dirty = true)}
              onkeydown={(e) => { if (e.key === 'Enter') savePaths(); }}
            />
          </div>
        {/if}
      </div>
    {/each}
  </section>

  <section aria-label="Accounts">
    <div class="sec-head">
      <h3>Accounts</h3>
      <button class="icon-btn" type="button" title="Refresh accounts" aria-label="Refresh accounts" onclick={() => post({ type: 'accounts-refresh' })}>
        <Icon name="refresh" size={13} />
      </button>
    </div>
    {#each enabled as provider (provider)}
      {@const state = app.accounts.find((entry) => entry.provider === provider)}
      {@const installed = app.providers.some((entry) => entry.id === provider && entry.installed)}
      {@const account = state?.account}
      <div class="row">
        <span class="dot" style:background={PROVIDER_COLORS[provider]}></span>
        <div class="details">
          <strong>{PROVIDER_NAMES[provider]}</strong>
          <span class="status">
            {#if provider === 'gemini'}{keyLabel()}
            {:else if !installed}Not installed
            {:else if provider === 'opencode'}Managed via CLI (<code>opencode auth login</code>)
            {:else if state?.pending === 'sign-in'}Waiting for sign-in…
            {:else if state?.pending === 'sign-out'}Signing out…
            {:else if state?.pending === 'check' || !state}Checking…
            {:else if account?.signedIn}{account.email ?? 'Signed in'}
            {:else if account}Signed out
            {:else}Status unavailable{/if}
          </span>
          {#if state?.error}<span class="error" role="status">{state.error}</span>{/if}
        </div>
        {#if installed && provider !== 'opencode' && provider !== 'gemini' && (account?.signedIn ? account.signOutAvailable !== false : state?.canSignIn && (account || state.error))}
          {@const action = account?.signedIn ? 'sign-out' : 'sign-in'}
          <button type="button" class="btn" aria-label="{account?.signedIn ? 'Sign out of' : 'Sign in to'} {PROVIDER_NAMES[provider]}"
            disabled={!!state?.pending} onclick={() => post({ type: 'account-action', provider, action })}>
            {account?.signedIn ? 'Sign out' : 'Sign in'}
          </button>
        {/if}
      </div>
    {/each}
  </section>
</div>

<style>
  .panel {
    position: absolute;
    inset: 0;
    z-index: 4;
    overflow: auto;
    padding: 8px 12px 16px;
    background: var(--vscode-sideBar-background, var(--vscode-editor-background));
  }
  .panel-header { display: flex; align-items: center; gap: 4px; padding: 4px 0 8px; border-bottom: 1px solid var(--border); }
  h2 { flex: 1; margin: 0; font-size: 15px; }
  section { padding-top: 12px; }
  section + section { margin-top: 10px; border-top: 1px solid var(--border); }
  .sec-head { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
  h3 { flex: 1; margin: 0; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
  .sec-desc { margin: 0 0 10px; font-size: 11.5px; color: var(--muted); line-height: 1.4; }

  .provider-card {
    padding: 8px 0;
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .provider-card.disabled .pname { opacity: 0.65; }
  .provider-top { display: flex; align-items: center; gap: 8px; }
  .toggle { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; cursor: pointer; }
  .toggle input { margin: 0; accent-color: var(--accent); flex: none; }
  .pname { font-weight: 500; }
  .badge { font-size: 11px; color: var(--muted); white-space: nowrap; }
  .badge.ok { color: var(--vscode-charts-green, #73c991); }
  .badge.warn { color: var(--danger); }
  .key-hint { margin: 0; padding-left: 22px; font-size: 11px; color: var(--muted); line-height: 1.4; }
  .key-hint a { color: var(--vscode-textLink-foreground, var(--accent)); }

  .path-row { display: flex; align-items: center; gap: 4px; padding-left: 22px; }
  .path-input {
    flex: 1;
    min-width: 0;
    font-family: var(--mono);
    font-size: 11px;
    padding: 3px 7px;
    border-radius: 5px;
    border: 1px solid var(--vscode-input-border, var(--border-strong));
    background: var(--input-bg);
    color: var(--vscode-input-foreground, var(--fg));
  }
  .path-input:focus { outline: none; border-color: var(--focus); }
  .extra-row { display: flex; align-items: center; gap: 8px; padding-left: 22px; }
  .extra-label { font-size: 11px; color: var(--muted); white-space: nowrap; }
  .compact-input { max-width: 110px; }

  .row { display: flex; align-items: center; gap: 9px; padding: 9px 0; border-top: 1px solid var(--border); }
  .dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
  .details { display: grid; flex: 1; min-width: 0; gap: 3px; overflow-wrap: anywhere; }
  .status { color: var(--muted); font-size: 11.5px; }
  .status code { font-family: var(--mono); font-size: 10.5px; }
  .error { color: var(--danger); font-size: 11.5px; }
  .btn { flex: none; }
  .btn.small { height: 22px; padding: 0 8px; font-size: 11.5px; }
  .btn.primary { background: var(--accent); color: var(--on-accent); border-color: transparent; }
</style>
