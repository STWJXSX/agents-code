import type { ChatPaneId, ViewToHost } from '@shared/protocol';

interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(s: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const api: VsCodeApi =
  typeof acquireVsCodeApi === 'function'
    ? acquireVsCodeApi()
    : { postMessage: (m) => console.log('[post]', m), getState: () => undefined, setState: () => {} };

export function post(msg: ViewToHost): void {
  api.postMessage(msg);
}

/** Estado propio de la webview que sobrevive a recargas (borradores, filtros…). */
export function getLocal<T>(key: string, fallback: T): T {
  const s = (api.getState() ?? {}) as Record<string, unknown>;
  return (s[key] as T) ?? fallback;
}
export function setLocal(key: string, value: unknown): void {
  const s = (api.getState() ?? {}) as Record<string, unknown>;
  api.setState({ ...s, [key]: value });
}

/** Los borradores y las peticiones del segundo panel tienen su propio espacio. */
export function paneTransport(pane: ChatPaneId) {
  if (pane === 'primary') return { post, getLocal, setLocal };
  return {
    post: (msg: ViewToHost) => post({ ...msg, pane }),
    getLocal: <T>(key: string, fallback: T) => getLocal(`${pane}.${key}`, fallback),
    setLocal: (key: string, value: unknown) => setLocal(`${pane}.${key}`, value),
  };
}
