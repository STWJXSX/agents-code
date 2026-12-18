<script lang="ts">
  import type { ActiveProviderId, SkillInfo } from '@shared/protocol';
  import { PROVIDER_NAMES } from '@shared/protocol';
  import { onMount } from 'svelte';
  import { t } from '../lib/i18n.svelte';
  import { CAVEMAN_MODES, cavemanContent, parseCavemanMode, SKILL_CATALOG, type CatalogSkill, type CavemanMode } from '../lib/skillCatalog';
  import { getChat } from '../lib/state.svelte';
  import Icon from './Icon.svelte';
  import ProviderLogo from './ProviderLogo.svelte';

  const { app, post } = getChat();

  let editing = $state<{
    id?: string;
    name: string;
    description: string;
    content: string;
    providers: ActiveProviderId[];
  } | null>(null);

  let confirmDelete = $state<string | null>(null);
  let query = $state('');

  onMount(() => {
    post({ type: 'skills-list' });
  });

  const enabledProviders = $derived(app.config.enabled);

  const filteredInstalled = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!q) return app.skills;
    return app.skills.filter(
      (s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q) || s.id.toLowerCase().includes(q),
    );
  });

  const filteredCatalog = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SKILL_CATALOG;
    return SKILL_CATALOG.filter(
      (s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q) || s.id.toLowerCase().includes(q),
    );
  });

  function catalogMeta(id: string): CatalogSkill | undefined {
    return SKILL_CATALOG.find((c) => c.id === id);
  }

  function isInstalled(id: string): SkillInfo | undefined {
    return app.skills.find((s) => s.id === id);
  }

  function openNew() {
    editing = {
      name: '',
      description: '',
      content: '',
      providers: [...enabledProviders],
    };
  }

  function openEdit(s: SkillInfo) {
    editing = {
      id: s.id,
      name: s.name,
      description: s.description,
      content: s.content,
      providers: [...s.providers],
    };
  }

  function toggleEditProvider(p: ActiveProviderId) {
    if (!editing) return;
    if (editing.providers.includes(p)) {
      editing.providers = editing.providers.filter((x) => x !== p);
    } else {
      editing.providers = [...editing.providers, p];
    }
  }

  function saveEdit() {
    if (!editing || !editing.name.trim()) return;
    post({
      type: 'skill-save',
      ...(editing.id ? { id: editing.id } : {}),
      name: editing.name.trim(),
      description: editing.description.trim(),
      content: editing.content.trim(),
      providers: [...editing.providers],
    });
    editing = null;
  }

  function installCatalog(c: CatalogSkill) {
    post({
      type: 'skill-save',
      id: c.id,
      name: c.name,
      description: c.description,
      content: c.content,
      providers: [...enabledProviders],
      catalogId: c.id,
    });
  }

  function toggleProvider(skill: SkillInfo, provider: ActiveProviderId) {
    const enabled = !skill.providers.includes(provider);
    post({ type: 'skill-toggle', id: skill.id, provider, enabled });
  }

  function setCavemanMode(skill: SkillInfo, mode: CavemanMode) {
    post({
      type: 'skill-save',
      id: skill.id,
      name: skill.name,
      description: skill.description,
      content: cavemanContent(mode),
      providers: [...skill.providers],
    });
  }
</script>

<div class="panel" role="dialog" aria-label={t('Skills')}>
  <div class="panel-header">
    <h2>{t('Skills')}</h2>
    <button type="button" class="btn small primary" onclick={openNew}>
      <Icon name="plus" size={14} />
      {t('New skill')}
    </button>
    <button class="icon-btn" type="button" title={t('Refresh skills')} aria-label={t('Refresh skills')} onclick={() => post({ type: 'skills-list' })}>
      <Icon name="refresh" size={19} />
    </button>
    <button class="icon-btn" type="button" title={t('Close skills')} aria-label={t('Close skills')} onclick={() => (app.skillsOpen = false)}>
      <Icon name="x" size={20} />
    </button>
  </div>

  <div class="search-wrap">
    <label class="search">
      <Icon name="search" size={16} />
      <input
        type="text"
        bind:value={query}
        placeholder={t('Search skills…')}
        autocomplete="off"
        spellcheck="false"
        aria-label={t('Search skills')}
      />
      {#if query}
        <button type="button" class="clear" aria-label={t('Clear search')} onclick={() => (query = '')}>
          <Icon name="x" size={13} />
        </button>
      {/if}
    </label>
  </div>

  {#if editing}
    <section class="editor-card" aria-label={editing.id ? t('Edit skill') : t('New skill')}>
      <div class="sec-head">
        <h3>{editing.id ? t('Edit skill') : t('New skill')}</h3>
      </div>
      <div class="form">
        <input
          type="text"
          class="field"
          placeholder={t('Skill name (e.g. code-style)')}
          aria-label={t('Skill name')}
          bind:value={editing.name}
          disabled={!!editing.id}
        />
        <input
          type="text"
          class="field"
          placeholder={t('Short description (when should the AI use it?)')}
          aria-label={t('Skill description')}
          bind:value={editing.description}
        />
        <textarea
          class="field area"
          rows="6"
          placeholder={t('SKILL.md instructions…')}
          aria-label={t('Skill instructions')}
          bind:value={editing.content}
        ></textarea>
        <div class="ai-label">{t('Enabled for AIs')}</div>
        <div class="ai-pills">
          {#each enabledProviders as p (p)}
            {@const on = editing.providers.includes(p)}
            <button
              type="button"
              class="ai-pill"
              class:on
              aria-pressed={on}
              onclick={() => toggleEditProvider(p)}
            >
              <ProviderLogo id={p} size={14} />
              <span>{PROVIDER_NAMES[p]}</span>
            </button>
          {/each}
        </div>
        <div class="form-actions">
          <button type="button" class="btn" onclick={() => (editing = null)}>{t('Cancel')}</button>
          <button type="button" class="btn primary" disabled={!editing.name.trim()} onclick={saveEdit}>{t('Save')}</button>
        </div>
      </div>
    </section>
  {/if}

  <section aria-label={t('Installed skills')}>
    <div class="sec-head">
      <h3>{t('Installed skills')}</h3>
      <span class="count">{filteredInstalled.length}</span>
    </div>
    {#if !filteredInstalled.length}
      <div class="empty">
        {query ? t('No skills match your search.') : t('No custom skills installed yet. Install one from Popular skills below or create your own.')}
      </div>
    {:else}
      {#each filteredInstalled as skill (skill.id)}
        {@const meta = catalogMeta(skill.id)}
        <div class="card">
          <div class="card-top">
            <span class="slogo" style:--scolor={meta?.color ?? 'var(--accent)'}>
              {#if meta?.logoKind === 'claude'}
                <ProviderLogo id="claude" size={18} />
              {:else if meta?.svgPath}
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d={meta.svgPath} />
                </svg>
              {:else}
                <Icon name="sparkles" size={17} />
              {/if}
            </span>
            <div class="sinfo">
              <div class="sname-row">
                <span class="sname">{skill.name}</span>
                {#if meta}<span class="stag">{t(meta.tag)}</span>{/if}
              </div>
              {#if skill.description}
                <div class="sdesc">{skill.description}</div>
              {/if}
            </div>
            <div class="card-actions">
              {#if confirmDelete === skill.id}
                <button type="button" class="btn small danger" onclick={() => { post({ type: 'skill-delete', id: skill.id }); confirmDelete = null; }}>{t('Delete')}</button>
                <button type="button" class="btn small" onclick={() => (confirmDelete = null)}>{t('No')}</button>
              {:else}
                <button type="button" class="icon-btn" title={t('Edit skill')} aria-label={t('Edit skill')} onclick={() => openEdit(skill)}>
                  <Icon name="pencil" size={15} />
                </button>
                <button type="button" class="icon-btn" title={t('Delete skill')} aria-label={t('Delete skill')} onclick={() => (confirmDelete = skill.id)}>
                  <Icon name="trash" size={15} />
                </button>
              {/if}
            </div>
          </div>

          <div class="ai-pills">
            {#each enabledProviders as p (p)}
              {@const on = skill.providers.includes(p)}
              <button
                type="button"
                class="ai-pill"
                class:on
                aria-pressed={on}
                title={on ? t('Disable for {name}', { name: PROVIDER_NAMES[p] }) : t('Enable for {name}', { name: PROVIDER_NAMES[p] })}
                onclick={() => toggleProvider(skill, p)}
              >
                <ProviderLogo id={p} size={14} />
                <span>{PROVIDER_NAMES[p]}</span>
              </button>
            {/each}
          </div>

          {#if skill.id === 'caveman'}
            {@const currentMode = parseCavemanMode(skill.content)}
            <div class="mode-row">
              <span class="mode-label">{t('Mode')}</span>
              <div class="mode-pills">
                {#each CAVEMAN_MODES as m (m.id)}
                  <button
                    type="button"
                    class="mode-pill"
                    class:on={currentMode === m.id}
                    title={t(m.hint)}
                    aria-pressed={currentMode === m.id}
                    onclick={() => setCavemanMode(skill, m.id)}
                  >
                    {t(m.label)}
                  </button>
                {/each}
              </div>
            </div>
          {/if}
        </div>
      {/each}
    {/if}
  </section>

  <section aria-label={t('Popular skills')}>
    <div class="sec-head">
      <h3>{t('Popular skills')}</h3>
    </div>
    <p class="sec-desc">{t('One-click install into your enabled AIs. Toggle per AI anytime.')}</p>

    {#each filteredCatalog as item (item.id)}
      {@const installed = isInstalled(item.id)}
      <div class="card catalog-card">
        <div class="card-top">
          <span class="slogo" style:--scolor={item.color}>
            {#if item.logoKind === 'claude'}
              <ProviderLogo id="claude" size={18} />
            {:else if item.svgPath}
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d={item.svgPath} />
              </svg>
            {:else}
              <Icon name="sparkles" size={17} />
            {/if}
          </span>
          <div class="sinfo">
            <div class="sname-row">
              <span class="sname">{item.name}</span>
              <span class="stag">{t(item.tag)}</span>
            </div>
            <div class="sdesc">{t(item.description)}</div>
          </div>
          {#if installed}
            <span class="badge ok">
              <Icon name="check" size={12} />
              {t('Installed')}
            </span>
          {:else}
            <button type="button" class="btn small install-btn" onclick={() => installCatalog(item)}>
              <Icon name="download" size={13} />
              {t('Install')}
            </button>
          {/if}
        </div>
      </div>
    {/each}
  </section>
</div>

<style>
  .panel {
    position: absolute; inset: 0; z-index: 10; overflow: auto;
    padding: 0 14px 24px;
    background:
      radial-gradient(520px 320px at 100% -5%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 70%),
      var(--vscode-sideBar-background, var(--vscode-editor-background));
    animation: appear 0.14s var(--ease);
  }
  .panel-header {
    position: sticky; top: 0; z-index: 3; display: flex; align-items: center; gap: 6px;
    margin: 0 -14px; padding: 12px 14px;
    background: var(--glass-strong); backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur);
    border-bottom: 1px solid var(--glass-border);
  }
  h2 { flex: 1; margin: 0; font-size: 18px; font-weight: 650; letter-spacing: -0.01em; }
  .search-wrap { padding-top: 12px; }
  .search {
    display: flex; align-items: center; gap: 9px;
    padding: 0 12px; height: 40px; border-radius: 14px;
    border: 1px solid var(--glass-border);
    background: color-mix(in srgb, var(--fg) 7%, transparent);
    color: var(--muted); cursor: text;
    transition: border-color 0.2s, background 0.2s, box-shadow 0.2s, color 0.2s;
  }
  .search:focus-within {
    color: var(--fg);
    border-color: color-mix(in srgb, var(--fg) 38%, transparent);
    background: color-mix(in srgb, var(--fg) 10%, transparent);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--fg) 8%, transparent);
  }
  .search input {
    flex: 1; min-width: 0; height: 100%; border: 0; background: transparent;
    font-size: var(--fs); color: var(--vscode-input-foreground, var(--fg));
  }
  .search input, .search input:focus, .search input:focus-visible { outline: none !important; box-shadow: none; }
  .search input::placeholder { color: var(--muted); }
  .clear { color: var(--muted); display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--surface-2); }
  .clear:hover { background: var(--hover); color: var(--fg); }

  section { padding-top: 16px; }
  .sec-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
  h3 { flex: 1; margin: 0; font-size: 11.5px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
  .count { font-size: 11px; color: var(--muted); padding: 1px 8px; border-radius: 999px; background: var(--surface-2); }
  .sec-desc { margin: -2px 0 10px; font-size: 12px; color: var(--muted); line-height: 1.4; }
  .empty { font-size: 12.5px; color: var(--muted); padding: 14px; border-radius: 14px; border: 1px dashed var(--glass-border); text-align: center; }

  .card {
    margin-bottom: 10px; padding: 12px 14px;
    display: flex; flex-direction: column; gap: 10px;
    border-radius: 16px; border: 1px solid var(--glass-border);
    background: var(--glass); backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur);
    box-shadow: 0 1px 0 var(--glass-hi) inset;
    transition: border-color 0.18s, background 0.18s;
  }
  .card:hover { border-color: var(--border-strong); }
  .card-top { display: flex; align-items: flex-start; gap: 10px; }
  .slogo {
    display: grid; place-items: center; width: 34px; height: 34px; border-radius: 10px; flex: none;
    background: color-mix(in srgb, var(--scolor) 16%, transparent);
    color: var(--scolor);
  }
  .sinfo { flex: 1; min-width: 0; }
  .sname-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .sname { font-weight: 600; font-size: 13.5px; }
  .stag {
    font-size: 10.5px; font-weight: 500; padding: 1px 7px; border-radius: 999px;
    background: var(--surface-2); color: var(--muted);
  }
  .sdesc { font-size: 12px; color: var(--muted); line-height: 1.4; margin-top: 2px; }
  .card-actions { display: flex; align-items: center; gap: 4px; flex: none; }
  .card-actions .icon-btn { width: 30px; height: 30px; border-radius: 9px; }

  .ai-pills { display: flex; flex-wrap: wrap; gap: 6px; }
  .ai-pill {
    display: inline-flex; align-items: center; gap: 6px;
    height: 28px; padding: 0 10px; border-radius: 999px;
    font-size: 11.5px; font-weight: 500;
    border: 1px solid var(--glass-border);
    background: var(--surface-2); color: var(--muted);
    opacity: 0.65;
    transition: all 0.15s;
  }
  .ai-pill:hover { opacity: 1; border-color: var(--border-strong); color: var(--fg); }
  .ai-pill.on {
    opacity: 1;
    color: var(--fg);
    border-color: color-mix(in srgb, #23a55a 55%, var(--glass-border));
    background: color-mix(in srgb, #23a55a 14%, transparent);
  }

  .badge {
    display: inline-flex; align-items: center; gap: 4px; flex: none;
    font-size: 11.5px; font-weight: 500; padding: 4px 10px; border-radius: 999px;
    background: var(--surface-2); color: var(--muted);
  }
  .badge.ok { color: #3fb768; background: color-mix(in srgb, #23a55a 16%, transparent); }

  .editor-card {
    margin-top: 12px; padding: 14px;
    border-radius: 16px; border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--glass-border));
    background: var(--glass-strong); backdrop-filter: var(--blur);
  }
  .form { display: flex; flex-direction: column; gap: 9px; }
  .field {
    width: 100%; padding: 8px 11px; border-radius: 10px;
    border: 1px solid var(--glass-border); background: color-mix(in srgb, #000 22%, transparent);
    color: var(--vscode-input-foreground, var(--fg)); font-size: 12.5px;
  }
  .field:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent); }
  .area { font-family: var(--mono); font-size: 12px; resize: vertical; line-height: 1.45; }
  .ai-label { font-size: 11.5px; color: var(--muted); margin-top: 2px; }
  .form-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }

  .btn.small { display: inline-flex; align-items: center; gap: 5px; height: 30px; padding: 0 12px; font-size: 12px; border-radius: 999px; }
  .install-btn {
    background: var(--surface-2);
    border: 1px solid var(--glass-border);
    color: var(--fg);
  }
  .install-btn:hover { background: var(--hover); border-color: var(--border-strong); }
  .mode-row {
    display: flex; align-items: center; gap: 8px; padding-top: 4px;
    border-top: 1px solid var(--glass-border);
  }
  .mode-label { font-size: 11.5px; color: var(--muted); font-weight: 500; }
  .mode-pills { display: flex; gap: 5px; }
  .mode-pill {
    height: 25px; padding: 0 10px; border-radius: 999px; font-size: 11.5px; font-weight: 500;
    border: 1px solid var(--glass-border); background: var(--surface-2); color: var(--muted);
    transition: all 0.15s;
  }
  .mode-pill:hover { color: var(--fg); border-color: var(--border-strong); }
  .mode-pill.on {
    color: #f59e0b;
    border-color: color-mix(in srgb, #f59e0b 55%, var(--glass-border));
    background: color-mix(in srgb, #f59e0b 14%, transparent);
  }
  .btn.primary { background: linear-gradient(160deg, color-mix(in srgb, var(--accent) 80%, #fff), var(--accent)); color: var(--on-accent); border-color: transparent; box-shadow: 0 1px 0 var(--glass-hi) inset, 0 4px 12px color-mix(in srgb, var(--accent) 35%, transparent); }
  .btn.danger { background: color-mix(in srgb, var(--danger) 20%, transparent); color: var(--danger); border-color: color-mix(in srgb, var(--danger) 40%, transparent); }
</style>
