<script lang="ts" module>
  // Iconos de trazo (16 px). Dibujados a mano para no cargar una librería entera.
  const PATHS: Record<string, string> = {
    history: 'M3 8a5 5 0 1 0 1.5-3.55M3 3v2.5h2.5M8 5.5V8l1.8 1.2',
    plus: 'M8 3.5v9M3.5 8h9',
    split: 'M2.5 3.5h11v9h-11zM8 3.5v9',
    chevron: 'M4.5 6.5 8 10l3.5-3.5',
    'chevron-right': 'M6.5 4.5 10 8l-3.5 3.5',
    send: 'M8 12.5v-9M4.5 7 8 3.5 11.5 7',
    stop: 'M5 5h6v6H5z',
    check: 'M3.5 8.5 6.5 11.5 12.5 5',
    x: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
    copy: 'M5.5 5.5V3.8c0-.7.6-1.3 1.3-1.3h5.4c.7 0 1.3.6 1.3 1.3v5.4c0 .7-.6 1.3-1.3 1.3H10.5M3.8 5.5h5.4c.7 0 1.3.6 1.3 1.3v5.4c0 .7-.6 1.3-1.3 1.3H3.8c-.7 0-1.3-.6-1.3-1.3V6.8c0-.7.6-1.3 1.3-1.3z',
    paperclip: 'M12.5 7.5 8 12a3 3 0 0 1-4.2-4.2l4.8-4.8a2 2 0 0 1 2.8 2.8L6.6 10.6a1 1 0 0 1-1.4-1.4L9.5 5',
    brain: 'M6 3.2a2 2 0 0 0-2 2v.3a2 2 0 0 0-1 3.5 2 2 0 0 0 1.5 3.3A2 2 0 0 0 8 12.5V4.5A2 2 0 0 0 6 3.2zM10 3.2a2 2 0 0 1 2 2v.3a2 2 0 0 1 1 3.5 2 2 0 0 1-1.5 3.3A2 2 0 0 1 8 12.5',
    agents: 'M5.5 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM2.5 12.5c0-1.7 1.3-3 3-3s3 1.3 3 3M11 7.5a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2zM10 9.6c.3-.1.6-.1 1-.1 1.4 0 2.5 1.1 2.5 2.5',
    ask: 'M8 13.5A5.5 5.5 0 1 0 8 2.5a5.5 5.5 0 0 0 0 11zM6.4 6.4a1.7 1.7 0 0 1 3.2.6c0 1.1-1.6 1.4-1.6 2.3M8 11.2v.1',
    edit: 'M10.5 3.5l2 2L6 12H4v-2z',
    bolt: 'M8.8 2.5 4 9h4l-.8 4.5L12 7H8z',
    plan: 'M4 4.5h8M4 8h8M4 11.5h5',
    shield: 'M8 2.5 3.5 4v3.7c0 2.7 1.9 4.9 4.5 5.8 2.6-.9 4.5-3.1 4.5-5.8V4z',
    'shield-off': 'M8 2.5 3.5 4v3.7c0 2.7 1.9 4.9 4.5 5.8 2.6-.9 4.5-3.1 4.5-5.8V4zM3 3l10 10',
    star: 'M8 2.8l1.6 3.3 3.6.5-2.6 2.5.6 3.6L8 11l-3.2 1.7.6-3.6-2.6-2.5 3.6-.5z',
    trash: 'M3.5 4.5h9M6.5 4.5V3.2h3v1.3M4.8 4.5l.6 8.3h5.2l.6-8.3',
    search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.3 10.3 13.5 13.5',
    pencil: 'M10.5 3.5l2 2L6 12H4v-2z',
    clock: 'M8 13.5A5.5 5.5 0 1 0 8 2.5a5.5 5.5 0 0 0 0 11zM8 5v3l2 1.3',
    tool: 'M10.2 2.8a3 3 0 0 0-3.9 3.9L2.8 10.2l1.4 1.4.4.4 1.4 1.4 3.5-3.5a3 3 0 0 0 3.9-3.9l-1.9 1.9-1.6-.4-.4-1.6z',
    file: 'M9 2.5H4.5v11h7V5zM9 2.5V5h2.5',
    terminal: 'M3 4.5 6 8l-3 3.5M7.5 11.5H13',
    settings: 'M3 4h3m3 0h4M3 8h6m3 0h1M3 12h1m3 0h6M6 2.5h3v3H6zM9 6.5h3v3H9zM4 10.5h3v3H4z',
    globe: 'M8 13.5A5.5 5.5 0 1 0 8 2.5a5.5 5.5 0 0 0 0 11zM2.5 8h11M8 2.5c1.5 1.6 2.2 3.4 2.2 5.5S9.5 11.9 8 13.5C6.5 11.9 5.8 10.1 5.8 8S6.5 4.1 8 2.5z',
    alert: 'M8 2.5 1.8 13h12.4zM8 6.5v3M8 11.3v.1',
    info: 'M8 13.5A5.5 5.5 0 1 0 8 2.5a5.5 5.5 0 0 0 0 11zM8 7.3v3.5M8 5.2v.1',
    drag: 'M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01',
    expand: 'M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9',
    image: 'M3 3.5h10v9H3zM3 10.5l3-3 3 3 1.5-1.5 2.5 2.5M10 6.2h.01',
    bulb: 'M6 11.5h4M6.5 13.5h3M8 2.5a3.8 3.8 0 0 0-2.2 6.9c.4.3.7.8.7 1.3v.8h3v-.8c0-.5.3-1 .7-1.3A3.8 3.8 0 0 0 8 2.5z',
    lvl1: 'M3 12.5v-2',
    lvl2: 'M3 12.5v-2M5.5 12.5v-3.5',
    lvl3: 'M3 12.5v-2M5.5 12.5v-3.5M8 12.5v-5',
    lvl4: 'M3 12.5v-2M5.5 12.5v-3.5M8 12.5v-5M10.5 12.5v-6.5',
    lvl5: 'M3 12.5v-2M5.5 12.5v-3.5M8 12.5v-5M10.5 12.5v-6.5M13 12.5v-8',
    refresh: 'M13 8a5 5 0 1 1-1.5-3.55M13 3v2.5h-2.5',
    download: 'M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13h10',
    login: 'M9.5 3h3v10h-3M6 5l3 3-3 3M9 8H2.5',
    send_now: 'M3 8h7.5M8 4.5 11.5 8 8 11.5M13 3.5v9',
    open: 'M9 3h4v4M13 3 7.5 8.5M11 9.5V13H3V5h3.5',
    tasks: 'M3 4.5h1.5M3 8h1.5M3 11.5h1.5M6.5 4.5H13M6.5 8H13M6.5 11.5H13',
    play: 'M5 3.5v9l7-4.5z',
  };
  export type IconName = keyof typeof PATHS;
</script>

<script lang="ts">
  let { name, size = 16, class: cls = '', filled = false }: { name: string; size?: number; class?: string; filled?: boolean } = $props();
</script>

<svg
  class={cls}
  width={size}
  height={size}
  viewBox="0 0 16 16"
  fill={filled ? 'currentColor' : 'none'}
  stroke="currentColor"
  stroke-width="1.35"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d={PATHS[name] ?? ''} />
</svg>

<style>
  svg { flex: none; display: block; }
</style>
