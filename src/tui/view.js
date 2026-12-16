import { renderMarkdown } from './markdown.js'
import { sanitize, truncate, wrap } from './text.js'

const TOOL_LABELS = { read_file: 'Read', list_dir: 'List', glob: 'Glob', grep: 'Grep', write_file: 'Write', edit_file: 'Edit', run_shell: 'Shell', use_skill: 'Skill' }
const STATUS_COLOURS = { pending: 'warn', running: 'warn', done: 'good', error: 'bad' }

export const toolLabel = (name) => TOOL_LABELS[name] || name

const prefixed = (lines, first, rest) => lines.map((line, index) => [index ? rest : first, ...line])

export function diffLines(text, max, limit) {
  const lines = sanitize(text).split('\n')
  const out = lines.slice(0, limit).map((line) => [{ text: truncate(line, max), fg: line.startsWith('+') ? 'good' : line.startsWith('-') ? 'bad' : 'code' }])
  if (lines.length > limit) out.push([{ text: `… ${lines.length - limit} more lines`, fg: 'dim' }])
  return out
}

export function renderEntry(entry, max, expanded) {
  const text = sanitize(entry.text)
  if (entry.role === 'user') {
    const lines = wrap([{ text, bg: 'panel' }], max - 3)
    return prefixed(lines, { text: ' › ', fg: 'accent', bg: 'panel', bold: true }, { text: '   ', bg: 'panel' })
  }
  if (entry.role === 'assistant') return prefixed(renderMarkdown(text, max - 2), { text: '● ', fg: 'accent' }, { text: '  ' })
  if (entry.role === 'show' || entry.role === 'summary' || entry.role === 'local') return renderMarkdown(text, max - 2).map((line) => [{ text: '  ' }, ...line])
  if (entry.role === 'heard') return prefixed(wrap([{ text }], max - 2), { text: '~ ', fg: 'accent' }, { text: '  ' })
  if (entry.role === 'thought') return prefixed(wrap([{ text, fg: 'dim', italic: true }], max - 2), { text: '∴ ', fg: 'faint' }, { text: '  ' })
  if (entry.role === 'error') return prefixed(wrap([{ text, fg: 'bad' }], max - 2), { text: '✗ ', fg: 'bad' }, { text: '  ' })
  if (entry.role === 'source') return [[{ text: '  ↗ ', fg: 'faint' }, { text: truncate(text, max - 4), fg: 'dim', underline: true }]]
  if (entry.role === 'tool') {
    const summary = sanitize(entry.summary || '').replace(/\n/g, ' ')
    const head = [
      { text: '● ', fg: STATUS_COLOURS[entry.status] || 'dim' },
      { text: toolLabel(entry.name), bold: true },
      { text: `(${truncate(summary, Math.max(8, max - 18))})`, fg: 'dim' },
      { text: expanded ? ' ▾' : ' ▸', fg: 'faint' },
    ]
    const result = sanitize(entry.result || '').split('\n').filter((line, i, all) => line || i < all.length - 1)
    const shown = expanded ? result : result.slice(0, entry.status === 'error' ? 3 : 1)
    const body = shown.flatMap((line) => (expanded ? wrap([{ text: line, fg: 'dim' }], max - 4) : [[{ text: truncate(line, max - 4), fg: entry.status === 'error' ? 'bad' : 'dim' }]]))
    if (result.length > shown.length) body.push([{ text: `+${result.length - shown.length} lines`, fg: 'faint' }])
    return [head, ...body.map((line, i) => [{ text: i ? '    ' : '  └ ', fg: 'faint' }, ...line])]
  }
  return wrap([{ text, fg: 'dim' }], max - 2).map((line) => [{ text: '  ' }, ...line])
}
