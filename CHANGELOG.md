# Changelog

All notable changes to **Agents Code** will be documented in this file.

## [0.3.0] - 2026-12-17

### Added
- First public open-source release under the MIT license.
- Support for **Claude Code**, **OpenAI Codex**, **Gemini (Antigravity CLI)**, **Mistral Vibe**, and **OpenCode** (`opencode acp`) using your own local CLI subscriptions.
- First-run adaptive setup screen to choose enabled AIs and configure custom binary paths (`agentsCode.enabledProviders`, `agentsCode.*Path`).
- Settings panel with provider toggles, custom binary path configuration, CLI re-detection, and account management.
- Cross-AI subagent delegation (foreground and background) between enabled providers.
- Context & quota panel, mid-turn AI switching with conversation handoff, message queuing, edit & branch, `@` file mentions, and `/` commands.
