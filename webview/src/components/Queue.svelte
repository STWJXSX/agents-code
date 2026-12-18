<script lang="ts">
  import { getChat } from '../lib/state.svelte';
  import { t } from '../lib/i18n.svelte';
  import Icon from './Icon.svelte';

  const { app, post } = getChat();

  let editing = $state<string | null>(null);
  let draft = $state('');
  let dragId = $state<string | null>(null);
  let overIndex = $state<number | null>(null);

  const canNow = $derived(!app.busy || app.capabilities.injectMidTurn);

  function startEdit(id: string, text: string) {
    editing = id;
    draft = text;
  }
  function saveEdit() {
    if (editing && draft.trim()) post({ type: 'queue-edit', id: editing, text: draft });
    editing = null;
  }
  function onkey(e: KeyboardEvent, id: string, i: number) {
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      post({ type: 'queue-move', id, to: i + (e.key === 'ArrowUp' ? -1 : 1) });
    } else if (e.key === 'Delete') {
      post({ type: 'queue-remove', id });
    }
  }
</script>

{#if app.queue.length}
  <div class="queue" aria-label={t('Queued messages')}>
    <div class="label">{t('Queued · {n}', { n: app.queue.length })}</div>
    {#each app.queue as q, i (q.id)}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <div
        class="q"
        class:over={overIndex === i && dragId !== q.id}
        draggable={editing !== q.id}
        role="listitem"
        tabindex="0"
        title={t('Alt+↑/↓ to reorder · Delete to remove')}
        ondragstart={(e) => { dragId = q.id; e.dataTransfer?.setData('text/plain', q.id); }}
        ondragover={(e) => { e.preventDefault(); overIndex = i; }}
        ondragleave={() => (overIndex = null)}
        ondrop={(e) => { e.preventDefault(); if (dragId) post({ type: 'queue-move', id: dragId, to: i }); dragId = null; overIndex = null; }}
        ondragend={() => { dragId = null; overIndex = null; }}
        onkeydown={(e) => editing !== q.id && onkey(e, q.id, i)}
      >
        <span class="grip" aria-hidden="true"><Icon name="drag" size={14} /></span>
        {#if editing === q.id}
          <!-- svelte-ignore a11y_autofocus -->
          <textarea
            class="edit"
            rows="2"
            autofocus
            bind:value={draft}
            onkeydown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveEdit(); }
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); editing = null; }
            }}
            onblur={saveEdit}
          ></textarea>
        {:else}
          <span class="text">
            {#if q.images.length}<Icon name="image" size={13} />{/if}
            {q.text || t('Image')}
          </span>
          {#if canNow}
            <button type="button" class="icon-btn" title={app.busy ? t('Send now (into the current turn)') : t('Send')} aria-label={t('Send now')} onclick={() => post({ type: 'send-now', id: q.id })}>
              <Icon name="send_now" size={14} />
            </button>
          {/if}
          <button type="button" class="icon-btn" title={t('Edit')} aria-label={t('Edit')} onclick={() => startEdit(q.id, q.text)}><Icon name="pencil" size={13} /></button>
          <button type="button" class="icon-btn" title={t('Remove')} aria-label={t('Remove')} onclick={() => post({ type: 'queue-remove', id: q.id })}><Icon name="x" size={13} /></button>
        {/if}
      </div>
    {/each}
  </div>
{/if}

<style>
  .queue { display: flex; flex-direction: column; gap: 3px; margin-bottom: 6px; animation: appear 0.16s var(--ease); }
  .label { font-size: 11px; color: var(--muted); padding: 0 4px 2px; text-transform: uppercase; letter-spacing: 0.05em; }
  .q {
    display: flex; align-items: center; gap: 4px;
    padding: 2px 3px 2px 4px;
    border-radius: var(--radius-sm);
    border: 1px dashed var(--border-strong);
    background: var(--surface);
    font-size: var(--fs-sm);
  }
  .q.over { border-color: var(--accent); border-style: solid; }
  .grip { color: var(--muted); cursor: grab; opacity: 0.6; }
  .text {
    flex: 1; min-width: 0; display: flex; gap: 5px; align-items: center;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--fg);
  }
  .edit {
    flex: 1; resize: none; min-width: 0; padding: 4px 6px; border-radius: 5px;
    border: 1px solid var(--focus); background: var(--input-bg);
  }
  .icon-btn { width: 22px; height: 22px; }
</style>
