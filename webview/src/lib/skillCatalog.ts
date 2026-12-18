export interface CatalogSkill {
  id: string;
  name: string;
  description: string;
  tag: string;
  /** Official brand/skill SVG path(s) on a 24x24 viewBox, or 'claude' for Anthropic official skills. */
  logoKind: 'claude' | 'svg';
  svgPath?: string;
  color: string;
  content: string;
}

export type CavemanMode = 'lite' | 'full' | 'ultra';

export const CAVEMAN_MODES: { id: CavemanMode; label: string; hint: string }[] = [
  { id: 'lite', label: 'Lite', hint: 'Short & natural, no fluff' },
  { id: 'full', label: 'Full', hint: 'Classic caveman (~75% fewer tokens)' },
  { id: 'ultra', label: 'Ultra', hint: 'Max compression, symbols → ✗ ✓' },
];

export function cavemanContent(mode: CavemanMode = 'full'): string {
  const modeRule =
    mode === 'lite'
      ? 'Active intensity: `lite` — Keep grammar mostly intact, drop all filler, greetings, and hedging. Short direct sentences.'
      : mode === 'ultra'
        ? 'Active intensity: `ultra` — Maximum compression. Abbreviate aggressively, use telegraphic fragments and symbols (`→`, `✗`, `✓`).'
        : 'Active intensity: `full` — Classic caveman. Drop articles (a, an, the), filler, and pleasantries. Short telegraphic fragments.';

  return `# Caveman Mode

Respond terse like smart caveman. All technical substance stay. Only fluff die.

## ${modeRule}

## Rules
- Drop articles (a, an, the), filler (just, really, basically, actually, simply), pleasantries (Sure!, Happy to help!, Great question!), and hedging.
- Short fragments. Telegraphic. Direct.
- **NEVER** alter or abbreviate code blocks, symbol names, file paths, CLI commands, stack traces, or exact error messages.
- Technical accuracy 100% preserved. If unsure, say what missing.
- Intensity levels: \`lite\` (short natural), \`full\` (classic caveman), \`ultra\` (max compression, symbols/arrows \`→\` \`✗\` \`✓\`).

## Example
Bad: "Sure! I would be happy to help you fix that bug. Basically, the issue is that the variable was undefined in src/app.ts."
Good: "Bug in \`src/app.ts\`: variable undefined before init. Fix:"`;
}

export function parseCavemanMode(content: string): CavemanMode {
  const m = /Active intensity:\s*`?(lite|full|ultra)`?/i.exec(content);
  return (m?.[1]?.toLowerCase() as CavemanMode) ?? 'full';
}

export const SKILL_CATALOG: CatalogSkill[] = [
  {
    id: 'caveman',
    name: 'Caveman',
    description: 'Ultra-concise replies (~75% fewer tokens). Drops fluff while keeping code, paths, and technical accuracy intact.',
    tag: 'Popular',
    logoKind: 'svg',
    color: '#f59e0b',
    // Flame / spark icon
    svgPath: 'M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z',
    content: cavemanContent('full'),
  },
  {
    id: 'frontend-design',
    name: 'Frontend Design',
    description: 'Anthropic official skill for distinctive, production-grade UIs with strong hierarchy, typography, and polish.',
    tag: 'Official',
    logoKind: 'claude',
    color: '#d97757',
    content: `# Frontend Design

Build distinctive, production-grade interfaces that avoid generic templates.

## Guidelines
- **Design Direction**: Commit to a clear aesthetic (typography pairing, cohesive palette, intentional spacing, atmospheric depth).
- **Hierarchy & Layout**: Establish strong visual hierarchy with deliberate contrast, alignment, and breathing room. Avoid cluttered cards or uniform grids.
- **Motion & States**: Add purposeful micro-interactions, smooth transitions, hover/focus-visible states, and clean loading/empty/error states.
- **Code Quality**: Use semantic HTML, accessible contrast and ARIA labels, and CSS variables matching the project's theme tokens.`,
  },
  {
    id: 'skill-creator',
    name: 'Skill Creator',
    description: 'Anthropic official meta-skill for designing and writing clean, well-triggered SKILL.md agent skills.',
    tag: 'Official',
    logoKind: 'claude',
    color: '#d97757',
    content: `# Skill Creator

Guide creation of effective, modular \`SKILL.md\` skills.

## Structure
Every skill lives in \`<skills-dir>/<skill-slug>/SKILL.md\` with YAML frontmatter:
\`\`\`markdown
---
name: my-skill
description: Clear trigger description: what it does and when the AI should activate it.
---
\`\`\`

## Best Practices
- **Concise Metadata**: \`name\` and \`description\` are indexed at startup; make the trigger conditions crystal clear.
- **Progressive Disclosure**: Keep \`SKILL.md\` focused on core workflow, rules, and concrete examples. Put large references in sibling files only if needed.
- **Actionable Steps**: Prefer numbered workflows, checklists, and explicit constraints over vague advice.`,
  },
  {
    id: 'code-reviewer',
    name: 'Code Reviewer',
    description: 'Reviews diffs and files for bugs, edge cases, security issues, and maintainability with line-referenced feedback.',
    tag: 'Quality',
    logoKind: 'svg',
    color: '#10a37f',
    // Eye / review icon
    svgPath: 'M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    content: `# Code Reviewer

Review changes thoroughly before approving.

## Checklist
1. **Correctness**: Off-by-one errors, null/undefined handling, race conditions, async error propagation.
2. **Security**: Untrusted input validation, injection, auth/permission checks, secret exposure.
3. **Edge Cases**: Empty inputs, large payloads, concurrent updates, partial failures.
4. **Maintainability**: Duplicated logic, overly complex functions, missing error context.

## Output Format
- Group findings by severity: **Critical**, **Warning**, **Suggestion**.
- Reference exact \`file:line\` and explain *why* it matters plus a concrete fix.
- Do not nitpick formatting already handled by linters.`,
  },
  {
    id: 'test-engineer',
    name: 'Test Engineer',
    description: 'Writes thorough unit and integration tests matching the repo framework, covering edge cases and failure paths.',
    tag: 'Testing',
    logoKind: 'svg',
    color: '#4c8df6',
    // Flask / test icon
    svgPath: 'M10 2v7.527a2 2 0 0 1-.211.896L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.069-10.127A2 2 0 0 1 14 9.527V2M8.5 2h7M7 16h10',
    content: `# Test Engineer

Write reliable, high-signal tests using the project's existing test runner and conventions.

## Principles
- Test **behavior and contracts**, not implementation details.
- Cover happy path, boundary conditions, empty/invalid inputs, and error/timeout paths.
- Keep tests isolated and deterministic (no flaky timers, no shared mutable state, clean mocks).
- Always run the test suite after writing tests and verify every case passes.`,
  },
  {
    id: 'debugger',
    name: 'Debugger',
    description: 'Systematic root-cause debugging: reproduce, isolate, inspect state/logs, form hypothesis, verify fix.',
    tag: 'Debug',
    logoKind: 'svg',
    color: '#ef4444',
    // Bug icon
    svgPath: 'M8 2l1.88 1.88M14.12 3.88L16 2M9 7.13v-1a3.003 3.003 0 1 1 6 0v1M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6M12 20v-9M6.53 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4',
    content: `# Systematic Debugger

Never guess-and-patch. Find the root cause first.

## Workflow
1. **Reproduce**: Confirm the exact steps, inputs, and observed vs expected output.
2. **Isolate**: Narrow down the failing module, function, and state transition.
3. **Inspect**: Read the actual code and logs; check assumptions (env, types, async order, cache).
4. **Fix & Verify**: Apply the minimal root-cause fix and run tests/repro to confirm it resolves the issue without regressions.`,
  },
  {
    id: 'refactor-clean',
    name: 'Refactor & Clean',
    description: 'Simplifies complex functions, removes duplication, and improves readability without changing external behavior.',
    tag: 'Clean',
    logoKind: 'svg',
    color: '#8b5cf6',
    // Wand / clean icon
    svgPath: 'M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8L19 13M17.8 6.2L19 5M3 21l9-9M12.2 6.2L11 5',
    content: `# Refactor & Clean

Improve code clarity and structure while keeping external behavior identical.

## Rules
- Extract duplicated logic into a single well-named helper.
- Flatten deep nesting with early returns.
- Keep functions small and single-purpose.
- Preserve all public APIs, edge-case guards, and existing tests.
- Run typecheck and tests after refactoring to prove behavior is unchanged.`,
  },
  {
    id: 'security-audit',
    name: 'Security Audit',
    description: 'Audits code for injection, auth bypass, secret leaks, XSS, SSRF, and unsafe dependencies.',
    tag: 'Security',
    logoKind: 'svg',
    color: '#1fa59b',
    // Lock / shield icon
    svgPath: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4',
    content: `# Security Audit

Inspect code and configuration for security vulnerabilities.

## Focus Areas
- **Injection**: SQL, command/shell, path traversal, template, and header injection.
- **Auth & Access Control**: Missing auth checks, IDOR, privilege escalation, weak session/token handling.
- **Client-Side**: XSS (\`innerHTML\`, unsanitized markdown/HTML), CSRF, open redirects.
- **Secrets & Data**: Hardcoded keys, sensitive data in logs, insecure storage, SSRF.`,
  },
];
