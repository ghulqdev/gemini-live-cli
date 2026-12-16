const segmenter = new Intl.Segmenter()
const ZERO = /^[\p{Mn}\p{Me}\p{Cf}]+$/u
const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]|\p{Emoji_Presentation}|️/u

export function sanitize(text) {
  return String(text ?? '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    .replace(/[\x00-\x09\x0B-\x1F\x7F-\x9F‪-‮⁦-⁩]/g, '')
}

export const graphemes = (text) => Array.from(segmenter.segment(text), (s) => s.segment)

export const charWidth = (cluster) => (ZERO.test(cluster) ? 0 : WIDE.test(cluster) ? 2 : 1)

export const width = (text) => (/^[\x20-\x7E]*$/.test(text) ? text.length : graphemes(text).reduce((sum, c) => sum + charWidth(c), 0))

export const spansWidth = (spans) => spans.reduce((sum, span) => sum + width(span.text), 0)

export function truncate(text, max) {
  if (width(text) <= max) return text
  let out = ''
  let used = 0
  for (const cluster of graphemes(text)) {
    if (used + charWidth(cluster) > max - 1) break
    out += cluster
    used += charWidth(cluster)
  }
  return max > 0 ? `${out}…` : ''
}

export function clipSpans(spans, max) {
  const out = []
  let used = 0
  for (const span of spans) {
    const size = width(span.text)
    if (used + size <= max) {
      out.push(span)
      used += size
      continue
    }
    out.push({ ...span, text: truncate(span.text, max - used) })
    break
  }
  return out
}

export function wrap(spans, max, indent = '') {
  const lines = [[]]
  let used = 0
  const limit = Math.max(8, max)
  const push = (text, style) => {
    const line = lines[lines.length - 1]
    const last = line[line.length - 1]
    if (last && last.style === style) last.text += text
    else line.push({ ...style, style, text })
    used += width(text)
  }
  const newline = (soft) => {
    lines.push([])
    used = 0
    if (soft && indent) push(indent, {})
  }
  for (const span of spans) {
    const { text, ...style } = span
    for (const token of text.split(/(\n| +)/)) {
      if (!token) continue
      if (token === '\n') {
        newline(false)
        continue
      }
      const size = width(token)
      if (used + size <= limit) {
        push(token, style)
        continue
      }
      if (/^ +$/.test(token)) {
        newline(true)
        continue
      }
      if (used > indent.length && size <= limit - indent.length) {
        newline(true)
        push(token, style)
        continue
      }
      for (const cluster of graphemes(token)) {
        if (used + charWidth(cluster) > limit) newline(true)
        push(cluster, style)
      }
    }
  }
  return lines.map((line) => line.map(({ style, ...span }) => span))
}
