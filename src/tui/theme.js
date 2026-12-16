const theme = (accent, text, dim, faint, good, bad, warn, code, panel, selected) => ({ accent, text, dim, faint, good, bad, warn, code, panel, selected })

export const THEMES = {
  ember: theme('#e08a5b', '#e8e4de', '#9a948b', '#55514b', '#8fbf7f', '#e5746b', '#e2bb6a', '#d8c3a5', '#26231f', '#3a332c'),
  ocean: theme('#5fb3d9', '#dce6ec', '#8798a3', '#46545e', '#7ccfa4', '#e8737d', '#e4c46c', '#a9d3e8', '#1b242b', '#27404e'),
  forest: theme('#8cc265', '#e2e8dc', '#909a87', '#4c5545', '#8cc265', '#df7d6d', '#d9b85f', '#c2d6a6', '#20261d', '#33402a'),
  violet: theme('#b39af2', '#e6e2f0', '#948da8', '#514b63', '#85caa0', '#ec7896', '#e0bd70', '#cfc0f5', '#23202e', '#39324d'),
  paper: theme('#a24f1f', '#24211d', '#69635a', '#b9b2a6', '#3f7a35', '#b03a30', '#8a6300', '#6b4a22', '#ece7de', '#e2d6c4'),
  mono: theme(null, null, null, null, null, null, null, null, null, null),
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(';')

export function paint(spans, name, colour = !process.env.NO_COLOR) {
  const palette = THEMES[name] || THEMES.ember
  let out = ''
  for (const span of spans) {
    if (!span.text) continue
    const codes = []
    if (span.bold) codes.push('1')
    if (span.italic) codes.push('3')
    if (span.underline) codes.push('4')
    if (span.inverse) codes.push('7')
    if (colour) {
      const fg = palette[span.fg || 'text']
      const bg = span.bg && palette[span.bg]
      if (fg) codes.push(`38;2;${rgb(fg)}`)
      else if (span.fg === 'dim' || span.fg === 'faint') codes.push('2')
      if (bg) codes.push(`48;2;${rgb(bg)}`)
      else if (span.bg === 'selected') codes.push('7')
    }
    out += codes.length ? `\x1b[${codes.join(';')}m${span.text}\x1b[0m` : span.text
  }
  return out
}
