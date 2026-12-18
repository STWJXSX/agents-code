// Internacionalización ligera. La clave ES el texto en inglés: `t('Settings')`.
// Si no hay traducción se muestra el inglés. Para añadir un idioma:
//   1. crea `locales/<id>/index.ts` (copia `locales/es`) y exporta el diccionario;
//   2. regístralo en DICTS y LANGS aquí abajo.
import { getLocal, setLocal } from './vscode';
import es from '../locales/es';

export type Dict = Record<string, string>;

/** Idiomas disponibles (`name` se muestra en su propio idioma). `en` es la base y no necesita diccionario. */
export const LANGS: { id: string; name: string; locale: string }[] = [
  { id: 'en', name: 'English', locale: 'en' },
  { id: 'es', name: 'Español', locale: 'es' },
];
const DICTS: Record<string, Dict> = { es };

let pref = $state<string>(getLocal('lang', 'auto'));

function detect(): string {
  const nav = (typeof navigator !== 'undefined' ? navigator.language : 'en').toLowerCase();
  return LANGS.find((l) => nav === l.id || nav.startsWith(l.id + '-'))?.id ?? 'en';
}

export const i18n = {
  /** 'auto' o el id de un idioma. */
  get pref() { return pref; },
  set pref(v: string) { pref = v; setLocal('lang', v); },
  /** Idioma efectivo. */
  get lang() { return pref === 'auto' ? detect() : pref; },
  /** Código BCP-47 para fechas y números. */
  get locale() { return LANGS.find((l) => l.id === this.lang)?.locale ?? 'en'; },
};

/** Traduce `key` (texto en inglés). `{nombre}` se sustituye con `vars`. */
export function t(key: string, vars?: Record<string, string | number>): string {
  let s = DICTS[i18n.lang]?.[key] ?? key;
  if (vars) for (const k in vars) s = s.split(`{${k}}`).join(String(vars[k]));
  return s;
}
