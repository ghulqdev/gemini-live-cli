const CSI_KEYS = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end', Z: 'shift-tab' }
const TILDE_KEYS = { 1: 'home', 3: 'delete', 4: 'end', 5: 'pageup', 6: 'pagedown', 7: 'home', 8: 'end' }
const CONTROL = { '\r': 'enter', '\n': 'newline', '\t': 'tab', '\x7f': 'backspace', '\b': 'ctrl-backspace' }
const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'

export function mouseEvent(button, x, y, release) {
  if (button & 64) return { type: 'wheel', direction: button & 1 ? 1 : -1, x, y }
  if (release || button & 32) return null
  if ((button & 3) === 2) return { type: 'paste-request' }
  if ((button & 3) !== 0) return null
  return { type: 'click', x, y }
}

export function createParser(emit) {
  let buffer = ''
  let paste = null
  let timer = null

  const parse = () => {
    while (buffer) {
      if (paste !== null) {
        const end = buffer.indexOf(PASTE_END)
        if (end < 0) {
          const keep = PASTE_END.length - 1
          paste += buffer.slice(0, -keep)
          buffer = buffer.slice(-keep)
          return
        }
        emit({ type: 'paste', text: paste + buffer.slice(0, end) })
        buffer = buffer.slice(end + PASTE_END.length)
        paste = null
        continue
      }
      if (buffer.startsWith(PASTE_START)) {
        paste = ''
        buffer = buffer.slice(PASTE_START.length)
        continue
      }
      let match
      if ((match = buffer.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])/))) {
        const event = mouseEvent(Number(match[1]), Number(match[2]) - 1, Number(match[3]) - 1, match[4] === 'm')
        if (event) emit(event)
      } else if ((match = buffer.match(/^\x1b\[(?:(\d+)(?:;(\d+))?)?([A-DHFZ~u])/))) {
        const [, first, modifier, final] = match
        let name = final === '~' ? TILDE_KEYS[first] : CSI_KEYS[final]
        if (final === 'u' && first === '13') name = 'newline'
        if (name && Number(modifier) === 5) name = `ctrl-${name}`
        if (name) emit({ type: 'key', name })
      } else if ((match = buffer.match(/^\x1bO([A-DHF])/))) {
        emit({ type: 'key', name: CSI_KEYS[match[1]] })
      } else if (buffer === '\x1b' || /^\x1b(\[[<\d;]*|O)$/.test(buffer)) {
        return
      } else if ((match = buffer.match(/^\x1b[\r\n]/))) {
        emit({ type: 'key', name: 'newline' })
      } else if ((match = buffer.match(/^\x1b\x7f/))) {
        emit({ type: 'key', name: 'ctrl-backspace' })
      } else if (buffer[0] === '\x1b') {
        match = ['\x1b']
        emit({ type: 'key', name: 'escape' })
      } else if (CONTROL[buffer[0]]) {
        match = [buffer[0]]
        emit({ type: 'key', name: CONTROL[buffer[0]] })
      } else if (buffer.charCodeAt(0) < 27) {
        match = [buffer[0]]
        emit({ type: 'key', name: `ctrl-${String.fromCharCode(buffer.charCodeAt(0) + 96)}` })
      } else if (buffer.charCodeAt(0) < 32) {
        match = [buffer[0]]
      } else {
        match = buffer.match(/^[^\x00-\x1f\x7f]+/)
        emit({ type: 'text', text: match[0] })
      }
      buffer = buffer.slice(match[0].length)
    }
  }

  return (chunk) => {
    clearTimeout(timer)
    buffer += chunk
    parse()
    if (buffer && paste === null) {
      timer = setTimeout(() => {
        if (buffer === '\x1b') emit({ type: 'key', name: 'escape' })
        buffer = ''
      }, 40)
    }
  }
}
