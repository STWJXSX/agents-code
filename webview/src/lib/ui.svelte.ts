import { getLocal, setLocal } from './vscode';

export type UiDensity = 'compact' | 'normal' | 'large' | 'xl';
export type UiStyle = 'glass' | 'frosted' | 'minimal' | 'solid';
export type UiRadius = 'sharp' | 'smooth' | 'rounded' | 'pill';
export type UiChatWidth = 'narrow' | 'balanced' | 'wide' | 'full';

export interface UiPrefs {
  /** 0 = Auto (VS Code font size), otherwise px (11..18) */
  fontSize: number;
  density: UiDensity;
  style: UiStyle;
  blur: number;
  glow: boolean;
  radius: UiRadius;
  chatWidth: UiChatWidth;
  /** '' = Auto (active AI color), otherwise hex color */
  accent: string;
  /** Show modified files bar (Undo / Keep) above the composer */
  changesBar: boolean;
}

export const DEFAULT_UI: UiPrefs = {
  fontSize: 0,
  density: 'large',
  style: 'glass',
  blur: 22,
  glow: true,
  radius: 'rounded',
  chatWidth: 'balanced',
  accent: '',
  changesBar: true,
};

export const UI_PRESETS: Record<UiStyle, { blur: number; glow: boolean }> = {
  glass: { blur: 22, glow: true },
  frosted: { blur: 32, glow: true },
  minimal: { blur: 8, glow: false },
  solid: { blur: 0, glow: false },
};

const DENSITY_VARS: Record<UiDensity, { btn: string; iconBtn: string; pad: string; gap: string; headerPad: string }> = {
  compact: { btn: '28px', iconBtn: '28px', pad: '10px', gap: '8px', headerPad: '6px 8px' },
  normal: { btn: '31px', iconBtn: '31px', pad: '12px', gap: '10px', headerPad: '8px 10px' },
  large: { btn: '34px', iconBtn: '34px', pad: '14px', gap: '12px', headerPad: '10px 10px 10px 8px' },
  xl: { btn: '38px', iconBtn: '38px', pad: '18px', gap: '15px', headerPad: '12px 12px 12px 10px' },
};

const RADIUS_VARS: Record<UiRadius, { r: string; sm: string; card: string; bubble: string }> = {
  sharp: { r: '6px', sm: '4px', card: '8px', bubble: '8px' },
  smooth: { r: '11px', sm: '8px', card: '12px', bubble: '14px' },
  rounded: { r: '14px', sm: '10px', card: '16px', bubble: '18px' },
  pill: { r: '20px', sm: '14px', card: '22px', bubble: '22px' },
};

const WIDTH_VARS: Record<UiChatWidth, string> = {
  narrow: '680px',
  balanced: '860px',
  wide: '1120px',
  full: '100%',
};

let prefs = $state<UiPrefs>({ ...DEFAULT_UI, ...getLocal<Partial<UiPrefs>>('uiPrefs', {}) });

function apply(p: UiPrefs) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const s = root.style;

  if (p.fontSize > 0) {
    s.setProperty('--fs', `${p.fontSize}px`);
  } else {
    s.removeProperty('--fs');
  }

  const d = DENSITY_VARS[p.density] ?? DENSITY_VARS.large;
  s.setProperty('--btn-h', d.btn);
  s.setProperty('--icon-btn-size', d.iconBtn);
  s.setProperty('--pad', d.pad);
  s.setProperty('--gap', d.gap);
  s.setProperty('--header-pad', d.headerPad);

  const r = RADIUS_VARS[p.radius] ?? RADIUS_VARS.rounded;
  s.setProperty('--radius', r.r);
  s.setProperty('--radius-sm', r.sm);
  s.setProperty('--radius-card', r.card);
  s.setProperty('--radius-bubble', r.bubble);

  s.setProperty('--chat-max-w', WIDTH_VARS[p.chatWidth] ?? WIDTH_VARS.balanced);

  if (p.style === 'solid' || p.blur <= 0) {
    s.setProperty('--blur', 'none');
    s.setProperty('--glass', 'var(--surface)');
    s.setProperty('--glass-strong', 'var(--bg)');
  } else if (p.style === 'frosted') {
    s.setProperty('--blur', `blur(${p.blur}px) saturate(1.9)`);
    s.setProperty('--glass', 'color-mix(in srgb, var(--vscode-foreground) 9%, transparent)');
    s.setProperty('--glass-strong', 'color-mix(in srgb, var(--vscode-editor-background, #1e1e1e) 78%, transparent)');
  } else if (p.style === 'minimal') {
    s.setProperty('--blur', `blur(${p.blur}px) saturate(1.2)`);
    s.setProperty('--glass', 'color-mix(in srgb, var(--vscode-foreground) 4%, transparent)');
    s.setProperty('--glass-strong', 'color-mix(in srgb, var(--vscode-editor-background, #1e1e1e) 86%, transparent)');
  } else {
    s.setProperty('--blur', `blur(${p.blur}px) saturate(1.7)`);
    s.setProperty('--glass', 'color-mix(in srgb, var(--vscode-foreground) 6%, transparent)');
    s.setProperty('--glass-strong', 'color-mix(in srgb, var(--vscode-editor-background, #1e1e1e) 68%, transparent)');
  }

  root.dataset.glow = p.glow ? 'on' : 'off';
  root.dataset.style = p.style;
}

export const ui = {
  get prefs() { return prefs; },
  set<K extends keyof UiPrefs>(key: K, value: UiPrefs[K]) {
    prefs = { ...prefs, [key]: value };
    setLocal('uiPrefs', $state.snapshot(prefs));
    apply(prefs);
  },
  applyStyle(style: UiStyle) {
    const preset = UI_PRESETS[style];
    prefs = { ...prefs, style, blur: preset.blur, glow: preset.glow };
    setLocal('uiPrefs', $state.snapshot(prefs));
    apply(prefs);
  },
  reset() {
    prefs = { ...DEFAULT_UI };
    setLocal('uiPrefs', $state.snapshot(prefs));
    apply(prefs);
  },
  init() {
    apply(prefs);
  },
};
