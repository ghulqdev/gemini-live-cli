# gemlive

A terminal agent for the Gemini Live API: tools with permissions, skills, sessions, stats, settings, extra directories and a mouse aware TUI. Node 22+, no dependencies.

## Install

```powershell
npm link
```

```powershell
gemlive
```

On the first run type `/login` and paste your key with `Ctrl+V` or right click (stored in `~/.gemini-live/config.json`), or set `GEMINI_API_KEY`.

## Command line

```
gemlive [prompt]
  -p, --print            answer once and exit
  -c, --continue         continue the latest session in this directory
  -r, --resume <id>      resume a session
  -m, --model <id>       Live model
      --add-dir <path>   allow another directory
      --permission-mode  default, accept-edits, plan, bypass
      --yolo             bypass permissions
      --audio <file>     send an audio file
      --json             JSON output with -p
gemlive models | sessions | config [key] [value]
```

## In the TUI

| Area | Commands |
| --- | --- |
| Models | `/model`, `/think`, `/thoughts`, `/voice`, `/target` |
| Sessions | `/clear`, `/new`, `/resume`, `/sessions`, `/rename`, `/rewind`, `/compact`, `/system`, `/export`, `/copy` |
| Numbers | `/stats`, `/cost`, `/context`, `/status`, `/doctor`, `/swarm` |
| Settings | `/config`, `/theme`, `/permissions`, `/plan`, `/mouse`, `/search`, `/tools`, `/login`, `/logout` |
| Project | `/add-dir`, `/dirs`, `/init`, `/memory`, `/skills` |
| Media | `/mic`, `/speak`, `/audio <file>`, `/image <file> <prompt>` |

`/system <text>` sets a prompt that every session starts with, `/system` edits it, `/system clear` removes it. When the context passes 70% of the window, the conversation is compacted before the next prompt (`/config autoCompact off` disables this). The system prompt is sent on every connection, so compacting never drops it.

Prefixes: `!command` runs a shell command, `#note` appends to `GEMINI.md`, `@path` attaches a file.

Keys: `Enter` send, `Alt+Enter` or `Ctrl+J` new line, `Esc` interrupt, `Shift+Tab` permission mode, `Tab` complete, `Ctrl+O` expand tool output, `PgUp`/`PgDn` scroll, `Ctrl+C` twice to quit.

Clickable: the status bar (model, permission mode, thinking, context, tokens, mic, sound), the header (session, directory), menu rows, permission choices, tool calls, the input line.

Right click or `Ctrl+V` pastes. With the mouse on, hold `Shift` while dragging to select text, or use `/mouse off`.

## Skills and custom commands

Skills are `SKILL.md` folders in `.gemini-live/skills`, `.claude/skills` (project and added directories), `~/.gemini-live/skills` or `~/.claude/skills`. Run one with `/<name> <task>`, or the model loads it itself. Markdown files in a `commands` folder become slash commands, with `$ARGUMENTS` replaced.

## Models

| Model | Input | Output |
| --- | --- | --- |
| Gemini 4 Live, 3.8 Live, 3.8 Live Extended Thinking, 3 Flash Live, 2.5 Flash Native Audio | text, image, audio | transcript of speech |
| 4 Live Translate, 3.5 Live Translate | audio | translated transcript |
| Transcribe Live 1, 3.5 Transcribe Live | audio | transcript |

## Known limits

Observed against the API on 2026-12-16 with a test key:

- Reply models refuse the `TEXT` response modality, so what you read is a transcript. Exact text is printed through the `show` tool.
- 3.8 Live Extended Thinking greets fine but answers "a system error occurred" for requests that need reasoning, with or without tools.
- With asynchronous thinking (4 Live at low, medium or high, and 3.8 Extended), large file writes did not arrive. Use 3.8 Live, 3 Flash Live, or 4 Live at minimal for coding.
- Google Search grounding exceeded the key's quota, so `/search` is off by default.
- Clicks and wheel work through the current Windows console host (tested with the one bundled with VS Code). The older host built into Windows 10 does not deliver them to Node.

## Test

```powershell
npm test
```
