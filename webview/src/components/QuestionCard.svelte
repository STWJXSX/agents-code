<script lang="ts">
  import { getChat } from '../lib/state.svelte';
  import { t } from '../lib/i18n.svelte';
  import type { TranscriptItem } from '@shared/protocol';
  import Icon from './Icon.svelte';

  const { post } = getChat();

  let { item }: { item: Extract<TranscriptItem, { kind: 'question' }> } = $props();

  // Respuesta por pregunta: etiquetas elegidas y texto libre.
  let picked = $state<Record<string, string[]>>({});
  let other = $state<Record<string, string>>({});

  function toggle(q: string, label: string, multi: boolean) {
    const cur = picked[q] ?? [];
    picked[q] = multi ? (cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label]) : [label];
    if (!multi) other[q] = '';
  }

  const complete = $derived(item.questions.every((q) => (picked[q.question]?.length ?? 0) > 0 || (other[q.question] ?? '').trim()));

  function submit() {
    const answers: Record<string, string> = {};
    for (const q of item.questions) {
      const parts = [...(picked[q.question] ?? [])];
      const o = (other[q.question] ?? '').trim();
      if (o) parts.push(o);
      answers[q.question] = parts.join(', ');
    }
    post({ type: 'answer', id: item.id, answers });
  }
</script>

{#if item.answers === undefined}
  <div class="card" role="group" aria-label={t('Question from the AI')}>
    {#each item.questions as q (q.question)}
      <fieldset>
        <legend><span class="tag">{q.header}</span>{q.question}</legend>
        <div class="opts">
          {#each q.options as o (o.label)}
            {@const on = (picked[q.question] ?? []).includes(o.label)}
            <button type="button" class="opt" class:on aria-pressed={on} onclick={() => toggle(q.question, o.label, q.multiSelect)}>
              <span class="mark" class:multi={q.multiSelect}>{#if on}<Icon name="check" size={11} />{/if}</span>
              <span class="txt"><span class="l">{o.label}</span>{#if o.description}<span class="d">{o.description}</span>{/if}</span>
            </button>
          {/each}
          <input
            class="other"
            placeholder={t('Other answer…')}
            value={other[q.question] ?? ''}
            oninput={(e) => {
              other[q.question] = e.currentTarget.value;
              if (!q.multiSelect && e.currentTarget.value) picked[q.question] = [];
            }}
            onkeydown={(e) => { if (e.key === 'Enter' && complete) submit(); }}
          />
        </div>
      </fieldset>
    {/each}
    <div class="actions">
      <button type="button" class="btn primary" disabled={!complete} onclick={submit}>{t('Answer')}</button>
      <button type="button" class="btn" onclick={() => post({ type: 'answer', id: item.id, answers: null })}>{t('Skip')}</button>
    </div>
  </div>
{:else}
  <div class="resolved">
    <Icon name="ask" size={13} />
    {#if item.answers}
      <span>{Object.values(item.answers).join(' · ')}</span>
    {:else}
      <span>{t('Question not answered')}</span>
    {/if}
  </div>
{/if}

<style>
  .card {
    border: 1px solid color-mix(in srgb, var(--accent) 55%, var(--border));
    background: color-mix(in srgb, var(--accent) 6%, transparent);
    border-radius: var(--radius);
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    animation: appear 0.18s var(--ease);
  }
  fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
  legend { padding: 0; margin-bottom: 8px; font-weight: 600; display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
  .tag {
    font-size: 10.5px; font-weight: 500; padding: 1px 7px; border-radius: 10px;
    background: var(--accent-soft); color: var(--fg); text-transform: uppercase; letter-spacing: 0.04em;
  }
  .opts { display: flex; flex-direction: column; gap: 4px; }
  .opt {
    display: flex; gap: 9px; align-items: flex-start; text-align: left;
    padding: 7px 9px; border-radius: var(--radius-sm); border: 1px solid var(--border);
  }
  .opt:hover { background: var(--hover); }
  .opt.on { border-color: var(--accent); background: var(--accent-soft); }
  .mark {
    width: 15px; height: 15px; margin-top: 2px; border-radius: 50%; border: 1px solid var(--border-strong);
    display: grid; place-items: center; flex: none;
  }
  .mark.multi { border-radius: 4px; }
  .on .mark { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
  .txt { display: flex; flex-direction: column; min-width: 0; }
  .d { font-size: var(--fs-sm); color: var(--muted); }
  .other {
    margin-top: 2px; padding: 6px 9px; border-radius: var(--radius-sm);
    border: 1px solid var(--border); background: var(--input-bg);
  }
  .other:focus { border-color: var(--focus); }
  .actions { display: flex; gap: 6px; }
  .resolved { display: flex; align-items: center; gap: 7px; font-size: var(--fs-sm); color: var(--muted); }
</style>
