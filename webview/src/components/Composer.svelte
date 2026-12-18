<script lang="ts">
  import type { ImageAttachment, ModeKind, ProviderId } from '@shared/protocol';
  import { effortLabel, PROVIDER_NAMES } from '@shared/protocol';
  import { onMount, tick, untrack } from 'svelte';
  import { t } from '../lib/i18n.svelte';
  import { getChat } from '../lib/state.svelte';
  import { ui } from '../lib/ui.svelte';
  import Chip from './Chip.svelte';
  import ContextRing from './ContextRing.svelte';
  import Icon from './Icon.svelte';
  import type { MenuItem } from './Menu.svelte';
  import Queue from './Queue.svelte';

  const { app, getLocal, post, setLocal } = getChat();

  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

  let text = $state(getLocal('draft', ''));
  let images = $state<ImageAttachment[]>([]);
  let ta: HTMLTextAreaElement;
  let fileInput: HTMLInputElement;
  let width = $state(400);
  let dragging = $state(false);
  let now = $state(Date.now());

  // ─────────── Autocompletado: `/` comandos de la IA, `@` archivos del proyecto ───────────
  let caret = $state(0);
  let sel = $state(0);
  let dismissed = $state('');
  let listEl = $state<HTMLDivElement>();
  type Suggest = { kind: 'cmd' | 'file'; start: number; query: string };
  const suggest = $derived.by<Suggest | null>(() => {
    const before = text.slice(0, caret);
    const c = /^\/([\w:.-]*)$/.exec(before);
    if (c && app.commands.length) return { kind: 'cmd', start: 0, query: c[1] };
    const f = /(?:^|\s)@([^\s@"]*)$/.exec(before);
    if (f) return { kind: 'file', start: before.length - f[1].length - 1, query: f[1] };
    return null;
  });
  const suggestKey = $derived(suggest ? `${suggest.kind}:${suggest.start}` : '');
  const options = $derived.by<{ value: string; label: string; hint?: string; extra?: string }[]>(() => {
    if (!suggest) return [];
    if (suggest.kind === 'cmd') {
      const q = suggest.query.toLowerCase();
      return app.commands
        .filter((c) => c.name.toLowerCase().includes(q))
        .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
        .slice(0, 60)
        .map((c) => ({ value: c.name, label: `/${c.name}`, hint: c.description, extra: c.hint }));
    }
    return app.files.map((f) => {
      const i = f.lastIndexOf('/');
      return { value: f, label: f.slice(i + 1), hint: i > 0 ? f.slice(0, i) : '' };
    });
  });
  const suggesting = $derived(!!suggest && suggestKey !== dismissed && options.length > 0);

  let fileTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    if (!suggest || suggest.kind !== 'file' || suggestKey === dismissed) return;
    const q = suggest.query;
    clearTimeout(fileTimer);
    fileTimer = setTimeout(() => {
      app.filesRequest++;
      post({ type: 'file-search', query: q, requestId: app.filesRequest });
    }, 110);
  });
  $effect(() => {
    void suggestKey;
    void suggest?.query;
    sel = 0;
  });
  $effect(() => {
    listEl?.querySelector<HTMLElement>(`[data-i="${sel}"]`)?.scrollIntoView?.({ block: 'nearest' });
  });

  function syncCaret() {
    if (ta) caret = ta.selectionStart ?? text.length;
  }

  function accept(i: number) {
    // Copia: al cambiar `text`, `suggest` se recalcula (y deja de existir).
    const sg = suggest;
    const o = options[i];
    if (!o || !sg) return;
    const insert = sg.kind === 'cmd' ? `/${o.value} ` : `@${/\s/.test(o.value) ? `"${o.value}"` : o.value} `;
    text = text.slice(0, sg.start) + insert + text.slice(caret);
    const pos = sg.start + insert.length;
    caret = pos;
    setLocal('draft', text);
    queueMicrotask(() => {
      ta.focus();
      ta.setSelectionRange(pos, pos);
      autosize();
    });
  }

  // Cuando no caben los chips se contraen por fases, nunca en dos líneas:
  // 1 permisos · 2 esfuerzo/thinking/subagentes · 3 IA · 4 modelo (recortado)
  let chipsEl = $state<HTMLDivElement>();
  let stage = $state(0);
  async function fit() {
    stage = 0;
    await tick();
    while (chipsEl && stage < 4 && chipsEl.scrollWidth > chipsEl.clientWidth + 1) {
      stage++;
      await tick();
    }
  }
  $effect(() => {
    void [width, s.provider, s.model, s.speed, s.ultracode, s.effort, s.mode, app.capabilities, app.models, ui.prefs.density, ui.prefs.fontSize];
    untrack(() => void fit());
  });
  const caps = $derived(app.capabilities);
  const s = $derived(app.settings);
  const canSend = $derived(!!text.trim() || images.length > 0);

  onMount(() => {
    autosize();
    ta.focus();
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });

  $effect(() => {
    void app.focusTick;
    ta?.focus();
  });

  function autosize() {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 320) + 'px';
  }

  function send(interrupt?: true) {
    if (!canSend) return;
    post({ type: 'send', message: { text: text.trim(), images: $state.snapshot(images) }, ...(interrupt && { interrupt }) });
    text = '';
    images = [];
    setLocal('draft', '');
    queueMicrotask(autosize);
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && (e.ctrlKey || e.metaKey)
        && app.busy && !app.conversation?.parentId) {
      e.preventDefault();
      send(true);
      return;
    }
    if (suggesting && !e.isComposing) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        accept(sel);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismissed = suggestKey;
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    } else if (e.key === 'Escape' && app.busy) {
      e.preventDefault();
      post({ type: 'interrupt' });
    }
  }

  function oninput() {
    syncCaret();
    autosize();
    setLocal('draft', text);
  }

  async function addFiles(files: Iterable<File>) {
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue;
      if (f.size > MAX_IMAGE_BYTES) continue;
      const data = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
        r.onerror = () => reject(r.error);
        r.readAsDataURL(f);
      });
      images.push({ mediaType: f.type, data, name: f.name });
    }
  }

  function onpaste(e: ClipboardEvent) {
    const files = [...(e.clipboardData?.items ?? [])]
      .filter((i) => i.kind === 'file' && i.type.startsWith('image/'))
      .map((i) => i.getAsFile())
      .filter((f): f is File => !!f);
    if (!files.length) return; // texto: el comportamiento normal del navegador
    e.preventDefault();
    void addFiles(files);
  }

  function ondrop(e: DragEvent) {
    dragging = false;
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    void addFiles(e.dataTransfer.files);
  }

  function set(patch: Partial<typeof app.settings>) {
    post({ type: 'set-settings', settings: patch });
  }

  // ─────────── Opciones de los chips ───────────

  const providerItems = $derived<MenuItem[]>(
    app.config.enabled.map((id) => {
      const p = app.providers.find((x) => x.id === id);
      return {
        value: id,
        label: PROVIDER_NAMES[id],
        logo: id,
        checked: s.provider === id,
        disabled: !p?.available || !p.installed,
        hint: !p?.installed ? t('Not installed') : p.loggedIn === false ? t('Not signed in') : (p.version ?? ''),
      };
    }),
  );

  const model = $derived(app.models.find((m) => m.id === s.model));
  /** Sin la marca delante: «Claude Sonnet 4» → «Sonnet 4». */
  const shortName = (n: string) => n.replace(/^(Claude|Gemini|Mistral|OpenAI)\s+/i, '');
  const modelLabel = $derived(s.model === 'default' ? t('Default') : shortName(model?.name ?? s.model));
  const speedLabel = $derived(s.speed ? (model?.speeds?.find((x) => x.id === s.speed)?.label ?? s.speed) : '');
  const modelChipLabel = $derived([modelLabel, speedLabel, s.ultracode ? 'Ultracode' : ''].filter(Boolean).join(' · '));
  /** Modelos (los antiguos al final), velocidad y ultracode, como en el desplegable de las extensiones oficiales. */
  const modelItems = $derived.by<MenuItem[]>(() => {
    const list = app.models.length ? app.models : [{ id: s.model, name: modelLabel, efforts: [] }];
    const current = list.filter((m) => !m.older);
    const older = list.filter((m) => m.older);
    const items: MenuItem[] = [...current, ...older].map((m, i) => ({
      value: `model:${m.id}`,
      label: m.id === 'default' ? t('Default') : shortName(m.name),
      hint: m.id === 'default' ? (m.description || t('The one the tool recommends')) : undefined,
      checked: m.id === s.model,
      heading: m.older && i === current.length ? t('Older models') : undefined,
      separatorBefore: m.older && i === current.length,
    }));
    if (model?.speeds?.length) {
      items.push({ value: 'speed:', label: t('Standard'), hint: t('Normal speed'), checked: !s.speed, heading: t('Speed'), separatorBefore: true });
      for (const sp of model.speeds) items.push({ value: `speed:${sp.id}`, label: sp.label, hint: sp.description, checked: s.speed === sp.id });
    }
    if (model?.ultracode) {
      items.push({
        value: 'ultracode', label: 'Ultracode', hint: t('Standing multi-step workflow orchestration (uses more of your plan)'),
        checked: s.ultracode, toggle: true, separatorBefore: true,
      });
    }
    return items;
  });

  function onModelMenu(v: string) {
    if (v.startsWith('model:')) set({ model: v.slice(6) });
    else if (v.startsWith('speed:')) set({ speed: v.slice(6) });
    else if (v === 'ultracode') set({ ultracode: !s.ultracode });
  }

  const efforts = $derived<string[]>(model?.efforts.length ? model.efforts : (caps.efforts?.length ? caps.efforts : ['low', 'medium', 'high', 'xhigh', 'max']));
  /** Icono de barras según la posición del nivel en la lista (1 a 5 barras). */
  function effortIcon(e: string) {
    const i = efforts.indexOf(e);
    const n = efforts.length <= 1 ? 3 : Math.round(1 + (Math.max(0, i) * 4) / (efforts.length - 1));
    return `lvl${n}`;
  }
  const effortItems = $derived<MenuItem[]>(efforts.map((e) => ({ value: e, label: t(effortLabel(e)), icon: effortIcon(e), checked: e === s.effort })));

  const MODE_ICON: Record<ModeKind, string> = { ask: 'ask', edits: 'edit', auto: 'bolt', plan: 'plan', readonly: 'shield', bypass: 'shield-off' };
  const mode = $derived(caps.modes.find((m) => m.id === s.mode));
  const modeItems = $derived<MenuItem[]>(
    caps.modes.map((m, i) => ({
      value: m.id, label: m.label, hint: m.description, icon: MODE_ICON[m.kind], checked: m.id === s.mode,
      danger: m.kind === 'bypass', separatorBefore: m.kind === 'bypass' && i > 0,
    })),
  );

  const elapsed = $derived.by(() => {
    const min = Math.max(0, Math.floor((now - app.startedAt) / 60_000));
    if (min < 1) return t('just now');
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60);
    return h < 24 ? `${h} h${min % 60 ? ` ${min % 60} min` : ''}` : t('{n} d', { n: Math.floor(h / 24) });
  });
</script>

<div class="composer-wrap" bind:clientWidth={width}>
  <Queue />

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="box"
    class:dragging
    ondragover={(e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); dragging = true; } }}
    ondragleave={() => (dragging = false)}
    {ondrop}
  >
    {#if images.length}
      <div class="attachments">
        {#each images as img, i (i)}
          <div class="thumb">
            <img src="data:{img.mediaType};base64,{img.data}" alt={img.name ?? t('Image')} />
            <button type="button" class="rm" aria-label={t('Remove image')} onclick={() => images.splice(i, 1)}><Icon name="x" size={11} /></button>
          </div>
        {/each}
      </div>
    {/if}

    {#if suggesting}
      <div class="suggest" role="listbox" aria-label={suggest?.kind === 'cmd' ? t('Commands') : t('Files')} bind:this={listEl}>
        <div class="suggest-title">{suggest?.kind === 'cmd' ? t('Commands') : t('Files')}</div>
        {#each options as o, i (o.value)}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <div
            class="opt"
            class:on={i === sel}
            role="option"
            tabindex="-1"
            aria-selected={i === sel}
            data-i={i}
            onmousedown={(e) => { e.preventDefault(); accept(i); }}
            onmousemove={() => (sel = i)}
          >
            <Icon name={suggest?.kind === 'cmd' ? 'terminal' : 'file'} size={13} />
            <span class="ol">{o.label}</span>
            {#if o.extra}<span class="ox">{o.extra}</span>{/if}
            {#if o.hint}<span class="oh">{o.hint}</span>{/if}
          </div>
        {/each}
      </div>
    {/if}

    <textarea
      bind:this={ta}
      bind:value={text}
      rows="1"
      placeholder={app.busy ? t('Type a follow-up…') : t('Ask anything… (@ files, / commands)')}
      aria-label={t('Message')}
      aria-autocomplete="list"
      {onkeydown}
      {oninput}
      {onpaste}
      onkeyup={syncCaret}
      onclick={syncCaret}
      onselect={syncCaret}
      onblur={() => (dismissed = suggestKey)}
      onfocus={() => (dismissed = '')}
    ></textarea>

    <div class="chips" bind:this={chipsEl}>
      <button type="button" class="icon-btn" title={t('Attach image')} aria-label={t('Attach image')} disabled={!caps.images} onclick={() => fileInput.click()}>
        <Icon name="plus" size={19} />
      </button>
      <input bind:this={fileInput} type="file" accept="image/*" multiple hidden onchange={(e) => { void addFiles(e.currentTarget.files ?? []); e.currentTarget.value = ''; }} />

      <Chip
        logo={s.provider}
        label={PROVIDER_NAMES[s.provider]}
        compact={stage >= 3}
        title={t('AI')}
        menuTitle={t('AI')}
        items={providerItems}
        onselect={(v) => set({ provider: v as ProviderId })}
      />
      <Chip shrink={stage >= 4} label={modelChipLabel} icon={s.speed ? 'bolt' : ''} title={t('Model: {label}', { label: modelChipLabel })} menuTitle={t('Model')} items={modelItems} onselect={onModelMenu} />
      {#if caps.effort && s.effort}
        <Chip icon={effortIcon(s.effort)} label={t(effortLabel(s.effort))} title={t('Effort: {label}', { label: t(effortLabel(s.effort)) })} menuTitle={t('Effort')} items={effortItems} compact={stage >= 2} onselect={(v) => set({ effort: v })} />
      {/if}
      {#if caps.thinking}
        <Chip icon="bulb" label={t('Thinking')} title={s.thinking ? t('Thinking on') : t('Thinking off')} active={s.thinking} compact={stage >= 2} onclick={() => set({ thinking: !s.thinking })} />
      {/if}
      {#if caps.subagents}
        <Chip icon="agents" label={t('Subagents')} title={s.subagents ? t('Subagents allowed') : t('Subagents off')} active={s.subagents} compact={stage >= 2} onclick={() => set({ subagents: !s.subagents })} />
      {/if}

      <span class="grow"></span>

      {#if caps.modes.length && mode}
        <Chip
          icon={MODE_ICON[mode.kind]}
          label={mode.label}
          title={t('Permissions: {label}', { label: mode.label })}
          menuTitle={t('Permissions')}
          danger={mode.kind === 'bypass'}
          items={modeItems}
          align="end"
          compact={stage >= 1}
          onselect={(v) => set({ mode: v })}
        />
      {/if}

      {#if app.busy}
        {#if canSend}
          <button type="button" class="send" title={t('Queue message (Enter)')} aria-label={t('Queue message')} onclick={() => send()}><Icon name="send" size={19} /></button>
          {#if !app.conversation?.parentId}
            <button type="button" class="send" title={t('Stop and send (Ctrl/Cmd+Enter)')} aria-label={t('Stop and send')} onclick={() => send(true)}><Icon name="send_now" size={19} /></button>
          {/if}
        {/if}
        <button type="button" class="send stop" title={t('Stop (Esc)')} aria-label={t('Stop')} onclick={() => post({ type: 'interrupt' })}><Icon name="stop" size={15} filled /></button>
      {:else}
        <button type="button" class="send" disabled={!canSend} title={t('Send (Enter)')} aria-label={t('Send')} onclick={() => send()}><Icon name="send" size={19} /></button>
      {/if}
    </div>
  </div>

  <div class="foot">
    <span class="timer" title={t('Conversation length')}><Icon name="clock" size={12} />{elapsed}</span>
    <span class="grow"></span>
    <ContextRing />
  </div>
</div>

<style>
  .composer-wrap { padding: 0 12px 10px; flex: none; }
  .box {
    border: 1px solid var(--glass-border);
    background: var(--glass-strong);
    backdrop-filter: var(--blur);
    -webkit-backdrop-filter: var(--blur);
    box-shadow: var(--shadow);
    border-radius: var(--radius-bubble, 20px);
    padding: 14px 10px 10px 16px;
    transition: border-color 0.2s, box-shadow 0.2s;
  }
  .box:focus-within {
    border-color: color-mix(in srgb, var(--accent) 55%, var(--glass-border));
    box-shadow: var(--shadow), 0 0 0 4px color-mix(in srgb, var(--accent) 16%, transparent);
  }
  .box.dragging { border-color: var(--accent); border-style: dashed; }
  .box { position: relative; }
  .suggest {
    position: absolute; left: 0; right: 0; bottom: calc(100% + 6px); z-index: 20;
    max-height: 260px; overflow-y: auto; padding: 4px;
    border-radius: var(--radius); border: 1px solid var(--glass-border);
    background: var(--glass-strong); backdrop-filter: var(--blur); box-shadow: var(--shadow);
    animation: appear 0.1s var(--ease);
  }
  .suggest-title { padding: 3px 8px 5px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
  .opt {
    display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: var(--radius-sm);
    cursor: pointer; font-size: var(--fs-sm); white-space: nowrap; min-width: 0;
  }
  .opt :global(svg) { flex: none; color: var(--muted); }
  .opt.on { background: var(--vscode-list-activeSelectionBackground, var(--hover)); color: var(--vscode-list-activeSelectionForeground, var(--fg)); }
  .ol { font-weight: 500; flex: none; max-width: 60%; overflow: hidden; text-overflow: ellipsis; }
  .ox { font-family: var(--mono); font-size: 11px; color: var(--muted); flex: none; }
  .oh { color: var(--muted); overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  textarea {
    display: block;
    width: 100%;
    resize: none;
    border: 0;
    background: transparent;
    padding: 2px 6px 10px 0;
    line-height: 1.5;
    max-height: var(--chat-draft-max-height, 320px);
    min-height: var(--chat-draft-min-height, 4.5em);
    outline: none;
    color: var(--vscode-input-foreground, var(--fg));
  }
  textarea:focus, textarea:focus-visible { outline: none; }
  textarea::placeholder { color: var(--vscode-input-placeholderForeground, var(--muted)); }
  .chips {
    display: flex;
    align-items: center;
    flex-wrap: nowrap;
    gap: 6px;
    margin-left: 0;
    padding-top: 2px;
  }
  .grow { flex: 1; }
  .chips > .icon-btn {
    width: 36px; height: 36px; border-radius: 50%;
    border: 1px solid var(--glass-border); background: var(--glass);
  }
  .send {
    display: grid; place-items: center;
    width: 38px; height: 38px; margin-left: 2px;
    border-radius: 50%;
    background: linear-gradient(160deg, color-mix(in srgb, var(--accent) 80%, #fff), var(--accent));
    box-shadow: 0 1px 0 var(--glass-hi) inset, 0 4px 14px color-mix(in srgb, var(--accent) 45%, transparent);
    color: var(--on-accent);
    transition: opacity 0.15s, transform 0.1s, background 0.15s;
  }
  .send:hover:not(:disabled) { filter: brightness(1.08); }
  .send:active:not(:disabled) { transform: scale(0.94); }
  .send:disabled { background: var(--surface-2); color: var(--muted); opacity: 1; box-shadow: none; }
  .send.stop { background: var(--fg); color: var(--bg); }
  .attachments { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
  .thumb { position: relative; }
  .thumb img { width: 54px; height: 54px; object-fit: cover; border-radius: 7px; border: 1px solid var(--border); display: block; }
  .rm {
    position: absolute; top: -6px; right: -6px; width: 18px; height: 18px; border-radius: 50%;
    display: grid; place-items: center; background: var(--fg); color: var(--bg);
    opacity: 0; transition: opacity 0.12s;
  }
  .thumb:hover .rm, .rm:focus-visible { opacity: 1; }
  .foot { position: relative; display: flex; align-items: center; padding: 5px 2px 0; min-height: 22px; }
  .timer { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--muted); }
</style>
