<script lang="ts">
  import Icon from './Icon.svelte';
  import ProviderLogo from './ProviderLogo.svelte';
  import Menu, { type MenuItem } from './Menu.svelte';

  let {
    label = '',
    icon = '',
    dot = '',
    logo = '',
    shrink = false,
    title = '',
    active = true,
    danger = false,
    compact = false,
    items,
    menuTitle = '',
    placement = 'up',
    align = 'start',
    keepOpen = false,
    onselect,
    onclick,
  }: {
    label?: string;
    icon?: string;
    dot?: string;
    logo?: string;
    /** Permite recortar la etiqueta con puntos suspensivos cuando falta sitio. */
    shrink?: boolean;
    title?: string;
    /** Los interruptores apagados se ven atenuados. */
    active?: boolean;
    danger?: boolean;
    /** En paneles estrechos, ocultar la etiqueta y dejar solo el icono. */
    compact?: boolean;
    items?: MenuItem[];
    menuTitle?: string;
    placement?: 'up' | 'down';
    align?: 'start' | 'end';
    keepOpen?: boolean;
    onselect?: (v: string) => void;
    onclick?: () => void;
  } = $props();

  let open = $state(false);
  let btn: HTMLButtonElement;

  function toggle() {
    if (items) open = !open;
    else onclick?.();
  }
  function close() {
    open = false;
    btn?.focus();
  }
</script>

<span class="wrap" class:shrink>
  <button
    bind:this={btn}
    type="button"
    class="chip"
    class:off={!active}
    class:danger
    class:compact
    title={title || label}
    aria-label={title || label}
    aria-haspopup={items ? 'menu' : undefined}
    aria-expanded={items ? open : undefined}
    aria-pressed={!items && onclick ? active : undefined}
    onclick={toggle}
  >
    {#if logo}<ProviderLogo id={logo} size={17} />{/if}
    {#if dot}<span class="dot" style:background={dot}></span>{/if}
    {#if icon}<Icon name={icon} size={17} />{/if}
    {#if label}<span class="label">{label}</span>{/if}
    {#if items}<Icon name="chevron" size={13} class="chev" />{/if}
  </button>
  {#if open && items}
    <Menu {items} title={menuTitle} {placement} {align} {keepOpen} onselect={(v) => onselect?.(v)} onclose={close} />
  {/if}
</span>

<style>
  .wrap { position: relative; display: inline-flex; min-width: 0; flex: none; }
  .wrap.shrink { flex: 0 1 auto; min-width: 0; }
  .wrap.shrink .chip { min-width: 0; max-width: 100%; overflow: hidden; }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: var(--btn-h, 34px);
    padding: 0 14px;
    border-radius: 999px;
    border: 1px solid var(--glass-border);
    background: var(--glass);
    margin: 2px 0;
    color: var(--fg);
    font-size: var(--fs);
    white-space: nowrap;
    min-width: 0;
    transition: background 0.12s, color 0.12s, opacity 0.12s;
  }
  .chip:hover { background: var(--hover); border-color: color-mix(in srgb, var(--fg) 30%, transparent); }
  .chip.off { color: var(--muted); opacity: 0.7; }
  .chip.off:hover { opacity: 1; }
  .chip.danger { color: var(--danger); background: color-mix(in srgb, var(--danger) 12%, transparent); }
  .label { overflow: hidden; text-overflow: ellipsis; }
  .compact { padding: 0 11px; }
  .dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
  .chip :global(.chev) { opacity: 0.6; margin-left: -1px; flex: none; }
  .compact .label { display: none; }
</style>
