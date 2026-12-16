# Architecture

## Modules

| Path | Job |
| --- | --- |
| `bin/gemlive.js` | entry point |
| `src/cli.js` | flags, subcommands, chooses print or TUI |
| `src/print.js` | one shot mode |
| `src/agent.js` | turn loop, setup message, tool execution, usage, resume, compact |
| `src/live.js` | WebSocket client, close reasons, key scrubbing |
| `src/models.js` | model table |
| `src/tools.js` | tool declarations, permissions, directory scoping |
| `src/skills.js` | skills and custom commands |
| `src/commands.js` | slash commands |
| `src/sessions.js` | session files and replay text |
| `src/config.js` | user and project settings |
| `src/audio.js` | ffmpeg capture and decode, ffplay output |
| `src/tui/app.js` | layout, rendering, keys, clicks |
| `src/tui/input.js` | key, paste and mouse parsing |
| `src/tui/editor.js` | prompt editor and history |
| `src/tui/view.js` | transcript entries |
| `src/tui/markdown.js`, `text.js`, `theme.js` | markdown, width and sanitizing, colours |

## Flow

The TUI or print mode calls `Agent.send`. The agent builds a setup from the model and settings, opens or reuses a connection, sends `realtimeInput` and collects `serverContent` until the turn ends. Every recorded message is emitted as `message`.

A turn ends on `turnComplete` when no tool call is open. `interactionStatus: IN_PROGRESS` keeps it open. Audio only models (translate, transcribe) end after a quiet period. While a turn is open the client sends a short silent audio chunk every 5 seconds, because the server closes a session after 120 seconds without client input. A turn with no server traffic for 180 seconds, or 600 seconds while in progress, ends with an error.

## Protocol notes

- Endpoint: `v1beta.GenerativeService.BidiGenerateContent`.
- Chat models: `responseModalities: ["AUDIO"]` with `outputAudioTranscription`.
- Transcribe: `["TEXT"]`, results in `interimInputTranscription` and `inputTranscription`.
- Translate: `generationConfig.translationConfig.targetLanguageCode`.
- Thinking: uppercase levels on 4 Live and 3.8 Extended, lowercase on 3 Flash, `thinkingBudget` on 2.5, none on 3.8 Live.
- Function declarations are `BLOCKING` on 3.8 Live and on 4 Live at minimal thinking.

## Sessions

The `systemPrompt` setting is part of the system instruction of every chat connection. `/compact`, and `Agent.send` above 70% context, replace the history with one `summary` message.

Resumption handles are reused within two hours for the same model and session. Otherwise, and after an interrupt, rewind or shell command, the history is replayed inside the system instruction. Changing the setup reconnects.
