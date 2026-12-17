import type { AgentEvent, TranscriptItem } from './protocol';

const MAX_SUBAGENT_LINES = 40;

/**
 * Aplica un evento a la transcripción (muta `items`). Lo usan el host, para
 * guardar el historial, y la webview, para pintar.
 * Devuelve el índice del elemento afectado, o -1 si no cambió nada.
 */
export function applyEvent(items: TranscriptItem[], e: AgentEvent): number {
  const find = (id: string, kind?: TranscriptItem['kind']) => {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].id === id && (!kind || items[i].kind === kind)) return i;
    }
    return -1;
  };

  switch (e.type) {
    case 'user':
      items.push({ kind: 'user', id: e.id, text: e.text, images: e.images });
      return items.length - 1;

    case 'text-delta':
    case 'thinking-delta': {
      const kind = e.type === 'text-delta' ? 'assistant' : 'thinking';
      const i = find(e.id, kind);
      if (i >= 0) {
        const it = items[i] as { text: string };
        it.text += e.text;
        return i;
      }
      items.push({ kind, id: e.id, text: e.text });
      return items.length - 1;
    }

    case 'tool-start': {
      if (e.parent) {
        const s = find(e.parent, 'subagent');
        if (s < 0) return -1;
        const sub = items[s] as Extract<TranscriptItem, { kind: 'subagent' }>;
        sub.lines.push(toolSummary(e.name, e.input));
        if (sub.lines.length > MAX_SUBAGENT_LINES) sub.lines.splice(0, sub.lines.length - MAX_SUBAGENT_LINES);
        return s;
      }
      // Las tareas (subagentes) se pintan como tarjeta, no como herramienta.
      if (find(e.id, 'subagent') >= 0) return -1;
      // La llamada a `delegate` ya se ve como la tarjeta del subagente que lanza.
      if (isDelegateTool(e.name, e.title)) return -1;
      const i = find(e.id, 'tool');
      if (i >= 0) {
        const t = items[i] as Extract<TranscriptItem, { kind: 'tool' }>;
        t.input = e.input;
        if (e.title) t.title = e.title;
        if (e.kind) t.toolKind = e.kind;
        if (e.diffs?.length) t.diffs = e.diffs;
        return i;
      }
      items.push({ kind: 'tool', id: e.id, name: e.name, input: e.input, title: e.title, toolKind: e.kind, diffs: e.diffs, status: 'running' });
      return items.length - 1;
    }

    case 'tool-end': {
      const i = find(e.id, 'tool');
      if (i < 0) return -1;
      const t = items[i] as Extract<TranscriptItem, { kind: 'tool' }>;
      t.output = e.output;
      t.status = e.isError ? 'error' : 'done';
      if (e.diffs?.length) t.diffs = e.diffs;
      return i;
    }

    case 'permission-request':
      items.push({ kind: 'permission', id: e.id, tool: e.tool, title: e.title, detail: e.detail, input: e.input, diffs: e.diffs, noAlways: e.noAlways, status: 'pending' });
      return items.length - 1;

    case 'permission-resolved': {
      const i = find(e.id, 'permission');
      if (i < 0) return -1;
      (items[i] as Extract<TranscriptItem, { kind: 'permission' }>).status = e.decision;
      return i;
    }

    case 'question':
      items.push({ kind: 'question', id: e.id, questions: e.questions });
      return items.length - 1;

    case 'question-answered': {
      const i = find(e.id, 'question');
      if (i < 0) return -1;
      (items[i] as Extract<TranscriptItem, { kind: 'question' }>).answers = e.answers;
      return i;
    }

    case 'subagent-start': {
      // Si ya se pintó como herramienta (llega antes el tool_use), se convierte en tarjeta.
      const t = find(e.id, 'tool');
      const card: TranscriptItem = {
        kind: 'subagent', id: e.id, title: e.title, prompt: e.prompt, agentType: e.agentType, delegate: e.delegate, status: 'running', lines: [],
      };
      if (t >= 0) { items[t] = card; return t; }
      if (find(e.id, 'subagent') >= 0) return -1;
      items.push(card);
      return items.length - 1;
    }

    case 'subagent-update': {
      const i = find(e.id, 'subagent');
      if (i < 0) return -1;
      const s = items[i] as Extract<TranscriptItem, { kind: 'subagent' }>;
      if (e.summary) s.summary = e.summary;
      if (e.line) {
        s.lines.push(e.line);
        if (s.lines.length > MAX_SUBAGENT_LINES) s.lines.splice(0, s.lines.length - MAX_SUBAGENT_LINES);
      }
      return i;
    }

    case 'subagent-end': {
      const i = find(e.id, 'subagent');
      if (i < 0) return -1;
      const s = items[i] as Extract<TranscriptItem, { kind: 'subagent' }>;
      s.status = e.status;
      s.result = e.result;
      return i;
    }

    case 'notice':
      items.push({ kind: 'notice', id: `n${items.length}-${Date.now()}`, level: e.level, text: e.text, action: e.action });
      return items.length - 1;

    case 'background-tasks':
    case 'background-done':
      return -1;

    case 'turn-end': {
      // Cerrar lo que quedara abierto: herramientas en curso y permisos sin responder.
      for (const it of items) {
        // Los de un subagente de otra IA (id "child:…") siguen vivos aunque acabe este turno.
        if (it.id.startsWith('child:')) continue;
        if (it.kind === 'tool' && it.status === 'running' && e.status !== 'done') it.status = 'error';
        if (it.kind === 'permission' && it.status === 'pending') it.status = 'cancelled';
        if (it.kind === 'question' && it.answers === undefined) it.answers = null;
      }
      if (e.status === 'error' && e.error) {
        items.push({ kind: 'notice', id: `n${items.length}-${Date.now()}`, level: 'error', text: e.error });
      }
      return items.length - 1;
    }
  }
}

/** ¿Es la herramienta `delegate` del servidor MCP de Agents Code? (cada IA la nombra a su manera) */
export function isDelegateTool(name: string, title?: string): boolean {
  const s = `${name} ${title ?? ''}`;
  return /agents[-_ ]?code/i.test(s) && /\bdelegate\b/i.test(s.replace(/[_/.:]+/g, ' '));
}

/** Una línea corta y legible para una llamada a herramienta. */
export function toolSummary(name: string, input: unknown, title?: string): string {
  if (title) return title;
  const i = (input ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  const file = (p: unknown) => s(p).split('/').slice(-2).join('/');
  switch (name) {
    case 'Read': return `Read ${file(i.file_path)}`;
    case 'Write': return `Write ${file(i.file_path)}`;
    case 'Edit':
    case 'MultiEdit': return `Edit ${file(i.file_path)}`;
    case 'NotebookEdit': return `Edit ${file(i.notebook_path)}`;
    case 'Bash': return s(i.description) || `$ ${s(i.command)}`;
    case 'Glob': return `Find files ${s(i.pattern)}`;
    case 'Grep': return `Search “${s(i.pattern)}”`;
    case 'WebFetch': return `Fetch ${s(i.url)}`;
    case 'WebSearch': return `Web search “${s(i.query)}”`;
    case 'TodoWrite': return 'Update todos';
    case 'Agent':
    case 'Task': return `Subagent · ${s(i.description)}`;
    case 'ExitPlanMode': return 'Plan ready';
    case 'Skill': return `Skill ${s(i.skill)}`;
    case 'Patch': {
      const files = Array.isArray(i.files) ? (i.files as string[]) : [];
      return files.length === 1 ? `Edit ${file(files[0])}` : `Edit ${files.length} files`;
    }
    default: return name.startsWith('mcp__') ? name.split('__').slice(1).join(' · ') : name;
  }
}

/** Texto plano de la conversación, para la búsqueda del historial. */
export function plainText(items: TranscriptItem[]): string {
  return items
    .filter((i): i is Extract<TranscriptItem, { kind: 'user' | 'assistant' }> => i.kind === 'user' || i.kind === 'assistant')
    .map((i) => i.text)
    .join('\n');
}
