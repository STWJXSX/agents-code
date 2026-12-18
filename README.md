# Agents Code

An open-source VS Code extension that brings **multiple coding AIs into a single glassmorphic panel**: Markdown chat, split-pane conversations, cross-AI subagents, file change review (Undo / Keep / Diff), Skills manager, UI customization, EN/ES localization, permission modes, effort levels, message queuing, `@` file mentions, `/` commands, and a context & quota ring.

## Supported AIs

Agents Code runs official local CLIs using your existing subscriptions, plus direct API providers (**Gemini API** and any **OpenAI-Compatible** endpoint) with keys stored securely in VS Code's secret storage:

| AI | Backend | Account / auth |
|---|---|---|
| **Claude** | `claude` (Claude Code) | Claude subscription (Pro / Max) |
| **OpenAI Codex** | `codex` | ChatGPT plan |
| **Gemini (agy)** | `agy` (Antigravity CLI) | Google account |
| **Gemini API** | Google Gemini API (direct) | Gemini API key (`GEMINI_API_KEY` or Settings) |
| **Gemini CLI** | `gemini` (`@google/gemini-cli`) | Google account (Code Assist / OAuth) |
| **Qwen Code** | `qwen` (`@qwen-code/qwen-code`) | Qwen account (OAuth) |
| **OpenAI-Compatible** | OpenRouter, Groq, Ollama, LM Studio, etc. | Base URL + optional API key |
| **Mistral Vibe** | `vibe-acp` | Mistral account |
| **OpenCode** | `opencode` (`opencode acp`) | Provider configured in OpenCode |

## Installation

### From GitHub Releases (recommended)

1. Download `agents-code.vsix` from the latest [Release](https://github.com/STWJXSX/agents-code/releases/latest).
2. Install it in VS Code using either method:
   - **From the terminal:**
     ```sh
     code --install-extension agents-code.vsix
     ```
   - **From VS Code:** open the **Extensions** view (`Ctrl+Shift+X`), click the `...` menu in the top-right corner → **Install from VSIX...**, and select `agents-code.vsix`.

### Build from source

```sh
git clone https://github.com/STWJXSX/agents-code.git
cd agents-code
npm install
npm run build
npm run package
code --install-extension agents-code.vsix --force
```

## Adaptive setup

The first time you open Agents Code, a welcome screen lets you choose **which AIs you have or want to use** (auto-detecting installed CLIs), optionally set custom binary paths, or configure API keys (**Gemini API** / **OpenAI-Compatible**).

Only enabled AIs appear in the chat selector, quota panel, accounts view, Skills toggles, and subagent delegation. You can update your enabled AIs, paths, presets, and API keys at any time from **Settings** or in VS Code settings (`agentsCode.*`).

## Key features

- **File changes review bar:** automatically tracks files added, modified, or deleted by any AI in a conversation, letting you open diffs in VS Code, **Undo**, or **Keep** per file or all at once (can be toggled off in **Settings → Appearance & UI**).
- **Skills manager:** manage `SKILL.md` skills per AI from the top bar, including a 1-click catalog of popular skills (such as **Caveman** with **Lite / Full / Ultra** intensity selector).
- **Full UI customization:** customize style (`Apple Glass`, `Frosted`, `Minimal`, `Solid`), UI size, text size, corner radius, chat width, glass blur, ambient glow, and accent color in **Settings**.
- **Multi-language (EN / ES):** automatic language detection or manual selection between **English** and **Español** (extensible in `webview/src/locales/`).
- **Seamless AI switching:** switch providers from the selector at any time, even mid-turn. If you hit a usage limit, pick another available AI and keep going—the next request carries over your conversation history and supported attachments.
- **Cross-AI subagents:** any enabled AI can delegate tasks to another AI in the foreground or background, notifying you when finished.
- **Context & quotas:** click the context ring to inspect context usage, daily API token usage, and subscription quotas for your enabled AIs.
- **Queue, interrupt, and edit:** use **Stop and send** (`Ctrl/Cmd+Enter`) to interrupt and send immediately, or edit a sent message to branch the conversation while keeping the original in history.

## Development

```sh
npm install
npm run build        # webview (Vite) + host (esbuild)
npm run typecheck    # tsc + svelte-check
npm test             # vitest (host & webview)
npm run package      # build agents-code.vsix
npm run gen:codex    # regenerate Codex protocol types from the installed binary
```

Press `F5` in VS Code to launch an Extension Development Host with the extension loaded.

## License

[MIT](LICENSE)
