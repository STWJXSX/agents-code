<script lang="ts">
  import { getChat } from '../lib/state.svelte';
  import { i18n, t } from '../lib/i18n.svelte';
  import { asFilePath, renderMarkdown } from '../lib/markdown';
  import { hl } from '../lib/hl.svelte';

  const { post } = getChat();

  let { source, streaming = false }: { source: string; streaming?: boolean } = $props();

  let html = $state('');
  let frame = 0;

  // Mientras llega el streaming se repinta como mucho una vez por fotograma.
  $effect(() => {
    const src = source;
    void hl.version;
    void i18n.lang;
    if (!streaming) {
      cancelAnimationFrame(frame);
      frame = 0;
      html = renderMarkdown(src);
      return;
    }
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      html = renderMarkdown(source);
    });
  });

  function onclick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    const copy = target.closest<HTMLButtonElement>('.code-copy');
    if (copy) {
      const code = copy.closest('.code-block')?.querySelector('pre')?.textContent ?? '';
      post({ type: 'copy', text: code });
      copy.textContent = t('Copied');
      copy.classList.add('copied');
      setTimeout(() => { copy.textContent = t('Copy'); copy.classList.remove('copied'); }, 1400);
      return;
    }
    const a = target.closest<HTMLAnchorElement>('a');
    if (a) {
      const f = asFilePath(a.getAttribute('href') ?? '');
      if (f) {
        e.preventDefault();
        post({ type: 'open-file', path: f.path, line: f.line });
      }
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="md" class:streaming {onclick}>{@html html}</div>

<style>
  .streaming > :global(:last-child)::after {
    content: '';
    display: inline-block;
    width: 7px;
    height: 1.05em;
    margin-left: 2px;
    vertical-align: text-bottom;
    border-radius: 1px;
    background: var(--accent);
    animation: blink 1s steps(1) infinite;
  }
  .streaming > :global(.code-block:last-child)::after,
  .streaming > :global(.table-wrap:last-child)::after { display: none; }
</style>
