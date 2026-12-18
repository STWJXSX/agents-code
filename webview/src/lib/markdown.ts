import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import type { HighlighterCore } from 'shiki/core';
import { t } from './i18n.svelte';

// ─────────── Resaltado (shiki, cargado una sola vez y en segundo plano) ───────────

const LANG_ALIASES: Record<string, string> = {
  ts: 'typescript', js: 'javascript', sh: 'shellscript', bash: 'shellscript', shell: 'shellscript', zsh: 'shellscript',
  console: 'shellscript', py: 'python', rs: 'rust', yml: 'yaml', md: 'markdown', patch: 'diff', 'c++': 'cpp',
  cs: 'csharp', rb: 'ruby', dockerfile: 'docker', jsonc: 'json', fish: 'shellscript', svelte: 'svelte', vue: 'vue',
};

let highlighter: HighlighterCore | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function onHighlighterReady(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function loadHighlighter(): Promise<void> {
  loading ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] = await Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
    ]);
    highlighter = await createHighlighterCore({
      themes: [import('@shikijs/themes/dark-plus'), import('@shikijs/themes/light-plus')],
      langs: [
        import('@shikijs/langs/typescript'), import('@shikijs/langs/javascript'), import('@shikijs/langs/tsx'),
        import('@shikijs/langs/jsx'), import('@shikijs/langs/json'), import('@shikijs/langs/shellscript'),
        import('@shikijs/langs/python'), import('@shikijs/langs/rust'), import('@shikijs/langs/go'),
        import('@shikijs/langs/html'), import('@shikijs/langs/css'), import('@shikijs/langs/svelte'),
        import('@shikijs/langs/yaml'), import('@shikijs/langs/toml'), import('@shikijs/langs/markdown'),
        import('@shikijs/langs/diff'), import('@shikijs/langs/sql'), import('@shikijs/langs/java'),
        import('@shikijs/langs/c'), import('@shikijs/langs/docker'), import('@shikijs/langs/ini'),
        import('@shikijs/langs/lua'), import('@shikijs/langs/php'), import('@shikijs/langs/csharp'),
        import('@shikijs/langs/kotlin'), import('@shikijs/langs/xml'),
      ],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    });
    for (const fn of listeners) fn();
  })().catch((err) => console.warn('shiki no disponible', err));
  return loading;
}

function langOf(info: string): string {
  const l = info.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  return LANG_ALIASES[l] ?? l;
}

export function highlight(code: string, info: string): string {
  const lang = langOf(info);
  if (highlighter && lang && highlighter.getLoadedLanguages().includes(lang)) {
    try {
      return highlighter.codeToHtml(code, {
        lang,
        themes: { dark: 'dark-plus', light: 'light-plus' },
        defaultColor: false,
      });
    } catch {
      /* lenguaje problemático: sin resaltar */
    }
  }
  return `<pre class="shiki"><code>${escapeHtml(code)}</code></pre>`;
}

// ─────────── Markdown ───────────

const md = new MarkdownIt({ html: false, linkify: true, breaks: false, typographer: false });

// markdown-it rechaza `file:` por defecto y deja `[x](file:///…)` como texto plano.
// Los agentes enlazan archivos así, y el clic se intercepta para abrirlos en el editor.
const BAD_PROTO = /^(vbscript|javascript|data):/i;
md.validateLink = (url) => !BAD_PROTO.test(url.trim());

md.renderer.rules.fence = (tokens, idx) => {
  const tok = tokens[idx];
  const lang = tok.info.trim().split(/\s+/)[0] ?? '';
  const code = tok.content.replace(/\n$/, '');
  return `<div class="code-block"><div class="code-head"><span class="code-lang">${escapeHtml(lang || 'text')}</span><button class="code-copy" type="button" title="${escapeHtml(t('Copy'))}" aria-label="${escapeHtml(t('Copy code'))}">${escapeHtml(t('Copy'))}</button></div>${highlight(code, lang)}</div>`;
};

// Las tablas van dentro de un contenedor con scroll horizontal (panel estrecho).
md.renderer.rules.table_open = () => '<div class="table-wrap"><table>';
md.renderer.rules.table_close = () => '</table></div>';

const defaultLinkOpen = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx].attrSet('title', tokens[idx].attrGet('href') ?? '');
  return defaultLinkOpen(tokens, idx, options, env, self);
};

const PURIFY = {
  ADD_ATTR: ['target'],
  // Igual que el de DOMPurify, más `file:` y `vscode:` (si no, quita el href de esos enlaces).
  ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|file|vscode|vscode-insiders):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  FORBID_TAGS: ['style', 'form', 'input', 'iframe'],
};

export function renderMarkdown(src: string): string {
  return DOMPurify.sanitize(md.render(src), PURIFY) as string;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Resaltado de código suelto (entradas de herramientas, comandos…). */
export function renderCode(code: string, lang: string): string {
  return DOMPurify.sanitize(highlight(code, lang)) as string;
}

/** ¿Parece una ruta de archivo local (y no una URL)? */
export function asFilePath(href: string): { path: string; line?: number } | null {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) {
    if (href.startsWith('file://')) return asFilePath(decodeURIComponent(href.slice(7)));
    return null;
  }
  const m = /^(.*?)(?:[:#]L?(\d+)(?:-L?\d+)?)?$/.exec(href);
  return m ? { path: decodeURIComponent(m[1]), line: m[2] ? Number(m[2]) : undefined } : null;
}
