import * as vscode from 'vscode';
import type { HostToView, ViewToHost } from './shared/protocol';

/** Pinta la webview en la barra lateral y, si se pide, en pestañas del editor. */
export class AgentsViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = 'agentsCode.chat';
  private webviews = new Set<vscode.Webview>();
  private view?: vscode.WebviewView;

  constructor(
    private readonly extUri: vscode.Uri,
    private readonly onMessage: (msg: ViewToHost, reply: (msg: HostToView) => void) => void,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.attach(view.webview);
    view.onDidDispose(() => {
      this.webviews.delete(view.webview);
      this.view = undefined;
    });
  }

  openInEditor(): void {
    const panel = vscode.window.createWebviewPanel('agentsCode.panel', 'Agents Code', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extUri, 'dist', 'webview')],
    });
    panel.iconPath = vscode.Uri.joinPath(this.extUri, 'media', 'icon.svg');
    this.attach(panel.webview);
    panel.onDidDispose(() => this.webviews.delete(panel.webview));
  }

  reveal(): void {
    if (this.view) this.view.show(false);
    else void vscode.commands.executeCommand(`${AgentsViewProvider.viewId}.focus`);
  }

  post(msg: HostToView): void {
    for (const w of this.webviews) void w.postMessage(msg);
  }

  private attach(webview: vscode.Webview) {
    webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extUri, 'dist', 'webview')],
    };
    webview.html = this.html(webview);
    webview.onDidReceiveMessage((m: ViewToHost) => this.onMessage(m, (msg) => void webview.postMessage(msg)));
    this.webviews.add(webview);
  }

  private html(webview: vscode.Webview): string {
    const base = vscode.Uri.joinPath(this.extUri, 'dist', 'webview');
    const js = webview.asWebviewUri(vscode.Uri.joinPath(base, 'index.js'));
    const css = webview.asWebviewUri(vscode.Uri.joinPath(base, 'index.css'));
    const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data: blob: https:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}' 'wasm-unsafe-eval'`,
    ].join('; ');
    return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${css}">
<title>Agents Code</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" type="module" src="${js}"></script>
</body>
</html>`;
  }
}
