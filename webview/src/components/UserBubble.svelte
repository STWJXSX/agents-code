<script lang="ts">
  import type { TranscriptItem } from '@shared/protocol';
  import { t } from '../lib/i18n.svelte';
  import Icon from './Icon.svelte';

  let { item, onSave }: {
    item: Extract<TranscriptItem, { kind: 'user' }>;
    onSave?: (text: string) => void;
  } = $props();
  let expanded = $state(false);
  let editing = $state(false);
  let draft = $state('');
  let editor = $state<HTMLTextAreaElement>();
  const long = $derived(item.text.length > 700 || item.text.split('\n').length > 14);
  const canSave = $derived(draft !== item.text && (!!draft.trim() || !!item.images.length));

  $effect(() => {
    editor?.focus();
  });

  function startEdit() {
    draft = item.text;
    editing = true;
  }

  function save() {
    if (!canSave || !onSave) return;
    onSave(draft);
    editing = false;
  }

  function editKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      editing = false;
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save();
    }
  }
</script>

<div class="bubble">
  {#if onSave && !editing}
    <button class="edit-button" type="button" aria-label={t('Edit message')} title={t('Edit message')} onclick={startEdit}>
      <Icon name="pencil" size={14} />
    </button>
  {/if}
  {#if item.images.length}
    <div class="imgs">
      {#each item.images as img, i (i)}
        <img src="data:{img.mediaType};base64,{img.data}" alt={img.name ?? t('Attached image')} />
      {/each}
    </div>
  {/if}
  {#if editing}
    <textarea bind:this={editor} bind:value={draft} aria-label={t('Edit message text')} rows="4" onkeydown={editKeydown}></textarea>
    <div class="edit-actions">
      <span>{t('Starts a new chat from this message. The original stays in History.')}</span>
      <button type="button" class="btn" onclick={() => (editing = false)}>{t('Cancel')}</button>
      <button type="button" class="btn primary" disabled={!canSave} onclick={save}>{t('Save and send')}</button>
    </div>
  {:else if item.text}
    <div class="text" class:clamp={long && !expanded}>{item.text}</div>
    {#if long}
      <button type="button" class="more" onclick={() => (expanded = !expanded)}>{expanded ? t('Show less') : t('Show more')}</button>
    {/if}
  {/if}
</div>

<style>
  .bubble {
    padding: 10px 14px;
    border-radius: var(--radius-bubble, 18px);
    background: var(--glass);
    backdrop-filter: var(--blur);
    border: 1px solid var(--glass-border);
    box-shadow: 0 1px 0 var(--glass-hi) inset;
    animation: appear 0.16s var(--ease);
  }
  .edit-button {
    float: right;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    margin: -2px -5px 0 6px;
    border-radius: var(--radius-sm);
    color: var(--muted);
  }
  .edit-button:hover, .edit-button:focus-visible { background: var(--hover); color: var(--fg); }
  .bubble::after { content: ''; display: block; clear: both; }
  textarea {
    width: 100%;
    padding: 6px 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    resize: vertical;
  }
  .edit-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; margin-top: 6px; }
  .edit-actions span { margin-right: auto; font-size: var(--fs-sm); color: var(--muted); }
  .text { white-space: pre-wrap; overflow-wrap: anywhere; }
  .clamp {
    max-height: 13.5em;
    overflow: hidden;
    mask-image: linear-gradient(to bottom, #000 70%, transparent);
  }
  .more { margin-top: 4px; font-size: var(--fs-sm); color: var(--link); }
  .imgs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
  img {
    max-width: 120px; max-height: 90px; border-radius: var(--radius-sm);
    border: 1px solid var(--border); object-fit: cover;
  }
</style>
