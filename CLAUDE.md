# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Absolute Rules

These rules override every other preference. No exception, ever.

1. ALWAYS invoke the `caveman` skill and the `ponytail` skill at the start of every session and before any work. Both, every time, without being asked.
2. ALWAYS invoke the `impeccable` skill when working on the TUI. Every time, without being asked.
3. NEVER write comments in any file. Not in JS, JSON, YAML, TOML, .env files or shell scripts. Zero comments. Docstrings are also forbidden. Code must be self documenting through naming. The shebang line in `bin/` is not a comment.
4. NEVER use an em-dash (the long dash character) anywhere: not in code, strings, UI copy, commit messages or documentation. Use a comma, a colon, parentheses, or a period instead.
5. No emoji in source files or user facing copy unless explicitly requested.
6. No decorative banner comments, no TODO comments, no "removed X" notes. Pending work belongs in TODO.md.
7. NEVER write hint text in the UI: no helper lines under inputs, no explanatory paragraphs under menus or panels, no notes that explain what something does. If a screen seems to need one, the UI/UX is at fault: fix the labels, layout or flow instead.
8. NEVER co-author yourself on anything: no `Co-Authored-By` trailer in commit messages, no "Generated with" line in pull requests, no AI credit in files or documentation.

## Project

`gemlive` is a terminal coding and chat agent on top of the Gemini Live API (bidirectional WebSocket). It aims for the feel of the Claude Code terminal: slash commands, tools with permissions, skills, sessions, stats, settings, extra working directories, and a mouse aware full screen TUI.

Read before working (keep them current):
- `ARCHITECTURE.md`: modules, data flow, protocol notes per model.
- `DESIGN.md`: TUI layout and theme tokens.
- `README.md`: install, commands, keys.
- `TODO.md`: what is left.

Business rules:
- Every Live model that generates a reply answers with audio only. The terminal shows the output transcription. Exact text (code, commands, tables) goes through the `show` tool or a file tool.
- Transcribe and translate models take audio input only.
- The API key comes from `GEMINI_API_KEY`, `GOOGLE_API_KEY` or the user config written by `/login`. Never put a key in the repository, in a session file, in a log or in an error message.
- File tools stay inside the working directory and directories added by the user.
- Writing files and running commands asks first, unless the permission mode says otherwise.
- Project settings (`.gemini-live/settings.json`) can never set the API key, the permission mode or allow rules.

## Memory

Project knowledge lives in `.claude/memory.db`, managed by the `sqlite-memory` skill.
Search it before architectural decisions. Never load it whole. Save reusable decisions after substantial work.

## Repository Layout

```
bin/        gemlive entry point
src/        client, agent, tools, skills, sessions, config, commands
src/tui/    screen rendering, input parsing, markdown, themes, app
test/       node:test suites, fake Live socket, no network
```

Full layout lives in ARCHITECTURE.md. Keep it in sync when adding modules.

## Tech Stack

| Layer | Choice |
| --- | --- |
| Runtime | Node.js 22+, ES modules |
| Transport | Built in `WebSocket`, raw Live API JSON protocol, no SDK |
| TUI | Own ANSI renderer, SGR mouse reporting, no framework |
| Audio | `ffmpeg` and `ffplay` when installed, optional |
| Storage | JSON files under `~/.gemini-live` (override with `GEMLIVE_HOME`) |
| Tests | `node:test`, `node:assert` |

Hard constraints:
- Zero runtime dependencies and no dev dependencies. No build step, no transpiler.
- Every new dependency needs a reason. Prefer the standard library.
- Async everywhere in the agent and tool paths.

## Conventions

- camelCase functions and variables, PascalCase classes, UPPER_SNAKE constants.
- Model facts (ids, modality, thinking, tool behaviour) live only in `src/models.js`.
- Slash commands live only in `src/commands.js`, tools only in `src/tools.js`.
- The agent emits events and never writes to the terminal. The TUI and print mode subscribe.
- All model and tool output is sanitized of terminal control sequences before it reaches the screen.

## Design

Calm and dense. One accent colour per theme, neutrals for everything else, thin rules instead of heavy boxes. Every click target also has a keyboard path. Full system in DESIGN.md, tokens in `src/tui/theme.js`.

## Commands

```
npm start
npm test
npm link
gemlive -p "prompt"
```

## Definition Of Done

A change is done when: tests pass, the TUI was driven in a real terminal, no key can leak to disk or screen, file access stays scoped, no comments exist, no em-dash exists, ARCHITECTURE.md reflects any new module, command or tool, and TODO.md is updated.
