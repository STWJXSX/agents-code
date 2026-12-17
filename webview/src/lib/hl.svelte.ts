import { loadHighlighter, onHighlighterReady } from './markdown';

/** Cambia cuando shiki termina de cargar, para volver a pintar el código. */
export const hl = $state({ version: 0 });
onHighlighterReady(() => hl.version++);
void loadHighlighter();
