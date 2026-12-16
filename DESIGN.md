# Design

## Layout

Top to bottom: header (session, directory), transcript, activity line and queued prompts, popup (completion or picker), prompt between two rules, status bar. A permission request replaces the prompt.

## Tokens

Defined per theme in `src/tui/theme.js`: `accent`, `text`, `dim`, `faint`, `good`, `bad`, `warn`, `code`, `panel`, `selected`. Themes: ember (default), ocean, forest, violet, paper (light), mono. `NO_COLOR` is honoured.

## Rules

- The rule colour around the prompt shows the permission mode: faint for default, warn for accept-edits and plan, bad for bypass.
- Status is colour plus shape or word, never colour alone.
- Every click target has a key or command equivalent.
- No helper text.
