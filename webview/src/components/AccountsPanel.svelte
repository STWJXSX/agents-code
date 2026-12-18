<script lang="ts">
  import type { ActiveProviderId } from '@shared/protocol';
  import { GEMINI_KEY_URL, PROVIDER_NAMES, PROVIDERS } from '@shared/protocol';
  import { i18n, LANGS, t } from '../lib/i18n.svelte';
  import { getChat, PROVIDER_COLORS, PROVIDER_META } from '../lib/state.svelte';
  import { ui, type UiChatWidth, type UiDensity, type UiRadius, type UiStyle } from '../lib/ui.svelte';
  import Chip from './Chip.svelte';
  import Icon from './Icon.svelte';
  import type { MenuItem } from './Menu.svelte';
  import ProviderLogo from './ProviderLogo.svelte';

  const { app, post } = getChat();

  let draftPaths = $state<Partial<Record<ActiveProviderId, string>>>({});
  let draftAutoCompact = $state('');
  let draftGeminiKey = $state('');
  let draftOpenaiBaseUrl = $state('');
  let draftOpenaiModel = $state('');
  let draftOpenaiKey = $state('');
  let dirty = $state(false);

  $effect(() => {
    const next: Partial<Record<ActiveProviderId, string>> = {};
    for (const id of PROVIDERS) next[id] = app.config.paths[id] ?? '';
    draftPaths = next;
    draftAutoCompact = app.config.agyAutoCompact ?? '';
    draftGeminiKey = '';
    draftOpenaiBaseUrl = app.config.openaiBaseUrl ?? '';
    draftOpenaiModel = app.config.openaiModel ?? '';
    draftOpenaiKey = '';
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
        openaiBaseUrl: draftOpenaiBaseUrl.trim(),
        openaiModel: draftOpenaiModel.trim(),
        ...(draftGeminiKey.trim() ? { geminiApiKey: draftGeminiKey.trim() } : {}),
        ...(draftOpenaiKey.trim() ? { openaiApiKey: draftOpenaiKey.trim() } : {}),
        setupDone: true,
      },
    });
    draftGeminiKey = '';
    draftOpenaiKey = '';
    dirty = false;
  }

  function removeGeminiKey() {
    post({ type: 'save-config', config: { geminiApiKey: '' } });
  }

  function removeOpenaiKey() {
    post({ type: 'save-config', config: { openaiApiKey: '' } });
  }

  function keyLabel() {
    const c = app.config;
    if (!c.geminiApiKeySet) return t('No API key');
    return t('API key ••••{hint}', { hint: c.geminiApiKeyHint ?? '' }) + (c.geminiApiKeySource === 'env' ? t(' (from GEMINI_API_KEY)') : '');
  }

  function openaiKeyLabel() {
    const c = app.config;
    if (!c.openaiApiKeySet) return t('No API key');
    return t('API key ••••{hint}', { hint: c.openaiApiKeyHint ?? '' }) + (c.openaiApiKeySource === 'env' ? t(' (from env)') : '');
  }

  const OPENAI_PRESETS = [
    { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
    { label: 'Groq', url: 'https://api.groq.com/openai/v1' },
    { label: 'Ollama', url: 'http://localhost:11434/v1' },
    { label: 'LM Studio', url: 'http://localhost:1234/v1' },
  ];

  function isCommand(s?: string) {
    return !!s && /^(curl|npm|pipx|uv|brew)\b/.test(s);
  }

  const detectedLangName = $derived(LANGS.find((l) => l.id === i18n.lang)?.name ?? 'English');
  const langLabel = $derived(
    i18n.pref === 'auto'
      ? t('Auto ({lang})', { lang: detectedLangName })
      : (LANGS.find((l) => l.id === i18n.pref)?.name ?? i18n.pref),
  );
  const langItems = $derived<MenuItem[]>([
    { value: 'auto', label: t('Auto ({lang})', { lang: detectedLangName }), checked: i18n.pref === 'auto' },
    ...LANGS.map((l, i) => ({ value: l.id, label: l.name, checked: i18n.pref === l.id, separatorBefore: i === 0 })),
  ]);

  const STYLES: { id: UiStyle; label: string }[] = [
    { id: 'glass', label: 'Apple Glass' },
    { id: 'frosted', label: 'Frosted' },
    { id: 'minimal', label: 'Minimal' },
    { id: 'solid', label: 'Solid' },
  ];
  const DENSITIES: { id: UiDensity; label: string }[] = [
    { id: 'compact', label: 'Compact' },
    { id: 'normal', label: 'Normal' },
    { id: 'large', label: 'Large' },
    { id: 'xl', label: 'XL' },
  ];
  const RADII: { id: UiRadius; label: string }[] = [
    { id: 'sharp', label: 'Sharp' },
    { id: 'smooth', label: 'Smooth' },
    { id: 'rounded', label: 'Rounded' },
    { id: 'pill', label: 'Pill' },
  ];
  const WIDTHS: { id: UiChatWidth; label: string }[] = [
    { id: 'narrow', label: 'Narrow' },
    { id: 'balanced', label: 'Balanced' },
    { id: 'wide', label: 'Wide' },
    { id: 'full', label: 'Full' },
  ];
  const ACCENTS = ['#d97757', '#4c8df6', '#10a37f', '#8b5cf6', '#f59e0b', '#f43f5e'];
</script>

<div class="panel" role="dialog" aria-label={t('Settings')}>
  <div class="panel-header">
    <h2>{t('Settings')}</h2>
    <button class="icon-btn" type="button" title={t('Detect AIs & refresh accounts')} aria-label={t('Refresh settings')} onclick={() => { post({ type: 'redetect' }); post({ type: 'accounts-refresh' }); }}>
      <Icon name="refresh" size={19} />
    </button>
    <button class="icon-btn" type="button" title={t('Open in VS Code Settings')} aria-label={t('Open VS Code Settings')} onclick={() => post({ type: 'open-vscode-settings' })}>
      <Icon name="settings" size={19} />
    </button>
    <button class="icon-btn" type="button" title={t('Close settings')} aria-label={t('Close settings')} onclick={() => (app.settingsOpen = false)}>
      <Icon name="x" size={20} />
    </button>
  </div>

  <section aria-label={t('Language')}>
    <div class="row lang-row">
      <div class="details">
        <strong>{t('Language')}</strong>
        <span class="status">{t('Interface language')}</span>
      </div>
      <Chip
        icon="globe"
        label={langLabel}
        placement="down"
        align="end"
        menuTitle={t('Language')}
        items={langItems}
        onselect={(v) => (i18n.pref = v)}
      />
    </div>
  </section>

  <section aria-label={t('Appearance & UI')}>
    <div class="sec-head">
      <h3>{t('Appearance & UI')}</h3>
      <button type="button" class="btn small" onclick={() => ui.reset()}>{t('Reset')}</button>
    </div>

    <div class="ui-card">
      <div class="ui-group">
        <div class="ui-label">{t('Style')}</div>
        <div class="seg">
          {#each STYLES as st (st.id)}
            <button type="button" class="seg-btn" class:on={ui.prefs.style === st.id} onclick={() => ui.applyStyle(st.id)}>{t(st.label)}</button>
          {/each}
        </div>
      </div>

      <div class="ui-group">
        <div class="ui-label">{t('UI Size')}</div>
        <div class="seg">
          {#each DENSITIES as dn (dn.id)}
            <button type="button" class="seg-btn" class:on={ui.prefs.density === dn.id} onclick={() => ui.set('density', dn.id)}>{t(dn.label)}</button>
          {/each}
        </div>
      </div>

      <div class="ui-group">
        <div class="ui-label-row">
          <span class="ui-label">{t('Text size')}</span>
          <span class="ui-val">{ui.prefs.fontSize === 0 ? t('Auto') : `${ui.prefs.fontSize} px`}</span>
        </div>
        <div class="slider-row">
          <button type="button" class="seg-btn auto-btn" class:on={ui.prefs.fontSize === 0} onclick={() => ui.set('fontSize', 0)}>{t('Auto')}</button>
          <input
            type="range"
            class="slider"
            min="11"
            max="18"
            step="1"
            aria-label={t('Text size')}
            value={ui.prefs.fontSize || 13}
            oninput={(e) => ui.set('fontSize', Number(e.currentTarget.value))}
          />
        </div>
      </div>

      <div class="ui-group">
        <div class="ui-label">{t('Corners')}</div>
        <div class="seg">
          {#each RADII as rd (rd.id)}
            <button type="button" class="seg-btn" class:on={ui.prefs.radius === rd.id} onclick={() => ui.set('radius', rd.id)}>{t(rd.label)}</button>
          {/each}
        </div>
      </div>

      <div class="ui-group">
        <div class="ui-label">{t('Chat width')}</div>
        <div class="seg">
          {#each WIDTHS as wd (wd.id)}
            <button type="button" class="seg-btn" class:on={ui.prefs.chatWidth === wd.id} onclick={() => ui.set('chatWidth', wd.id)}>{t(wd.label)}</button>
          {/each}
        </div>
      </div>

      <div class="ui-group">
        <div class="ui-label-row">
          <span class="ui-label">{t('Glass blur')}</span>
          <span class="ui-val">{ui.prefs.blur} px</span>
        </div>
        <input
          type="range"
          class="slider"
          min="0"
          max="36"
          step="2"
          aria-label={t('Glass blur')}
          value={ui.prefs.blur}
          oninput={(e) => ui.set('blur', Number(e.currentTarget.value))}
        />
      </div>

      <div class="ui-switch-row">
        <div class="details">
          <span class="ui-label">{t('Ambient glow')}</span>
          <span class="status">{t('Soft gradient behind glass surfaces')}</span>
        </div>
        <label class="toggle">
          <input
            class="sr-only"
            type="checkbox"
            checked={ui.prefs.glow}
            aria-label={t('Ambient glow')}
            onchange={(e) => ui.set('glow', e.currentTarget.checked)}
          />
          <span class="switch" class:on={ui.prefs.glow}><span class="knob"></span></span>
        </label>
      </div>

      <div class="ui-switch-row">
        <div class="details">
          <span class="ui-label">{t('File changes bar')}</span>
          <span class="status">{t('Review, undo or keep AI edits above the input')}</span>
        </div>
        <label class="toggle">
          <input
            class="sr-only"
            type="checkbox"
            checked={ui.prefs.changesBar}
            aria-label={t('File changes bar')}
            onchange={(e) => ui.set('changesBar', e.currentTarget.checked)}
          />
          <span class="switch" class:on={ui.prefs.changesBar}><span class="knob"></span></span>
        </label>
      </div>

      <div class="ui-group">
        <div class="ui-label">{t('Accent color')}</div>
        <div class="swatches">
          <button
            type="button"
            class="seg-btn auto-btn"
            class:on={!ui.prefs.accent}
            onclick={() => ui.set('accent', '')}
          >{t('Auto (AI)')}</button>
          {#each ACCENTS as hex (hex)}
            <button
              type="button"
              class="swatch"
              class:on={ui.prefs.accent.toLowerCase() === hex}
              style:background={hex}
              aria-label={hex}
              title={hex}
              onclick={() => ui.set('accent', hex)}
            ></button>
          {/each}
          <label class="color-pick" title={t('Custom color')}>
            <input
              type="color"
              aria-label={t('Custom color')}
              value={ui.prefs.accent || '#d97757'}
              oninput={(e) => ui.set('accent', e.currentTarget.value)}
            />
            <span>+</span>
          </label>
        </div>
      </div>
    </div>
  </section>

  <section aria-label={t('AI Providers')}>
    <div class="sec-head">
      <h3>{t('AI Providers & Paths')}</h3>
      {#if dirty}
        <button type="button" class="btn primary small" onclick={savePaths}>{t('Save')}</button>
      {/if}
    </div>
    <p class="sec-desc">{t('Enable the AIs you use. Only enabled AIs appear in the selector and usage limits. Leave a path empty for auto-detection.')}</p>

    {#each PROVIDERS as provider (provider)}
      {@const status = app.providers.find((entry) => entry.id === provider)}
      {@const isOn = enabled.includes(provider)}
      <div class="provider-card" class:disabled={!isOn}>
        <div class="provider-top">
          <label class="toggle">
            <input
              class="sr-only"
              type="checkbox"
              checked={isOn}
              disabled={isOn && enabled.length <= 1}
              aria-label={t('Enable {name}', { name: PROVIDER_NAMES[provider] })}
              onchange={() => toggleProvider(provider)}
            />
            <span class="switch" class:on={isOn}><span class="knob"></span></span>
            <span class="plogo"><ProviderLogo id={provider} size={20} /></span>
            <span class="pname">{PROVIDER_NAMES[provider]}</span>
          </label>
          <span class="badge" class:ok={status?.installed} class:warn={(provider === 'gemini' || provider === 'openai') && status?.loggedIn === false}>
            {#if provider === 'gemini'}
              {status?.loggedIn === false ? t('Invalid key') : status?.installed ? t('API key set') : t('No API key')}
            {:else if provider === 'openai'}
              {status?.installed ? (status.version || t('Configured')) : t('Not configured')}
            {:else if status?.installed}
              {status.version ? `v${status.version}` : t('Installed')}
            {:else}
              {t('Not found')}
            {/if}
          </span>
          {#if provider !== 'gemini' && provider !== 'openai' && !status?.installed && isCommand(status?.installHint)}
            <button type="button" class="btn small" onclick={() => post({ type: 'install', provider })}>{t('Install')}</button>
          {/if}
        </div>
        {#if provider === 'gemini'}
          <div class="path-row">
            <input
              type="password"
              class="path-input"
              autocomplete="off"
              spellcheck="false"
              aria-label={t('Gemini API key')}
              placeholder={app.config.geminiApiKeySet ? t('{label} — paste a new key to replace it', { label: keyLabel() }) : t('Paste your Gemini API key')}
              bind:value={draftGeminiKey}
              oninput={() => (dirty = true)}
              onkeydown={(e) => { if (e.key === 'Enter') savePaths(); }}
            />
            {#if app.config.geminiApiKeySource === 'settings'}
              <button type="button" class="icon-btn" title={t('Remove the saved API key')} aria-label={t('Remove Gemini API key')} onclick={removeGeminiKey}>
                <Icon name="trash" size={17} />
              </button>
            {/if}
          </div>
          <p class="key-hint">
            {t("Stored securely in VS Code's secret storage. Get a free key at ")}<a href={GEMINI_KEY_URL}>Google AI Studio</a>.
          </p>
        {:else if provider === 'openai'}
          <div class="presets">
            {#each OPENAI_PRESETS as pr (pr.label)}
              <button
                type="button"
                class="preset-pill"
                class:on={draftOpenaiBaseUrl.trim().replace(/\/+$/, '') === pr.url}
                onclick={() => { draftOpenaiBaseUrl = pr.url; dirty = true; }}
              >{pr.label}</button>
            {/each}
          </div>
          <div class="path-row">
            <input
              type="text"
              class="path-input"
              spellcheck="false"
              aria-label={t('Base URL')}
              placeholder="https://openrouter.ai/api/v1"
              bind:value={draftOpenaiBaseUrl}
              oninput={() => (dirty = true)}
              onkeydown={(e) => { if (e.key === 'Enter') savePaths(); }}
            />
          </div>
          <div class="path-row">
            <input
              type="password"
              class="path-input"
              autocomplete="off"
              spellcheck="false"
              aria-label={t('API key')}
              placeholder={app.config.openaiApiKeySet ? t('{label} — paste a new key to replace it', { label: openaiKeyLabel() }) : t('API key (optional for Ollama / LM Studio)')}
              bind:value={draftOpenaiKey}
              oninput={() => (dirty = true)}
              onkeydown={(e) => { if (e.key === 'Enter') savePaths(); }}
            />
            {#if app.config.openaiApiKeySource === 'settings'}
              <button type="button" class="icon-btn" title={t('Remove the saved API key')} aria-label={t('Remove API key')} onclick={removeOpenaiKey}>
                <Icon name="trash" size={17} />
              </button>
            {/if}
          </div>
          <div class="path-row">
            <input
              type="text"
              class="path-input"
              spellcheck="false"
              aria-label={t('Default model (optional)')}
              placeholder={t('Default model ID (optional, e.g. deepseek/deepseek-r1:free)')}
              bind:value={draftOpenaiModel}
              oninput={() => (dirty = true)}
              onkeydown={(e) => { if (e.key === 'Enter') savePaths(); }}
            />
          </div>
          <p class="key-hint">
            {t('Works with any OpenAI-compatible API: OpenRouter, Groq, Cerebras, DeepSeek, Ollama or LM Studio.')}
          </p>
        {:else}
        <div class="path-row">
          <input
            type="text"
            class="path-input"
            aria-label={t('{name} binary path', { name: PROVIDER_NAMES[provider] })}
            placeholder={status?.path ? t('Auto: {path}', { path: status.path }) : t('Auto ({bin})', { bin: PROVIDER_META[provider].bin })}
            bind:value={draftPaths[provider]}
            oninput={() => (dirty = true)}
            onkeydown={(e) => { if (e.key === 'Enter') savePaths(); }}
          />
          {#if draftPaths[provider]}
            <button
              type="button"
              class="icon-btn"
              title={t('Reset to auto-detect')}
              aria-label={t('Clear {name} path', { name: PROVIDER_NAMES[provider] })}
              onclick={() => { draftPaths[provider] = ''; savePaths(); }}
            >
              <Icon name="x" size={16} />
            </button>
          {/if}
        </div>
        {/if}
        {#if provider === 'agy' && isOn}
          <div class="extra-row">
            <label class="extra-label" for="agy-compact">{t('Auto-compact')}</label>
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

  <section aria-label={t('Accounts')}>
    <div class="sec-head">
      <h3>{t('Accounts')}</h3>
      <button class="icon-btn" type="button" title={t('Refresh accounts')} aria-label={t('Refresh accounts')} onclick={() => post({ type: 'accounts-refresh' })}>
        <Icon name="refresh" size={17} />
      </button>
    </div>
    {#each enabled as provider (provider)}
      {@const state = app.accounts.find((entry) => entry.provider === provider)}
      {@const installed = app.providers.some((entry) => entry.id === provider && entry.installed)}
      {@const account = state?.account}
      <div class="row">
        <span class="plogo"><ProviderLogo id={provider} size={20} /></span>
        <div class="details">
          <strong>{PROVIDER_NAMES[provider]}</strong>
          <span class="status">
            {#if provider === 'gemini'}{keyLabel()}
            {:else if provider === 'openai'}{app.config.openaiBaseUrl || t('Not configured')}
            {:else if !installed}{t('Not installed')}
            {:else if provider === 'geminicli'}{t('Managed via CLI (')}<code>gemini</code>)
            {:else if provider === 'qwen'}{t('Managed via CLI (')}<code>qwen</code>)
            {:else if provider === 'opencode'}{t('Managed via CLI (')}<code>opencode auth login</code>)
            {:else if state?.pending === 'sign-in'}{t('Waiting for sign-in…')}
            {:else if state?.pending === 'sign-out'}{t('Signing out…')}
            {:else if state?.pending === 'check' || !state}{t('Checking…')}
            {:else if account?.signedIn}{account.email ?? t('Signed in')}
            {:else if account}{t('Signed out')}
            {:else}{t('Status unavailable')}{/if}
          </span>
          {#if state?.error}<span class="error" role="status">{state.error}</span>{/if}
        </div>
        {#if installed && provider !== 'opencode' && provider !== 'gemini' && (account?.signedIn ? account.signOutAvailable !== false : state?.canSignIn && (account || state.error))}
          {@const action = account?.signedIn ? 'sign-out' : 'sign-in'}
          <button type="button" class="btn" aria-label={account?.signedIn ? t('Sign out of {name}', { name: PROVIDER_NAMES[provider] }) : t('Sign in to {name}', { name: PROVIDER_NAMES[provider] })}
            disabled={!!state?.pending} onclick={() => post({ type: 'account-action', provider, action })}>
            {account?.signedIn ? t('Sign out') : t('Sign in')}
          </button>
        {/if}
      </div>
    {/each}
  </section>
</div>

<style>
  .panel {
    position: absolute; inset: 0; z-index: 4; overflow: auto;
    padding: 0 14px 20px;
    background:
      radial-gradient(520px 320px at 100% -5%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 70%),
      var(--vscode-sideBar-background, var(--vscode-editor-background));
  }
  .panel-header {
    position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: 4px;
    margin: 0 -14px; padding: 12px 14px;
    background: var(--glass-strong); backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur);
    border-bottom: 1px solid var(--glass-border);
  }
  h2 { flex: 1; margin: 0; font-size: 18px; font-weight: 650; letter-spacing: -0.01em; }
  section { padding-top: 18px; }
  .sec-head { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
  h3 { flex: 1; margin: 0; font-size: 11.5px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); display: flex; align-items: center; justify-content: space-between; }
  .sec-desc { margin: 0 0 12px; font-size: 12px; color: var(--muted); line-height: 1.45; }

  .provider-card {
    margin-bottom: 10px; padding: 12px 14px;
    display: flex; flex-direction: column; gap: 10px;
    border-radius: 16px; border: 1px solid var(--glass-border);
    background: var(--glass); backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur);
    box-shadow: 0 1px 0 var(--glass-hi) inset;
    transition: border-color 0.2s, background 0.2s;
  }
  .provider-card:hover { border-color: var(--border-strong); }
  .provider-card.disabled .pname, .provider-card.disabled .plogo { opacity: 0.5; }
  .provider-top { display: flex; align-items: center; gap: 10px; }
  .toggle { display: contents; cursor: pointer; }
  .pname { flex: 1; min-width: 0; }
  .plogo { display: inline-grid; place-items: center; flex: none; transition: opacity 0.2s; }
  .pname { font-weight: 600; font-size: 14px; transition: opacity 0.2s; }

  /* Interruptor estilo Discord */
  .switch {
    order: 3; flex: none; cursor: pointer; position: relative;
    width: 44px; height: 26px; border-radius: 13px;
    background: color-mix(in srgb, var(--fg) 24%, transparent);
    transition: background 0.2s;
  }
  .knob {
    position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%;
    background: #fff; box-shadow: 0 2px 5px rgb(0 0 0 / 0.35);
    transition: transform 0.22s var(--ease), width 0.15s;
  }
  .switch.on { background: #23a55a; }
  .switch.on .knob { transform: translateX(18px); }
  .toggle:active .knob { width: 24px; }
  .toggle:active .switch.on .knob { transform: translateX(14px); }
  .toggle:has(input:focus-visible) .switch { outline: 2px solid var(--focus); outline-offset: 2px; }
  .toggle:has(input:disabled) { cursor: not-allowed; }
  .toggle:has(input:disabled) .switch { opacity: 0.5; }
  .badge { order: 1; font-size: 11.5px; font-weight: 500; color: var(--muted); white-space: nowrap; padding: 3px 9px; border-radius: 999px; background: var(--surface-2); }
  .badge.ok { color: #3fb768; background: color-mix(in srgb, #23a55a 16%, transparent); }
  .badge.warn { color: var(--danger); background: color-mix(in srgb, var(--danger) 14%, transparent); }
  .provider-top > .btn { order: 2; }
  .key-hint { margin: 0; font-size: 11.5px; color: var(--muted); line-height: 1.4; }
  .key-hint a { color: var(--vscode-textLink-foreground, var(--accent)); }
  .presets { display: flex; flex-wrap: wrap; gap: 6px; }
  .preset-pill {
    height: 26px; padding: 0 10px; border-radius: 999px; font-size: 11.5px; font-weight: 500;
    border: 1px solid var(--glass-border); background: var(--surface); color: var(--muted);
    transition: all 0.14s;
  }
  .preset-pill:hover { color: var(--fg); background: var(--hover); }
  .preset-pill.on { color: var(--fg); border-color: var(--accent); background: color-mix(in srgb, var(--accent) 16%, transparent); }

  .path-row { display: flex; align-items: center; gap: 6px; }
  .path-input {
    flex: 1; min-width: 0; height: 36px;
    font-family: var(--mono); font-size: 11.5px; padding: 0 12px; border-radius: 10px;
    border: 1px solid var(--glass-border); background: color-mix(in srgb, #000 22%, transparent);
    color: var(--vscode-input-foreground, var(--fg));
    transition: border-color 0.15s, box-shadow 0.15s;
  }
  .path-input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent); }
  .extra-row { display: flex; align-items: center; gap: 10px; }
  .extra-label { font-size: 12px; color: var(--muted); white-space: nowrap; }
  .compact-input { max-width: 120px; }

  .row { display: flex; align-items: center; gap: 12px; padding: 12px 14px; margin-bottom: 8px; border-radius: var(--radius-card, 16px); border: 1px solid var(--glass-border); background: var(--glass); }
  .lang-row { margin-bottom: 0; }
  .ui-card {
    padding: 14px; border-radius: var(--radius-card, 16px);
    border: 1px solid var(--glass-border); background: var(--glass);
    backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur);
    box-shadow: 0 1px 0 var(--glass-hi) inset;
    display: flex; flex-direction: column; gap: 14px;
  }
  .ui-group { display: flex; flex-direction: column; gap: 7px; }
  .ui-label-row { display: flex; align-items: center; justify-content: space-between; }
  .ui-label { font-size: 12.5px; font-weight: 550; color: var(--fg); }
  .ui-val { font-size: 11.5px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .seg { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; }
  .seg-btn {
    height: 30px; padding: 0 8px; border-radius: 9px; font-size: 11.5px; font-weight: 500;
    border: 1px solid var(--glass-border); background: var(--surface-2); color: var(--muted);
    transition: all 0.15s; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .seg-btn:hover { color: var(--fg); border-color: var(--border-strong); }
  .seg-btn.on {
    color: var(--fg);
    border-color: color-mix(in srgb, var(--accent) 60%, var(--glass-border));
    background: color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .auto-btn { flex: none; padding: 0 10px; }
  .slider-row { display: flex; align-items: center; gap: 10px; }
  .slider {
    flex: 1; min-width: 0; height: 5px; border-radius: 999px;
    accent-color: var(--accent); cursor: pointer;
  }
  .ui-switch-row { display: flex; align-items: center; gap: 12px; }
  .swatches { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .swatch {
    width: 24px; height: 24px; border-radius: 50%;
    border: 2px solid transparent;
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.35);
    transition: transform 0.12s, border-color 0.12s;
  }
  .swatch:hover { transform: scale(1.1); }
  .swatch.on { border-color: #fff; box-shadow: 0 0 0 2px var(--accent); }
  .color-pick {
    position: relative; width: 24px; height: 24px; border-radius: 50%;
    border: 1px dashed var(--border-strong); background: var(--surface-2);
    display: grid; place-items: center; cursor: pointer; font-size: 13px; color: var(--muted);
  }
  .color-pick:hover { color: var(--fg); border-color: var(--fg); }
  .color-pick input { position: absolute; inset: 0; opacity: 0; cursor: pointer; width: 100%; height: 100%; }
  .details { display: grid; flex: 1; min-width: 0; gap: 3px; overflow-wrap: anywhere; }
  .details strong { font-size: 14px; }
  .status { color: var(--muted); font-size: 12px; }
  .status code { font-family: var(--mono); font-size: 11px; }
  .error { color: var(--danger); font-size: 12px; }
  .btn { flex: none; }
  .btn.small { height: 30px; padding: 0 14px; font-size: 12.5px; }
  .btn.primary { background: linear-gradient(160deg, color-mix(in srgb, var(--accent) 80%, #fff), var(--accent)); color: var(--on-accent); border-color: transparent; box-shadow: 0 1px 0 var(--glass-hi) inset, 0 4px 14px color-mix(in srgb, var(--accent) 40%, transparent); }
</style>
