import { charWidth, graphemes, sanitize } from './text.js'

export class Editor {
  constructor(history = []) {
    this.history = history
    this.clear()
  }

  clear() {
    this.chars = []
    this.cursor = 0
    this.index = this.history.length
    this.draft = ''
  }

  get value() {
    return this.chars.join('')
  }

  get before() {
    return this.chars.slice(0, this.cursor).join('')
  }

  set(value, cursorText = value) {
    this.chars = graphemes(value)
    this.cursor = graphemes(cursorText).length
  }

  insert(text) {
    const added = graphemes(sanitize(text))
    this.chars.splice(this.cursor, 0, ...added)
    this.cursor += added.length
  }

  replaceBefore(length, text) {
    const head = this.before.slice(0, this.before.length - length) + text
    this.set(head + this.chars.slice(this.cursor).join(''), head)
  }

  lineStart(from = this.cursor) {
    return from > 0 ? this.chars.lastIndexOf('\n', from - 1) + 1 : 0
  }

  lineEnd() {
    const end = this.chars.indexOf('\n', this.cursor)
    return end < 0 ? this.chars.length : end
  }

  wordLeft() {
    let at = this.cursor
    while (at > 0 && /\s/.test(this.chars[at - 1])) at -= 1
    while (at > 0 && !/\s/.test(this.chars[at - 1])) at -= 1
    return at
  }

  wordRight() {
    let at = this.cursor
    while (at < this.chars.length && /\s/.test(this.chars[at])) at += 1
    while (at < this.chars.length && !/\s/.test(this.chars[at])) at += 1
    return at
  }

  remove(from, to) {
    this.chars.splice(from, to - from)
    this.cursor = from
  }

  remember(value) {
    if (value && this.history[this.history.length - 1] !== value) this.history.push(value)
    this.index = this.history.length
  }

  browse(step) {
    const next = this.index + step
    if (next < 0 || next > this.history.length) return
    if (this.index === this.history.length) this.draft = this.value
    this.index = next
    this.set(next === this.history.length ? this.draft : this.history[next])
  }

  key(name) {
    if (name === 'left') this.cursor = Math.max(0, this.cursor - 1)
    else if (name === 'right') this.cursor = Math.min(this.chars.length, this.cursor + 1)
    else if (name === 'ctrl-left') this.cursor = this.wordLeft()
    else if (name === 'ctrl-right') this.cursor = this.wordRight()
    else if (name === 'home' || name === 'ctrl-a') this.cursor = this.lineStart()
    else if (name === 'end' || name === 'ctrl-e') this.cursor = this.lineEnd()
    else if (name === 'backspace') {
      if (this.cursor > 0) this.remove(this.cursor - 1, this.cursor)
    } else if (name === 'delete') this.remove(this.cursor, Math.min(this.chars.length, this.cursor + 1))
    else if (name === 'ctrl-w' || name === 'ctrl-backspace') this.remove(this.wordLeft(), this.cursor)
    else if (name === 'ctrl-u') this.remove(this.lineStart(), this.cursor)
    else if (name === 'ctrl-k') this.remove(this.cursor, this.lineEnd())
    else if (name === 'newline') this.insert('\n')
    else if (name === 'up') {
      if (this.lineStart() === 0) this.browse(-1)
      else this.vertical(-1)
    } else if (name === 'down') {
      if (this.lineEnd() === this.chars.length) this.browse(1)
      else this.vertical(1)
    } else return false
    return true
  }

  vertical(step) {
    const start = this.lineStart()
    const column = this.cursor - start
    const target = step < 0 ? this.lineStart(start - 1) : this.lineEnd() + 1
    const end = this.chars.indexOf('\n', target)
    this.cursor = Math.min(target + column, end < 0 ? this.chars.length : end)
  }

  layout(max) {
    const rows = [{ cells: [], start: 0 }]
    let used = 0
    let cursor = null
    this.chars.forEach((char, index) => {
      if (index === this.cursor) cursor = { row: rows.length - 1, column: used }
      if (char === '\n') {
        rows.push({ cells: [], start: index + 1 })
        used = 0
        return
      }
      const size = charWidth(char)
      if (used + size > max) {
        rows.push({ cells: [], start: index })
        used = 0
        if (index === this.cursor) cursor = { row: rows.length - 1, column: 0 }
      }
      rows[rows.length - 1].cells.push({ char, size })
      used += size
    })
    cursor ||= { row: rows.length - 1, column: used }
    return { rows, cursor }
  }

  place(row, column, max) {
    const { rows } = this.layout(max)
    const target = rows[Math.max(0, Math.min(row, rows.length - 1))]
    let used = 0
    let index = 0
    while (index < target.cells.length && used + target.cells[index].size <= column) used += target.cells[index++].size
    this.cursor = target.start + index
  }
}
