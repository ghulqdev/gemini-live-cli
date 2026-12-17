import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { CHUNK_BYTES, Player } from './audio.js'
import { LiveConnection, scrubSecrets } from './live.js'
import { findModel, thinkingChoice, thinkingConfig } from './models.js'
import { createSession, freshHandle, historyText, saveSession } from './sessions.js'
import { loadSkills } from './skills.js'
import { TOOLS, declarations, permissionFor, resolveInside, ruleFor } from './tools.js'

const MEMORY_FILES = ['GEMINI.md', 'CLAUDE.md']
const AUTO_COMPACT_AT = 0.7

export function readProjectMemory(cwd) {
  for (const name of MEMORY_FILES) {
    try {
      return { name, text: fs.readFileSync(path.join(cwd, name), 'utf8').slice(0, 24000) }
    } catch {}
  }
  return null
}

export function expandMentions(text, context) {
  const attached = []
  for (const match of text.matchAll(/(?:^|\s)@("[^"]+"|[^\s"]+)/g)) {
    const name = match[1].replace(/^"|"$/g, '').replace(/[,.;:!?)]+$/, '')
    try {
      const file = resolveInside(context, name)
      const stat = fs.statSync(file)
      if (stat.isFile() && stat.size < 200000) attached.push(`<file path="${name}">\n${fs.readFileSync(file, 'utf8')}\n</file>`)
      else if (stat.isDirectory()) attached.push(`<directory path="${name}">\n${fs.readdirSync(file).join('\n')}\n</directory>`)
    } catch {}
  }
  return attached.length ? `${text}\n\n${attached.join('\n\n')}` : text
}

export class Agent extends EventEmitter {
  constructor({ config, cwd, session, WebSocketImpl, settleMs = 8000, idleMs = 3500, stallMs = 180000, workingStallMs = 600000, keepAliveMs = 5000 }) {
    super()
    Object.assign(this, { config, cwd, WebSocketImpl, settleMs, idleMs, stallMs, workingStallMs, keepAliveMs })
    this.player = new Player()
    this.connection = null
    this.signature = ''
    this.turn = null
    this.approve = async () => 'no'
    this.useSession(session || createSession(cwd, config.get('model')))
  }

  useSession(session) {
    this.disconnect()
    this.session = session
    this.refreshSkills()
  }

  get model() {
    return findModel(this.session.model) || findModel(this.config.get('model'))
  }

  get dirs() {
    return [...new Set([...this.config.get('dirs'), ...this.session.dirs])]
  }

  get toolContext() {
    return { cwd: this.cwd, dirs: this.dirs, skills: this.skills, signal: this.turn?.abort.signal }
  }

  refreshSkills() {
    this.skills = loadSkills(this.cwd, this.dirs)
  }

  setModel(model) {
    this.session.model = model.id
    this.disconnect()
  }

  addDir(dir) {
    const absolute = path.resolve(this.cwd, dir)
    if (!fs.statSync(absolute, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Not a directory: ${dir}`)
    if (!this.session.dirs.includes(absolute)) this.session.dirs.push(absolute)
    this.refreshSkills()
    this.disconnect()
    return absolute
  }

  setCwd(dir) {
    const absolute = path.resolve(this.cwd, dir)
    if (!fs.statSync(absolute, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Not a directory: ${dir}`)
    this.cwd = absolute
    this.session.cwd = absolute
    this.refreshSkills()
    this.disconnect()
    return absolute
  }

  disconnect() {
    this.connection?.close()
    this.connection = null
    this.signature = ''
  }

  usesTools() {
    return this.config.get('tools')
  }

  instructions() {
    const memory = readProjectMemory(this.cwd)
    const mode = this.config.get('permissionMode')
    const parts = [
      'You are gemlive, a coding and chat agent running in the user terminal. Your speech is transcribed to text on screen, so keep spoken replies short and plain.',
      this.usesTools() ? 'Never read code, commands or long lists aloud: print them with the show tool, or write them to files with the file tools, and do not repeat aloud what you already showed. Use tools to inspect the project instead of guessing. Call a tool straight away instead of announcing that you will.' : 'You have no local tools in this conversation: you cannot read or change files or run commands.',
      `Working directory: ${this.cwd}\nPlatform: ${process.platform}\nToday: ${new Date().toDateString()}`,
    ]
    if (this.dirs.length) parts.push(`Additional directories:\n${this.dirs.join('\n')}`)
    if (mode === 'plan') parts.push('Plan mode is on. Do not change anything. Investigate and present a plan with the show tool.')
    if (this.skills.length && this.usesTools()) parts.push(`Skills available through use_skill:\n${this.skills.map((s) => `${s.name}: ${s.description.slice(0, 160)}`).join('\n').slice(0, 8000)}`)
    if (memory) parts.push(`Project instructions from ${memory.name}:\n${memory.text}`)
    const custom = this.config.get('systemPrompt')
    if (custom) parts.push(`System prompt set by the user, follow it:\n${custom}`)
    return parts.join('\n\n')
  }

  buildSetup() {
    const model = this.model
    const config = this.config
    const setup = { model: `models/${model.id}`, sessionResumption: {} }
    if (model.mode === 'transcribe') {
      return { ...setup, generationConfig: { responseModalities: ['TEXT'] }, inputAudioTranscription: {} }
    }
    const generationConfig = { responseModalities: ['AUDIO'] }
    Object.assign(setup, { generationConfig, outputAudioTranscription: {}, inputAudioTranscription: {} })
    if (model.mode === 'translate') {
      generationConfig.translationConfig = { targetLanguageCode: config.get('target'), echoTargetLanguage: true }
      return setup
    }
    generationConfig.speechConfig = { voiceConfig: { prebuiltVoiceConfig: { voiceName: config.get('voice') } } }
    const thinking = thinkingConfig(model, config.get('think'), config.get('thoughts'))
    if (thinking) generationConfig.thinkingConfig = thinking
    if (config.get('compression')) setup.contextWindowCompression = { slidingWindow: {} }
    setup.systemInstruction = { parts: [{ text: this.instructions() }] }
    const tools = []
    if (this.usesTools()) {
      const think = thinkingChoice(model, config.get('think'))
      tools.push({ functionDeclarations: declarations(model.blocking?.(think) ? 'BLOCKING' : undefined, this.skills.length > 0) })
    }
    if (config.get('search')) tools.push({ googleSearch: {} })
    if (tools.length) setup.tools = tools
    return setup
  }

  async ensureConnection() {
    const apiKey = this.config.apiKey()
    if (!apiKey) throw new Error('No API key. Run /login <key> or set GEMINI_API_KEY.')
    const setup = this.buildSetup()
    const signature = JSON.stringify([setup.model, this.session.id])
    const fingerprint = JSON.stringify(setup)
    if (this.connection?.open && this.signature === fingerprint) return
    this.disconnect()
    const handle = freshHandle(this.session, signature)
    const attempt = async (resumeHandle) => {
      const body = { ...setup }
      if (resumeHandle) body.sessionResumption = { handle: resumeHandle }
      else {
        const history = historyText(this.session)
        if (history && body.systemInstruction) {
          body.systemInstruction = { parts: [...body.systemInstruction.parts, { text: `Conversation so far, continue from here:\n${history}` }] }
        }
      }
      const connection = new LiveConnection({
        apiKey,
        setup: body,
        WebSocketImpl: this.WebSocketImpl,
        onMessage: (message) => this.receive(message),
        onClose: (error) => this.closed(connection, error),
      })
      this.emit('state', 'connecting')
      await connection.connect()
      return connection
    }
    try {
      this.connection = await attempt(handle)
    } catch (error) {
      if (!handle) throw error
      this.session.resume = null
      this.connection = await attempt(null)
    }
    this.signature = fingerprint
    this.resumeSignature = signature
  }

  closed(connection, error) {
    if (this.connection !== connection) return
    this.connection = null
    this.signature = ''
    if (this.turn) this.finish(error)
    else this.emit('state', 'offline')
  }

  record(message) {
    const entry = { ...message, at: Date.now() }
    this.session.messages.push(entry)
    this.emit('message', entry)
    return entry
  }

  begin() {
    if (this.turn) throw new Error('A reply is still running')
    const turn = { abort: new AbortController(), reply: '', thought: '', heard: '', interim: '', started: Date.now(), calls: 0, awaiting: false, timer: null, inputOpen: false }
    turn.done = new Promise((resolve) => (turn.resolve = resolve))
    this.turn = turn
    this.watch()
    turn.keepAlive = setInterval(() => {
      if (!turn.inputOpen && this.model.mode === 'chat') this.sendSilence()
    }, this.keepAliveMs)
    this.emit('start')
    return turn
  }

  needsCompact() {
    return !this.compacting && this.config.get('autoCompact') && this.session.usage.context > this.model.window * AUTO_COMPACT_AT
  }

  async send(text, { display, images = [] } = {}) {
    if (this.model.mode !== 'chat') throw new Error(`${this.model.label} takes audio only. Use /mic or /audio <file>.`)
    if (!this.turn && this.needsCompact() && (await this.summarize())) this.emit('notice', 'Context compacted')
    const turn = this.begin()
    try {
      const content = expandMentions(text, this.toolContext)
      await this.ensureConnection()
      if (this.turn !== turn) return turn.done
      this.record({ role: 'user', text: display ?? text })
      for (const image of images) this.connection.send({ realtimeInput: { video: image } })
      this.connection.send({ realtimeInput: { text: content } })
      this.emit('state', 'waiting')
    } catch (error) {
      this.finish(error)
    }
    return turn.done
  }

  async startAudio() {
    const turn = this.begin()
    turn.inputOpen = true
    try {
      await this.ensureConnection()
      this.emit('state', 'listening')
    } catch (error) {
      this.finish(error)
    }
    return turn
  }

  sendAudio(chunk) {
    if (!this.turn?.inputOpen || !this.connection?.open) return
    this.connection.send({ realtimeInput: { audio: { data: chunk.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } })
  }

  endAudio() {
    const turn = this.turn
    if (!turn?.inputOpen) return
    const silence = Buffer.alloc(CHUNK_BYTES)
    for (let i = 0; i < 10; i += 1) this.sendAudio(silence)
    turn.inputOpen = false
    this.connection?.send({ realtimeInput: { audioStreamEnd: true } })
    this.emit('state', 'waiting')
    this.arm(this.idleMs * 3)
  }

  async sendAudioBuffer(pcm, label) {
    const turn = await this.startAudio()
    if (this.turn !== turn) return turn.done
    this.record({ role: 'info', text: `audio: ${label}` })
    for (let i = 0; i < pcm.length && this.turn === turn; i += CHUNK_BYTES) {
      this.sendAudio(pcm.subarray(i, i + CHUNK_BYTES))
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    if (this.turn === turn) this.endAudio()
    return turn.done
  }

  sendSilence() {
    if (!this.connection?.open) return
    this.connection.send({ realtimeInput: { audio: { data: Buffer.alloc(CHUNK_BYTES).toString('base64'), mimeType: 'audio/pcm;rate=16000' } } })
  }

  watch() {
    const turn = this.turn
    if (!turn) return
    clearTimeout(turn.stall)
    turn.stall = setTimeout(() => {
      if (this.turn !== turn) return
      if (turn.calls || turn.inputOpen) return this.watch()
      this.disconnect()
      this.session.resume = null
      this.finish(turn.reply ? undefined : new Error('No response from the server. Try again or switch with /model.'))
    }, turn.working ? this.workingStallMs : this.stallMs)
  }

  arm(ms) {
    const turn = this.turn
    if (!turn) return
    clearTimeout(turn.timer)
    turn.timer = setTimeout(() => {
      if (this.turn === turn && !turn.inputOpen && !turn.calls) this.finish()
    }, ms)
  }

  receive(message) {
    if (message.sessionResumptionUpdate?.resumable && message.sessionResumptionUpdate.newHandle) {
      this.session.resume = { handle: message.sessionResumptionUpdate.newHandle, at: Date.now(), signature: this.resumeSignature }
    }
    if (message.usageMetadata) this.countUsage(message.usageMetadata)
    if (message.goAway) this.emit('notice', `Server closes this connection in ${message.goAway.timeLeft || 'a moment'}, the next prompt resumes it.`)
    const turn = this.turn
    if (!turn) return
    this.watch()
    if (message.toolCall) {
      clearTimeout(turn.timer)
      for (const call of message.toolCall.functionCalls) this.runTool(turn, call)
    }
    const content = message.serverContent
    if (!content) return
    if (content.interimInputTranscription?.text) {
      turn.interim = content.interimInputTranscription.text
      this.emit('interim', turn.interim)
    }
    if (content.inputTranscription?.text) {
      turn.heard += content.inputTranscription.text
      turn.interim = ''
      this.emit('heard', turn.heard)
    }
    for (const part of content.modelTurn?.parts || []) {
      turn.awaiting = false
      if (part.inlineData && this.config.get('speak')) this.player.write(Buffer.from(part.inlineData.data, 'base64'))
      if (part.text) {
        turn.thought += part.text
        this.emit('thought', turn.thought)
      }
    }
    if (content.outputTranscription?.text) {
      turn.awaiting = false
      turn.reply += content.outputTranscription.text
      this.emit('text', turn.reply)
    }
    for (const chunk of content.groundingMetadata?.groundingChunks || []) {
      if (chunk.web?.uri) this.emit('source', chunk.web)
    }
    if (content.interrupted) this.player.stop()
    if (content.turnComplete && turn.inputOpen) {
      this.flush(turn)
      this.emit('text', '')
    } else if (content.turnComplete && content.interactionStatus === 'IN_PROGRESS') {
      if (turn.reply && !/\s$/.test(turn.reply)) turn.reply += ' '
      turn.working = true
      clearTimeout(turn.timer)
      this.watch()
    } else if (content.turnComplete) {
      turn.working = false
      if (!turn.calls && (content.interactionStatus === 'IDLE' || !turn.awaiting)) return this.finish()
      this.arm(this.settleMs)
    } else if (this.model.mode !== 'chat' && !turn.inputOpen) {
      this.arm(this.idleMs)
    } else if (turn.timer && !turn.calls && !turn.working) {
      this.arm(this.settleMs * 4)
    }
  }

  countUsage(meta) {
    const add = (target) => {
      target.input += meta.promptTokenCount || 0
      target.output += meta.responseTokenCount || 0
      target.thoughts += meta.thoughtsTokenCount || 0
      target.total += meta.totalTokenCount || 0
    }
    add(this.session.usage)
    this.session.usage.context = meta.totalTokenCount || this.session.usage.context
    this.session.byModel[this.model.id] ||= { input: 0, output: 0, thoughts: 0, total: 0 }
    add(this.session.byModel[this.model.id])
    this.emit('usage', this.session.usage)
  }

  flush(turn) {
    const { heard, thought, reply } = turn
    Object.assign(turn, { heard: '', thought: '', reply: '', interim: '' })
    if (heard) this.record({ role: this.model.mode === 'chat' ? 'user' : 'heard', text: heard.trim() })
    if (thought && this.config.get('thoughts')) this.record({ role: 'thought', text: thought.trim() })
    if (reply) this.record({ role: 'assistant', text: reply.trim() })
  }

  async runTool(turn, call) {
    turn.calls += 1
    const name = call.name
    const args = call.args || {}
    this.flush(turn)
    let entry
    let response
    try {
      const tool = TOOLS[name]
      if (!tool) throw new Error(`Unknown tool ${name}`)
      if (name === 'show') {
        entry = this.record({ role: 'show', text: String(args.markdown || '') })
        response = { output: 'shown to the user' }
      } else {
        entry = this.record({ role: 'tool', name, args, summary: String(tool.summary(args) ?? ''), status: 'pending', result: '' })
        let decision = permissionFor(name, args, { mode: this.config.get('permissionMode'), allow: this.config.get('allow') })
        if (decision === 'ask') {
          const answer = await this.ask({ name, args, preview: tool.preview?.(args) || '' }, turn)
          if (answer === 'always') {
            this.config.set('allow', [...new Set([...this.config.get('allow'), ruleFor(name, args)])])
          }
          decision = answer === 'no' ? 'deny' : 'allow'
        }
        if (turn.abort.signal.aborted) return
        if (decision === 'deny') throw new Error(this.config.get('permissionMode') === 'plan' ? 'Plan mode forbids changes' : 'The user declined this action')
        entry.status = 'running'
        this.emit('update', entry)
        this.session.usage.toolCalls += 1
        entry.result = await tool.run(args, { ...this.toolContext, signal: turn.abort.signal })
        entry.status = 'done'
        response = { output: entry.result }
      }
    } catch (error) {
      const text = scrubSecrets(error.message)
      if (entry) Object.assign(entry, { status: 'error', result: text })
      response = { error: text }
    }
    if (entry) this.emit('update', entry)
    if (this.turn !== turn) return
    turn.calls -= 1
    turn.awaiting = true
    try {
      this.connection.send({ toolResponse: { functionResponses: [{ id: call.id, name, response }] } })
      if (!turn.calls && !turn.working) this.arm(this.settleMs * 8)
    } catch (error) {
      this.finish(error)
    }
  }

  ask(request, turn) {
    const previous = this.asking || Promise.resolve()
    const next = previous.then(() => (turn.abort.signal.aborted ? 'no' : this.approve(request, turn.abort.signal)))
    this.asking = next.catch(() => 'no')
    return next
  }

  finish(error) {
    const turn = this.turn
    if (!turn) return
    this.turn = null
    clearTimeout(turn.timer)
    clearTimeout(turn.stall)
    clearInterval(turn.keepAlive)
    this.flush(turn)
    this.player.end()
    const elapsed = Date.now() - turn.started
    this.session.usage.turns += 1
    this.session.usage.apiMs += elapsed
    if (error) {
      const hint = /quota/i.test(error.message) && this.model.mode === 'chat' && this.config.get('search')
      const text = hint ? `${error.message} Google Search may be outside your quota: /search off.` : error.message
      this.record({ role: 'error', text: scrubSecrets(text) })
    }
    try {
      saveSession(this.session)
    } catch (saveError) {
      this.emit('notice', `Could not save session: ${saveError.message}`)
    }
    this.emit('done', { error, elapsed })
    turn.resolve({ error })
  }

  interrupt() {
    const turn = this.turn
    if (!turn) return false
    turn.abort.abort()
    this.player.stop()
    this.disconnect()
    this.session.resume = null
    this.flush(turn)
    for (const message of this.session.messages) {
      if (message.role === 'tool' && (message.status === 'pending' || message.status === 'running')) message.status = 'error'
    }
    this.record({ role: 'info', text: 'Interrupted' })
    this.finish()
    return true
  }

  async summarize() {
    if (!this.session.messages.length) throw new Error('Nothing to compact')
    const count = this.session.messages.length
    this.compacting = true
    const result = await this.send('Summarize our conversation so far for your own future reference: goals, decisions, files touched, open items. Put the summary in the show tool, nothing else.', { display: '/compact' }).finally(() => (this.compacting = false))
    if (result.error) return false
    const added = this.session.messages.slice(count)
    const summary = added.findLast((m) => m.role === 'show')?.text || added.findLast((m) => m.role === 'assistant')?.text
    if (!summary) return false
    this.session.summary = summary
    this.session.messages = [{ role: 'summary', text: summary, at: Date.now() }]
    this.session.resume = null
    this.session.usage.context = 0
    this.disconnect()
    saveSession(this.session)
    return true
  }
}
