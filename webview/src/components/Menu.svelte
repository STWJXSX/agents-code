<script lang="ts" module>
  export interface MenuItem {
    value: string;
    label: string;
    hint?: string;
    icon?: string;
    color?: string;
    /** Logo oficial de la IA (id de proveedor). */
    logo?: string;
    danger?: boolean;
    disabled?: boolean;
    checked?: boolean;
    separatorBefore?: boolean;
    /** Título de sección que se pinta antes de este elemento. */
    heading?: string;
    /** Interruptor: se pinta con un conmutador y no cierra el menú. */
    toggle?: boolean;
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import ProviderLogo from './ProviderLogo.svelte';

  let {
    items,
    title = '',
    placement = 'up',
    align = 'start',
    keepOpen = false,
    onselect,
    onclose,
  }: {
    items: MenuItem[];
    title?: string;
    placement?: 'up' | 'down';
    align?: 'start' | 'end';
    keepOpen?: boolean;
    onselect: (value: string) => void;
    onclose: () => void;
  } = $props();

  let el: HTMLDivElement;
  let active = $state(0);

  onMount(() => {
    const i = items.findIndex((x) => x.checked && !x.disabled);
    active = i >= 0 ? i : Math.max(0, items.findIndex((x) => !x.disabled));
    queueMicrotask(() => buttons()[active]?.focus());
    const outside = (e: PointerEvent) => {
      if (!el.parentElement?.contains(e.target as Node)) onclose();
    };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  });

  function buttons() {
    return [...(el?.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]') ?? [])];
  }

  function move(d: number) {
    const n = items.length;
    let i = active;
    for (let k = 0; k < n; k++) {
      i = (i + d + n) % n;
      if (!items[i].disabled) break;
    }
    active = i;
    buttons()[i]?.focus();
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Home') { e.preventDefault(); active = -1; move(1); }
    else if (e.key === 'End') { e.preventDefault(); active = items.length; move(-1); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onclose(); }
    else if (e.key === 'Tab') onclose();
  }

  function pick(it: MenuItem) {
    if (it.disabled) return;
    onselect(it.value);
    if (!keepOpen && !it.toggle) onclose();
  }
</script>

<div
  class="menu {placement} {align}"
  bind:this={el}
  role="menu"
  aria-label={title || undefined}
  tabindex="-1"
  {onkeydown}
>
  {#if title}<div class="menu-title">{title}</div>{/if}
  {#each items as it, i (it.value)}
    {#if it.separatorBefore}<div class="sep" role="separator"></div>{/if}
    {#if it.heading}<div class="menu-title sub">{it.heading}</div>{/if}
    <button
      type="button"
      role={keepOpen || it.toggle ? 'menuitemcheckbox' : 'menuitemradio'}
      aria-checked={!!it.checked}
      class="item"
      class:danger={it.danger}
      class:current={it.checked}
      disabled={it.disabled}
      tabindex={i === active ? 0 : -1}
      onclick={() => pick(it)}
      onmouseenter={() => { if (!it.disabled) active = i; }}
    >
      {#if it.logo}<ProviderLogo id={it.logo} size={18} />
      {:else if it.color}<span class="dot" style:background={it.color}></span>
      {:else if it.icon}<Icon name={it.icon} size={17} />{/if}
      <span class="text">
        <span class="label">{it.label}</span>
        {#if it.hint}<span class="hint">{it.hint}</span>{/if}
      </span>
      {#if it.toggle}
        <span class="switch" class:on={it.checked} aria-hidden="true"><span></span></span>
      {:else}
        <span class="check">{#if it.checked}<Icon name="check" size={14} />{/if}</span>
      {/if}
    </button>
  {/each}
</div>

<style>
  .menu {
    position: absolute;
    z-index: 50;
    min-width: 220px;
    max-width: min(300px, calc(100vw - 24px));
    max-height: min(360px, 60vh);
    overflow-y: auto;
    padding: 6px;
    border-radius: 16px;
    background: var(--glass-strong);
    backdrop-filter: var(--blur);
    -webkit-backdrop-filter: var(--blur);
    color: var(--vscode-menu-foreground, var(--fg));
    border: 1px solid var(--glass-border);
    box-shadow: var(--shadow);
    animation: appear 0.12s var(--ease);
  }
  .up { bottom: calc(100% + 6px); }
  .down { top: calc(100% + 6px); }
  .start { left: 0; }
  .end { right: 0; }
  .menu-title {
    padding: 4px 9px 6px;
    font-size: 11px;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .sep { height: 1px; margin: 4px 6px; background: var(--border); }
  .menu-title.sub { padding-top: 8px; }
  .switch {
    width: 26px; height: 15px; border-radius: 8px; flex: none; position: relative;
    background: var(--border-strong); transition: background 0.15s;
  }
  .switch span {
    position: absolute; top: 2px; left: 2px; width: 11px; height: 11px; border-radius: 50%;
    background: var(--vscode-menu-background, #fff); transition: transform 0.15s var(--ease);
  }
  .switch.on { background: var(--accent); }
  .switch.on span { transform: translateX(11px); background: var(--on-accent); }
  .item {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    padding: 9px 11px;
    border-radius: 10px;
    text-align: left;
    color: inherit;
  }
  .item:focus-visible { outline: none; }
  .item:hover:not(:disabled), .item:focus-visible {
    background: var(--vscode-menu-selectionBackground, var(--hover));
    color: var(--vscode-menu-selectionForeground, inherit);
  }
  .item.danger .label { color: var(--danger); }
  .text { display: flex; flex-direction: column; min-width: 0; flex: 1; }
  .label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .hint { font-size: 11px; color: var(--muted); line-height: 1.35; }
  .check { width: 14px; flex: none; color: var(--accent); }
  .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; margin: 0 3px; }
</style>
