# Changelog

All notable changes to **Agents Code** will be documented in this file.

## [0.4.0] - 2026-12-18

### Added
- **Gemini API** provider using your own Google AI Studio API key (alongside **Gemini (agy)** via Antigravity CLI), with built-in agentic tool loop and daily token usage tracking.
- **Gemini CLI** (`@google/gemini-cli`) and **Qwen Code** (`@qwen-code/qwen-code`) providers via ACP, with auto-detection, custom path settings, Skills directories, and `delegate` support.
- **OpenAI-Compatible** provider (`src/adapters/openai-compat.ts`) supporting OpenRouter, Groq, Cerebras, DeepSeek, Ollama, LM Studio, and any `/v1/chat/completions` endpoint, with 1-click presets in Settings.
- **File Changes Review Bar** (`ChangesBar.svelte` + `CheckpointTracker`): tracks added, modified, and deleted files per conversation with VS Code diff viewer, per-file or all-at-once **Undo** / **Keep**, and a toggle in **Settings → Appearance & UI**.
- **Skills Manager** (`SkillsPanel.svelte`): top-bar panel to create, edit, delete, and toggle `SKILL.md` skills per AI, plus a 1-click popular catalog (including **Caveman** with **Lite / Full / Ultra** mode selector).
- **UI Customization & Glass Redesign**: Apple Glass aesthetic, new app logo (`media/logo.svg`, `media/icon.png`), official provider logos, and Settings controls for style, UI density, text size, corner radius, chat width, glass blur, ambient glow, and custom accent color.
- **Internationalization (EN / ES)**: extensible i18n system (`webview/src/lib/i18n.svelte.ts`) with full Spanish translation and language selector in Settings.

### Changed
- Renamed the Antigravity CLI provider label from **Gemini** to **Gemini (agy)** to distinguish it from **Gemini API** and **Gemini CLI**.
- Improved History panel spacing, date group dividers, non-blue search focus styling, responsive chip shrinking order, and quota reporting for Claude and Gemini API.

## [0.3.0] - 2026-12-17

### Added
- First public open-source release under the MIT license.
- Support for **Claude Code**, **OpenAI Codex**, **Gemini (Antigravity CLI)**, **Mistral Vibe**, and **OpenCode** (`opencode acp`) using your own local CLI subscriptions.
- First-run adaptive setup screen to choose enabled AIs and configure custom binary paths (`agentsCode.enabledProviders`, `agentsCode.*Path`).
- Settings panel with provider toggles, custom binary path configuration, CLI re-detection, and account management.
- Cross-AI subagent delegation (foreground and background) between enabled providers.
- Context & quota panel, mid-turn AI switching with conversation handoff, message queuing, edit & branch, `@` file mentions, and `/` commands.
