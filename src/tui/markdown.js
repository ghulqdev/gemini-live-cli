import { sanitize, truncate, width, wrap } from './text.js'

export function inline(text, base = {}) {
  const spans = []
  const pattern = /(`[^`\n]+`)|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)|(?<![\w*])\*([^*\n]+)\*(?![\w*])/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) spans.push({ ...base, text: text.slice(last, match.index) })
    if (match[1]) spans.push({ ...base, text: match[1].slice(1, -1), fg: 'code' })
    else if (match[2]) spans.push({ ...base, text: match[2], bold: true })
    else if (match[3]) spans.push({ ...base, text: match[3], underline: true }, { ...base, text: ` (${match[4]})`, fg: 'dim' })
    else spans.push({ ...base, text: match[5], italic: true })
    last = match.index + match[0].length
  }
  if (last < text.length) spans.push({ ...base, text: text.slice(last) })
  return spans
}

function tableLines(rows, max) {
  const cells = rows.filter((row) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(row)).map((row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim().replace(/\*\*|`/g, '')))
  const columns = Math.max(...cells.map((r) => r.length))
  const sizes = Array.from({ length: columns }, (_, i) => Math.max(...cells.map((r) => width(r[i] || ''))))
  while (sizes.reduce((a, b) => a + b + 3, 0) > max && Math.max(...sizes) > 4) sizes[sizes.indexOf(Math.max(...sizes))] -= 1
  return cells.map((row, index) => sizes.flatMap((size, i) => {
    const value = truncate(row[i] || '', size)
    return [{ text: value + ' '.repeat(Math.max(0, size - width(value))), bold: index === 0 }, { text: i < columns - 1 ? ' │ ' : '', fg: 'faint' }]
  }))
}

export function renderMarkdown(source, max, base = {}) {
  const lines = sanitize(source).split('\n')
  const out = []
  let fence = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const marker = line.match(/^\s*(```|~~~)\s*(\S*)/)
    if (marker && (!fence || marker[1] === fence)) {
      if (!fence) {
        fence = marker[1]
        if (marker[2]) out.push([{ text: '  ', fg: 'faint' }, { text: marker[2], fg: 'dim' }])
      } else fence = null
      continue
    }
    if (fence) {
      for (const part of wrap([{ text: line, fg: 'code' }], max - 2)) out.push([{ text: '▏ ', fg: 'faint' }, ...part])
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows = [line]
      while (/^\s*\|.*\|\s*$/.test(lines[i + 1] || '')) rows.push(lines[++i])
      out.push(...tableLines(rows, max))
      continue
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      out.push(...wrap(inline(heading[2], { bold: true, fg: 'accent' }), max))
      continue
    }
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
      out.push([{ text: '─'.repeat(Math.min(max, 40)), fg: 'faint' }])
      continue
    }
    const item = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/)
    if (item) {
      const bullet = /\d/.test(item[2]) ? `${item[2]} ` : '• '
      const indent = ' '.repeat(item[1].length + bullet.length)
      out.push(...wrap([{ text: item[1] + bullet, fg: 'accent' }, ...inline(item[3], base)], max, indent))
      continue
    }
    if (line.startsWith('>')) {
      for (const part of wrap(inline(line.replace(/^>\s?/, ''), { fg: 'dim' }), max - 2)) out.push([{ text: '▏ ', fg: 'faint' }, ...part])
      continue
    }
    out.push(...wrap(inline(line, base), max))
  }
  return out
}
