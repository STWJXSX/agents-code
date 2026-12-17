# Changelog

All notable changes to **Agents Code** will be documented in this file.

## [0.4.0] - 2026-12-18

### Added
- **Gemini API** provider using your own Google AI Studio API key (alongside **Gemini (agy)** via Antigravity CLI).
- Built-in agentic tool loop for Gemini API: file read/write/edit with diffs, directory listing, glob, grep, shell commands, permission modes (`Ask before changes`, `Accept edits`, `Plan`, `No permissions`), thinking/effort levels, conversation compaction, and cross-AI `delegate` subagents.
- Secure API key configuration in the **Settings** panel and first-run **Setup** screen (stored in VS Code's secret storage, with automatic fallback to `GEMINI_API_KEY` / `GOOGLE_API_KEY`).

### Changed
- Renamed the Antigravity CLI provider label from **Gemini** to **Gemini (agy)** to distinguish it clearly from **Gemini API**.

## [0.3.0] - 2026-12-17

### Added
- First public open-source release under the MIT license.
- Support for **Claude Code**, **OpenAI Codex**, **Gemini (Antigravity CLI)**, **Mistral Vibe**, and **OpenCode** (`opencode acp`) using your own local CLI subscriptions.
- First-run adaptive setup screen to choose enabled AIs and configure custom binary paths (`agentsCode.enabledProviders`, `agentsCode.*Path`).
- Settings panel with provider toggles, custom binary path configuration, CLI re-detection, and account management.
- Cross-AI subagent delegation (foreground and background) between enabled providers.
- Context & quota panel, mid-turn AI switching with conversation handoff, message queuing, edit & branch, `@` file mentions, and `/` commands.
