import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { startMicrophone } from '../audio.js'
import { COMMANDS, allCommands, runCommand } from '../commands.js'
import { home, readJson, writeJson, PERMISSION_MODES } from '../config.js'
import { saveSession, sessionTitle } from '../sessions.js'
import { thinkingChoice } from '../models.js'
import { resolveInside, ruleFor, runShell } from '../tools.js'
import { Editor } from './editor.js'
import { createParser } from './input.js'
import { THEMES, paint } from './theme.js'
import { clipSpans, sanitize, spansWidth, truncate, width, wrap } from './text.js'
import { diffLines, renderEntry, toolLabel } from './view.js'

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const SAFE_WHILE_BUSY = /^\/(help|stats|cost|context|status|theme|copy|dirs|memory|mic|mouse|exit|quit)\b/
const HISTORY_LIMIT = 300

const row = (spans = [], regions = []) => ({ spans, regions })

export class App {
  constructor({ agent, stdin = process.stdin, stdout = process.stdout }) {
    Object.assign(this, { agent, stdin, stdout })
    this.historyFile = path.join(home(), 'history.json')
    this.editor = new Editor(readJson(this.historyFile, []))
    this.entries = []
    this.expanded = new Set()
    this.expandAll = false
    this.scroll = 0
    this.queue = []
    this.menu = null
    this.permission = null
    this.secret = null
    this.completionIndex = 0
    this.dismissed = null
    this.state = 'ready'
    this.stopMic = null
    this.screen = []
    this.regions = []
    this.frame = 0
    this.pending = false
    this.quitArmed = 0
    this.working = false
  }

  get size() {
    return { columns: Math.max(30, this.stdout.columns || 80), rows: Math.max(10, this.stdout.rows || 24) }
  }

  get busy() {
    return Boolean(this.agent.turn) || this.working
  }

  start() {
    this.bindAgent()
    this.reload()
    this.stdin.setRawMode?.(true)
    this.stdin.setEncoding('utf8')
    this.parser = createParser((event) => this.handle(event))
    this.onData = (chunk) => this.parser(chunk)
    this.onResize = () => {
      this.screen = []
      this.render()
    }
    this.stdin.on('data', this.onData)
    this.stdout.on('resize', this.onResize)
    this.stdout.write('\x1b[?1049h\x1b[?2004h\x1b[?25l\x1b[2J')
    this.restore = () => this.stdout.write('\x1b[?1006l\x1b[?1000l\x1b[?2004l\x1b[?25h\x1b[?1049l')
    process.once('exit', this.restore)
    this.applyMouse()
    this.ticker = setInterval(() => {
      if (!this.busy && !this.stopMic) return
      this.frame += 1
      this.render()
    }, 100)
    this.render()
    return new Promise((resolve) => (this.resolveExit = resolve))
  }

  exit() {
    if (this.closed) return
    this.closed = true
    this.stopMic?.()
    this.agent.interrupt()
    this.permission?.resolve('no')
    this.agent.disconnect()
    saveSession(this.agent.session)
    clearInterval(this.ticker)
    this.stdin.off('data', this.onData)
    this.stdout.off('resize', this.onResize)
    this.stdin.setRawMode?.(false)
    this.stdin.pause()
    this.restore()
    process.off('exit', this.restore)
    this.resolveExit?.()
  }

  applyMouse() {
    this.mouseOn = this.agent.config.get('mouse')
    this.stdout.write(this.mouseOn ? '\x1b[?1000h\x1b[?1006h' : '\x1b[?1006l\x1b[?1000l')
  }

  bindAgent() {
    const { agent } = this
    agent.on('message', (entry) => {
      this.entries.push(entry)
      this.render()
    })
    for (const event of ['text', 'thought', 'interim', 'heard', 'update', 'usage']) agent.on(event, () => this.render())
    agent.on('source', (web) => this.addEntry('source', web.title ? `${web.title}  ${web.uri}` : web.uri))
    agent.on('state', (state) => {
      this.state = state
      this.render()
    })
    agent.on('notice', (text) => this.notify(text))
    agent.on('done', () => {
      this.state = 'ready'
      this.stopMic?.()
      this.stopMic = null
      this.render()
      setImmediate(() => this.drain())
    })
    agent.approve = (request, signal) => new Promise((resolve) => {
      const done = (answer) => {
        signal.removeEventListener('abort', abort)
        this.permission = null
        this.render()
        resolve(answer)
      }
      const abort = () => done('no')
      signal.addEventListener('abort', abort, { once: true })
      this.permission = { request, index: 0, resolve: done }
      this.stdout.write('\x07')
      this.render()
    })
  }

  addEntry(role, text) {
    this.entries.push({ role, text })
    this.render()
  }

  show(text) {
    this.scroll = 0
    this.addEntry('local', text)
  }

  notify(text) {
    this.addEntry('info', text)
  }

  reload() {
    this.entries = [...this.agent.session.messages]
    this.expanded.clear()
    this.scroll = 0
    this.refresh()
  }

  refresh() {
    if (this.parser && this.mouseOn !== this.agent.config.get('mouse')) this.applyMouse()
    this.screen = []
    this.render()
  }

  themes() {
    return Object.keys(THEMES)
  }

  prefill(text) {
    this.editor.set(text)
    this.render()
  }

  copy(text) {
    this.stdout.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`)
    if (process.platform !== 'win32') return
    const child = spawn('clip.exe', { stdio: ['pipe', 'ignore', 'ignore'] })
    child.on('error', () => {})
    child.stdin.end(Buffer.from(`﻿${text}`, 'utf16le'))
  }

  pick(title, items) {
    this.menu?.resolve(null)
    return new Promise((resolve) => {
      const done = (value) => {
        this.menu = null
        this.render()
        resolve(value)
      }
      this.menu = { title, items, filter: '', index: Math.max(0, items.findIndex((i) => i.active)), resolve: done }
      this.render()
    })
  }

  askSecret(label) {
    this.secret?.resolve(null)
    this.editor.clear()
    return new Promise((resolve) => {
      const done = (value) => {
        this.secret = null
        this.editor.clear()
        this.render()
        resolve(value)
      }
      this.secret = { label, resolve: done }
      this.render()
    })
  }

  async pasteClipboard() {
    const text = (await this.readClipboard()).replace(/[\r\n]+$/, '')
    if (text && !this.closed) this.handle({ type: 'paste', text })
  }

  readClipboard() {
    if (process.platform !== 'win32') return Promise.resolve('')
    return new Promise((resolve) => {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      let text = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (data) => (text += data))
      child.on('error', () => resolve(''))
      child.on('close', () => resolve(text))
    })
  }

  secretKey(event) {
    if (event.type === 'text' || event.type === 'paste') this.editor.insert(event.text.trim())
    else if (event.name === 'enter') return this.secret.resolve(this.editor.value)
    else if (event.name === 'escape' || event.name === 'ctrl-c') return this.secret.resolve(null)
    else if (!['up', 'down', 'newline'].includes(event.name)) this.editor.key(event.name)
    this.render()
  }

  async prompt(text, display) {
    await this.agent.send(text, { display })
  }

  async toggleMic() {
    if (this.stopMic) {
      this.stopMic()
      this.stopMic = null
      this.agent.endAudio()
      return
    }
    const turn = await this.agent.startAudio()
    if (this.agent.turn !== turn) return
    try {
      this.stopMic = startMicrophone(this.agent.config.get('microphone'), (chunk) => this.agent.sendAudio(chunk), (error) => {
        this.stopMic = null
        this.agent.finish(error)
      })
    } catch (error) {
      this.agent.finish(error)
    }
    this.render()
  }

  async submit(line) {
    const text = line.trim()
    if (!text) return
    this.editor.remember(/^\/login\b/.test(text) ? '' : text)
    try {
      writeJson(this.historyFile, this.editor.history.slice(-HISTORY_LIMIT))
    } catch {}
    this.editor.clear()
    this.scroll = 0
    if (this.busy && !SAFE_WHILE_BUSY.test(text)) {
      this.queue.push(text)
      return this.render()
    }
    await this.execute(text)
  }

  async execute(text) {
    try {
      if (text.startsWith('/') && !/^\/[^\s/]*\//.test(text)) await runCommand(this, text)
      else if (text.startsWith('!')) await this.shell(text.slice(1).trim())
      else if (text.startsWith('#')) this.remember(text.slice(1).trim())
      else await this.agent.send(text)
    } catch (error) {
      this.addEntry('error', error.message)
    }
    this.render()
  }

  async drain() {
    while (!this.busy && this.queue.length && !this.closed) await this.execute(this.queue.shift())
  }

  async shell(command) {
    if (!command) return
    const entry = { role: 'tool', name: 'run_shell', args: { command }, summary: command, status: 'running', result: '', at: Date.now() }
    this.agent.session.messages.push(entry)
    this.entries.push(entry)
    this.expanded.add(entry)
    this.working = true
    this.shellAbort = new AbortController()
    this.render()
    entry.result = await runShell(command, this.agent.cwd, this.shellAbort.signal)
    entry.status = /\[exit 0\]$/.test(entry.result) ? 'done' : 'error'
    this.working = false
    this.agent.session.resume = null
    this.agent.disconnect()
    saveSession(this.agent.session)
    setImmediate(() => this.drain())
  }

  remember(note) {
    if (!note) return
    const file = resolveInside(this.agent.toolContext, 'GEMINI.md')
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    fs.writeFileSync(file, `${existing}${existing && !existing.endsWith('\n') ? '\n' : ''}- ${note}\n`)
    this.agent.disconnect()
    this.notify('Added to GEMINI.md')
  }

  completions() {
    if (this.secret) return null
    const before = this.editor.before
    if (this.dismissed === this.editor.value) return null
    let match = before.match(/^\/([^\s/]*)$/)
    if (match) {
      const all = allCommands(this.agent)
      const starts = all.filter((c) => c.name.startsWith(match[1]))
      const items = [...starts, ...all.filter((c) => !starts.includes(c) && c.name.includes(match[1]))]
      return items.length ? { kind: 'command', length: before.length, items: items.map((c) => ({ value: `/${c.name}`, label: `/${c.name}`, detail: c.description })) } : null
    }
    match = before.match(/^\/([\w-]+) (\S*)$/)
    if (match) {
      const values = allCommands(this.agent).some((c) => c.name === match[1]) ? this.commandValues(match[1]) : []
      const items = values.filter((v) => v.includes(match[2]) && v !== match[2])
      return items.length ? { kind: 'argument', length: match[2].length, items: items.map((v) => ({ value: v, label: v, detail: '' })) } : null
    }
    match = before.match(/(?:^|\s)@([^\s"]*)$/)
    if (match) {
      const items = this.files(match[1])
      return items.length ? { kind: 'file', length: match[1].length, items: items.map((v) => ({ value: v, label: v, detail: '' })) } : null
    }
    return null
  }

  commandValues(name) {
    return Object.hasOwn(COMMANDS, name) ? COMMANDS[name].complete?.(this) || [] : []
  }

  files(partial) {
    const slash = partial.lastIndexOf('/')
    const folder = partial.slice(0, slash + 1)
    const prefix = partial.slice(slash + 1).toLowerCase()
    try {
      return fs.readdirSync(resolveInside(this.agent.toolContext, folder || '.'), { withFileTypes: true })
        .filter((e) => e.name.toLowerCase().startsWith(prefix) && !e.name.includes(' ') && (prefix.startsWith('.') || !e.name.startsWith('.')))
        .slice(0, 50)
        .map((e) => folder + e.name + (e.isDirectory() ? '/' : ''))
        .filter((v) => v !== partial)
    } catch {
      return []
    }
  }

  accept(completion, index, run) {
    const item = completion.items[index]
    if (!item) return
    this.completionIndex = 0
    if (completion.kind === 'command') {
      if (run) return this.submit(item.value)
      this.editor.set(`${item.value} `)
    } else {
      this.editor.replaceBefore(completion.length, item.value)
      if (run && completion.kind === 'argument') return this.submit(this.editor.value)
    }
    this.render()
  }

  cycleMode() {
    const current = this.agent.config.get('permissionMode')
    const modes = PERMISSION_MODES.filter((m) => m !== 'bypass' || current === 'bypass')
    this.agent.config.set('permissionMode', modes[(modes.indexOf(current) + 1) % modes.length])
    this.render()
  }

  handle(event) {
    if (this.closed) return
    if (event.type === 'click') return this.click(event)
    if (event.type === 'wheel') return this.wheel(event.direction)
    if (event.type === 'paste-request' || (event.type === 'key' && event.name === 'ctrl-v')) return this.pasteClipboard()
    if (this.permission) return this.permissionKey(event)
    if (this.secret) return this.secretKey(event)
    if (this.menu) return this.menuKey(event)
    if (event.type === 'text' || event.type === 'paste') {
      this.editor.insert(event.text)
      this.completionIndex = 0
      return this.render()
    }
    this.key(event.name)
  }

  key(name) {
    const completion = this.completions()
    if (name === 'ctrl-c') return this.interruptOrQuit()
    if (name === 'ctrl-d' && !this.editor.value) return this.exit()
    if (name === 'ctrl-l') return this.refresh()
    if (name === 'ctrl-o') {
      this.expandAll = !this.expandAll
      this.expanded.clear()
      return this.render()
    }
    if (name === 'pageup') return this.wheel(-1, this.size.rows - 8)
    if (name === 'pagedown') return this.wheel(1, this.size.rows - 8)
    if (name === 'shift-tab') return this.cycleMode()
    if (name === 'escape') {
      if (completion) this.dismissed = this.editor.value
      else if (this.shellAbort && this.working) this.shellAbort.abort()
      else if (this.stopMic) return this.toggleMic()
      else if (this.agent.turn) {
        this.queue = []
        this.agent.interrupt()
      } else this.editor.clear()
      return this.render()
    }
    if (completion) {
      const count = completion.items.length
      const index = Math.min(this.completionIndex, count - 1)
      if (name === 'up' || name === 'down') {
        this.completionIndex = (index + (name === 'up' ? count - 1 : 1)) % count
        return this.render()
      }
      if (name === 'tab') return this.accept(completion, index, false)
      if (name === 'enter') {
        const exact = completion.kind === 'command' && completion.items.find((i) => i.value === this.editor.value)
        if (exact) return this.submit(this.editor.value)
        return this.accept(completion, index, completion.kind !== 'file')
      }
    }
    if (name === 'enter') {
      if (this.editor.before.endsWith('\\')) {
        this.editor.key('backspace')
        this.editor.insert('\n')
        return this.render()
      }
      return this.submit(this.editor.value)
    }
    this.editor.key(name)
    this.completionIndex = 0
    this.render()
  }

  interruptOrQuit() {
    if (this.permission) this.permission.resolve('no')
    if (this.working) this.shellAbort?.abort()
    else if (this.agent.turn) {
      this.queue = []
      this.agent.interrupt()
    } else if (this.editor.value) this.editor.clear()
    else if (Date.now() - this.quitArmed < 2000) return this.exit()
    else this.quitArmed = Date.now()
    this.render()
    setTimeout(() => !this.closed && this.render(), 2100).unref()
  }

  permissionChoices() {
    const { name, args } = this.permission.request
    return [
      { value: 'yes', label: 'Yes', key: 'y' },
      { value: 'always', label: `Always allow ${truncate(sanitize(ruleFor(name, args)).replace(/\n/g, ' '), 40)}`, key: 'a' },
      { value: 'no', label: 'No', key: 'n' },
    ]
  }

  permissionKey(event) {
    const choices = this.permissionChoices()
    const pending = this.permission
    if (event.type === 'text') {
      const choice = choices.find((c) => c.key === event.text.toLowerCase())
      if (choice) pending.resolve(choice.value)
      return
    }
    if (event.type !== 'key') return
    if (event.name === 'up') pending.index = (pending.index + 2) % 3
    else if (event.name === 'down' || event.name === 'tab') pending.index = (pending.index + 1) % 3
    else if (event.name === 'enter') return pending.resolve(choices[pending.index].value)
    else if (event.name === 'escape') return pending.resolve('no')
    else if (event.name === 'ctrl-c') return this.interruptOrQuit()
    else if (event.name === 'pageup' || event.name === 'pagedown') return this.wheel(event.name === 'pageup' ? -1 : 1, 10)
    this.render()
  }

  menuItems() {
    const needle = this.menu.filter.toLowerCase()
    return this.menu.items.filter((i) => `${i.label} ${i.value}`.toLowerCase().includes(needle))
  }

  menuKey(event) {
    const { menu } = this
    const items = this.menuItems()
    const count = Math.max(1, items.length)
    if (event.type === 'text' || event.type === 'paste') {
      menu.filter += sanitize(event.text)
      menu.index = 0
    } else if (event.name === 'escape' || event.name === 'ctrl-c') return menu.resolve(null)
    else if (event.name === 'enter' || event.name === 'tab') return menu.resolve(items[Math.min(menu.index, count - 1)] || null)
    else if (event.name === 'up') menu.index = (menu.index + count - 1) % count
    else if (event.name === 'down') menu.index = (menu.index + 1) % count
    else if (event.name === 'backspace') menu.filter = menu.filter.slice(0, -1)
    this.render()
  }

  wheel(direction, amount = 3) {
    if (this.menu) return this.menuKey({ type: 'key', name: direction < 0 ? 'up' : 'down' })
    this.scroll = Math.max(0, Math.min(this.maxScroll || 0, this.scroll - direction * Math.max(1, amount)))
    this.render()
  }

  click({ x, y }) {
    const region = this.regions.find((r) => r.y === y && x >= r.from && x < r.to)
    if (region) region.action(x)
    this.render()
  }

  command(line) {
    if (this.permission || this.secret) return
    this.menu?.resolve(null)
    if (this.busy && !SAFE_WHILE_BUSY.test(line)) return
    this.execute(line)
  }

  transcript(max) {
    const out = []
    const add = (entry, live) => {
      const open = this.expandAll !== this.expanded.has(entry)
      const lines = renderEntry(entry, max, open)
      const toggle = entry.role === 'tool' && !live ? () => (this.expanded.has(entry) ? this.expanded.delete(entry) : this.expanded.add(entry)) : null
      if (out.length && entry.role !== 'source') out.push(row())
      for (const spans of lines) out.push(row(spans, toggle ? [{ from: 0, to: max + 2, action: toggle }] : []))
    }
    for (const entry of this.entries) add(entry)
    const turn = this.agent.turn
    if (turn) {
      if (turn.interim) add({ role: 'heard', text: turn.interim }, true)
      else if (turn.heard) add({ role: 'heard', text: turn.heard }, true)
      if (turn.thought && this.agent.config.get('thoughts')) add({ role: 'thought', text: turn.thought }, true)
      if (turn.reply) add({ role: 'assistant', text: turn.reply }, true)
    }
    return out
  }

  banner(max) {
    const line = (label, value) => row([{ text: `  ${label.padEnd(11)}`, fg: 'dim' }, { text: truncate(value, max - 13) }])
    return [
      row([{ text: '  ◆ ', fg: 'accent' }, { text: 'gemlive', bold: true }]),
      row(),
      line('model', this.agent.model.label),
      line('directory', this.agent.cwd),
      line('skills', String(this.agent.skills.length)),
      line('api key', this.agent.config.apiKey() ? 'set' : 'not set'),
    ]
  }

  header(columns) {
    const title = truncate(sanitize(sessionTitle(this.agent.session)).replace(/\n/g, ' '), Math.floor(columns / 2))
    const left = [{ text: ' ◆ ', fg: 'accent' }, { text: 'gemlive', bold: true }, { text: '  ' }, { text: title === 'empty' ? 'new session' : title, fg: 'dim' }]
    const directory = truncate(this.agent.cwd, Math.max(0, columns - spansWidth(left) - 3))
    const gap = Math.max(1, columns - spansWidth(left) - width(directory) - 1)
    return row([...left, { text: ' '.repeat(gap) }, { text: directory, fg: 'faint' }], [
      { from: 3, to: spansWidth(left), action: () => this.command('/resume') },
      { from: spansWidth(left) + gap, to: columns, action: () => this.command('/dirs') },
    ])
  }

  statusBar(columns) {
    const { agent } = this
    const mode = agent.config.get('permissionMode')
    const think = thinkingChoice(agent.model, agent.config.get('think'))
    const context = Math.min(100, Math.round((agent.session.usage.context / agent.model.window) * 100))
    const items = [
      { text: agent.model.label, fg: 'accent', action: () => this.command('/model') },
      { text: mode, fg: mode === 'bypass' ? 'bad' : mode === 'default' ? 'dim' : 'warn', action: () => this.cycleMode() },
      think && { text: `think ${think}`, fg: 'dim', action: () => this.command('/think') },
      { text: `ctx ${context}%`, fg: context > 80 ? 'warn' : 'dim', action: () => this.command('/context') },
      { text: `${agent.session.usage.total.toLocaleString('en-US')} tok`, fg: 'dim', action: () => this.command('/stats') },
      { text: this.stopMic ? '● rec' : 'mic', fg: this.stopMic ? 'bad' : 'dim', action: () => this.toggleMic().catch((error) => this.addEntry('error', error.message)) },
      { text: agent.config.get('speak') ? 'sound on' : 'sound off', fg: 'dim', action: () => this.command('/speak') },
    ].filter(Boolean)
    const spans = [{ text: ' ' }]
    const regions = []
    let used = 1
    for (const item of items) {
      const size = width(item.text)
      if (used + size + 1 > columns) break
      spans.push({ text: item.text, fg: item.fg })
      regions.push({ from: used, to: used + size, action: item.action })
      used += size
      spans.push({ text: '  ·  ', fg: 'faint' })
      used += 5
    }
    spans.pop()
    const note = Date.now() - this.quitArmed < 2000 ? 'Ctrl+C again to exit' : ''
    if (note && used + width(note) < columns) spans.push({ text: ' '.repeat(columns - used + 5 - width(note) - 1) }, { text: note, fg: 'warn' })
    return row(clipSpans(spans, columns), regions)
  }

  activity(columns) {
    const out = []
    if (this.busy && !this.permission) {
      const elapsed = this.agent.turn ? `${Math.floor((Date.now() - this.agent.turn.started) / 1000)}s` : ''
      const label = this.stopMic ? 'listening' : this.working ? 'running' : this.state === 'connecting' ? 'connecting' : 'working'
      out.push(row(
        [{ text: ` ${SPINNER[this.frame % SPINNER.length]} `, fg: 'accent' }, { text: `${label}  ${elapsed}`, fg: 'dim' }, { text: '  stop', fg: 'faint', underline: true }],
        [{ from: 0, to: columns, action: () => this.key('escape') }],
      ))
    }
    for (const text of this.queue.slice(-3)) {
      out.push(row([{ text: ` ⤷ ${truncate(sanitize(text).replace(/\n/g, ' '), columns - 4)}`, fg: 'dim' }]))
    }
    return out
  }

  permissionPanel(columns, available) {
    const { request, index } = this.permission
    const head = row([{ text: ' ? ', fg: 'warn', bold: true }, { text: `Allow ${toolLabel(request.name)}`, bold: true }, { text: `  ${truncate(sanitize(String(request.args.path || '')), columns - 24)}`, fg: 'dim' }])
    const body = request.name === 'run_shell'
      ? wrap([{ text: sanitize(request.preview), fg: 'code' }], columns - 4)
      : diffLines(request.preview, columns - 4, Math.max(3, available - 6))
    const room = Math.max(1, available - 5)
    const shown = body.slice(0, room)
    if (body.length > room) shown[room - 1] = [{ text: `… ${body.length - room + 1} more lines`, fg: 'warn' }]
    const choices = this.permissionChoices().map((choice, i) => row(
      [{ text: i === index ? ' › ' : '   ', fg: 'accent' }, { text: ` ${choice.label} `, bg: i === index ? 'selected' : undefined }, { text: ` ${choice.key}`, fg: 'faint' }],
      [{ from: 0, to: columns, action: () => this.permission?.resolve(choice.value) }],
    ))
    return [row([{ text: '─'.repeat(columns), fg: 'warn' }]), head, ...shown.map((spans) => row([{ text: '   ' }, ...spans])), ...choices]
  }

  list(items, index, columns, limit, choose) {
    const start = Math.max(0, Math.min(index - Math.floor(limit / 2), items.length - limit))
    const labelWidth = Math.min(Math.floor(columns * 0.55), Math.max(0, ...items.map((i) => width(sanitize(i.label)))))
    return items.slice(start, start + limit).map((item, offset) => {
      const position = start + offset
      const selected = position === index
      const label = truncate(sanitize(item.label).replace(/\n/g, ' '), labelWidth)
      const detail = truncate(sanitize(item.detail || '').replace(/\n/g, ' '), Math.max(0, columns - labelWidth - 8))
      return row(
        [
          { text: selected ? ' › ' : '   ', fg: 'accent' },
          { text: ` ${label}${' '.repeat(Math.max(0, labelWidth - width(label)))} `, bg: selected ? 'selected' : undefined, fg: item.active ? 'accent' : 'text', bold: item.active },
          { text: `  ${detail}`, fg: 'dim' },
        ],
        [{ from: 0, to: columns, action: () => choose(position) }],
      )
    })
  }

  composer(columns, available) {
    const indent = this.secret ? this.secret.label.length + 4 : 3
    const inner = columns - indent - 1
    this.inputWidth = inner
    const { rows, cursor } = this.editor.layout(inner)
    const limit = Math.max(1, Math.min(8, available))
    const start = Math.max(0, Math.min(cursor.row - limit + 1, rows.length - limit))
    const colour = this.agent.config.get('permissionMode') === 'bypass' ? 'bad' : this.agent.config.get('permissionMode') === 'default' ? 'faint' : 'warn'
    const rule = row([{ text: '─'.repeat(columns), fg: colour }])
    const bang = this.editor.value.startsWith('!')
    const lines = rows.slice(start, start + limit).map((line, offset) => {
      const index = start + offset
      const inline = /^\/login /.test(this.editor.value)
      const cells = line.cells.map((c, i) => (this.secret || (inline && (index > 0 || i >= 7)) ? { ...c, char: '•' } : c))
      const mark = this.secret ? ` ${this.secret.label} › ` : bang ? ' ! ' : ' › '
      const spans = [{ text: index === 0 ? mark : ' '.repeat(mark.length), fg: bang ? 'warn' : 'accent', bold: true }]
      let used = 0
      let before = ''
      let under = ' '
      let after = ''
      for (const cell of cells) {
        if (index === cursor.row && used === cursor.column) under = cell.char
        else if (index === cursor.row && used > cursor.column) after += cell.char
        else before += cell.char
        used += cell.size
      }
      spans.push({ text: before })
      if (index === cursor.row && !this.menu) spans.push({ text: under, inverse: true }, { text: after })
      else if (index === cursor.row) spans.push({ text: under === ' ' ? '' : under }, { text: after })
      return row(spans, [{ from: 0, to: columns, action: (x) => this.editor.place(index, Math.max(0, x - indent), inner) }])
    })
    return [rule, ...lines, rule]
  }

  compose() {
    const { columns, rows } = this.size
    const max = columns - 2
    const status = this.statusBar(columns)
    const header = this.header(columns)
    const space = rows - 2
    let bottom = []
    if (this.permission) bottom = this.permissionPanel(columns, Math.max(8, space - 3))
    else {
      const composer = this.composer(columns, Math.floor(space / 3))
      let popup = []
      if (this.menu) {
        const items = this.menuItems()
        this.menu.index = Math.max(0, Math.min(this.menu.index, items.length - 1))
        const limit = Math.max(3, Math.min(12, space - composer.length - 3))
        popup = [
          row([{ text: ` ${this.menu.title}`, bold: true, fg: 'accent' }, { text: this.menu.filter ? `  ${this.menu.filter}` : '' }, { text: '   ✕', fg: 'dim' }], [{ from: 0, to: columns, action: () => this.menu?.resolve(null) }]),
          ...this.list(items, this.menu.index, columns, limit, (i) => this.menu?.resolve(items[i])),
        ]
      } else {
        const completion = this.completions()
        if (completion) {
          this.completionIndex = Math.min(this.completionIndex, completion.items.length - 1)
          popup = this.list(completion.items, this.completionIndex, columns, Math.max(1, Math.min(8, space - composer.length - 2)), (i) => this.accept(completion, i, completion.kind !== 'file'))
        }
      }
      bottom = [...this.activity(columns), ...popup, ...composer]
    }
    bottom = bottom.slice(-space)
    const height = space - bottom.length
    const body = this.transcript(max)
    const content = body.length ? body : this.banner(max)
    if (this.scroll && this.lastLength && content.length > this.lastLength) this.scroll += content.length - this.lastLength
    this.lastLength = content.length
    this.maxScroll = Math.max(0, content.length - height)
    this.scroll = Math.min(this.scroll, this.maxScroll)
    const end = content.length - this.scroll
    const visible = content.slice(Math.max(0, end - height), end)
    while (visible.length < height) visible.push(row())
    if (this.scroll && height > 0) {
      const label = ` ↓ ${this.scroll} more `
      visible[height - 1] = row([{ text: ' '.repeat(Math.max(0, columns - width(label) - 1)) }, { text: label, bg: 'selected' }], [{ from: 0, to: columns, action: () => (this.scroll = 0) }])
    }
    return [header, ...visible, ...bottom, status]
  }

  render() {
    if (this.closed || !this.parser || this.pending) return
    this.pending = true
    setImmediate(() => {
      this.pending = false
      if (!this.closed) this.draw()
    })
  }

  draw() {
    const { columns, rows } = this.size
    const lines = this.compose().slice(0, rows)
    const theme = this.agent.config.get('theme')
    this.regions = lines.flatMap((line, y) => line.regions.map((region) => ({ ...region, y })))
    let out = ''
    for (let y = 0; y < rows; y += 1) {
      const painted = paint(clipSpans(lines[y]?.spans || [], columns), theme)
      if (this.screen[y] === painted) continue
      this.screen[y] = painted
      out += `\x1b[${y + 1};1H\x1b[2K${painted}`
    }
    if (out) this.stdout.write(`\x1b[?2026h${out}\x1b[?2026l`)
  }
}

