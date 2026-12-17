import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { decodeAudioFile, listMicrophones } from './audio.js'
import { PERMISSION_MODES, SETTINGS } from './config.js'
import { MODELS, findModel, thinkingChoice } from './models.js'
import { createSession, deleteSession, exportMarkdown, findSession, listSessions, saveSession, sessionTitle } from './sessions.js'
import { commandPrompt, loadCustomCommands, skillPrompt } from './skills.js'
import { resolveInside } from './tools.js'
import { readProjectMemory } from './agent.js'

const VOICES = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Aoede', 'Leda', 'Orus', 'Zephyr']
const IMAGE_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }

const table = (rows) => {
  const width = Math.max(0, ...rows.map((row) => row[0].length))
  return rows.map(([key, value]) => `${key.padEnd(width)}  ${value}`).join('\n')
}

const code = (text) => `\`\`\`\n${text}\n\`\`\``
const duration = (ms) => (ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`)

export function statsText(agent) {
  const { usage, byModel, messages, created } = agent.session
  const window = agent.model.window
  const rows = [
    ['Session', agent.session.id],
    ['Age', duration(Date.now() - Date.parse(created))],
    ['Turns', String(usage.turns)],
    ['Messages', String(messages.length)],
    ['Tool calls', String(usage.toolCalls)],
    ['Time in replies', duration(usage.apiMs)],
    ['Input tokens', usage.input.toLocaleString('en-US')],
    ['Output tokens', usage.output.toLocaleString('en-US')],
    ['Thought tokens', usage.thoughts.toLocaleString('en-US')],
    ['Total tokens', usage.total.toLocaleString('en-US')],
    ['Context', `${usage.context.toLocaleString('en-US')} of ${window.toLocaleString('en-US')} (${Math.min(100, (usage.context / window) * 100).toFixed(1)}%)`],
  ]
  const models = Object.entries(byModel).map(([id, u]) => [id, `${u.input.toLocaleString('en-US')} in, ${u.output.toLocaleString('en-US')} out`])
  return code([table(rows), models.length ? `\n${table(models)}` : ''].join('\n').trim())
}

function allStatsText(agent) {
  const sessions = listSessions()
  const totalUsage = { input: 0, output: 0, thoughts: 0, total: 0, turns: 0, toolCalls: 0, apiMs: 0 }
  const totalByModel = {}
  for (const s of sessions) {
    totalUsage.input += s.usage?.input || 0
    totalUsage.output += s.usage?.output || 0
    totalUsage.thoughts += s.usage?.thoughts || 0
    totalUsage.total += s.usage?.total || 0
    totalUsage.turns += s.usage?.turns || 0
    totalUsage.toolCalls += s.usage?.toolCalls || 0
    totalUsage.apiMs += s.usage?.apiMs || 0
    for (const [id, u] of Object.entries(s.byModel || {})) {
      totalByModel[id] = totalByModel[id] || { input: 0, output: 0 }
      totalByModel[id].input += u.input || 0
      totalByModel[id].output += u.output || 0
    }
  }
  const estimatedCost = (totalUsage.input * 0.000000075) + ((totalUsage.output + totalUsage.thoughts) * 0.0000003)
  const rows = [
    ['Sessions', String(sessions.length)],
    ['Turns', String(totalUsage.turns)],
    ['Tool calls', String(totalUsage.toolCalls)],
    ['Time in replies', duration(totalUsage.apiMs)],
    ['Input tokens', totalUsage.input.toLocaleString('en-US')],
    ['Output tokens', totalUsage.output.toLocaleString('en-US')],
    ['Thought tokens', totalUsage.thoughts.toLocaleString('en-US')],
    ['Total tokens', totalUsage.total.toLocaleString('en-US')],
    ['Estimated Cost', `$${estimatedCost.toFixed(4)}`],
  ]
  const models = Object.entries(totalByModel).map(([id, u]) => [id, `${u.input.toLocaleString('en-US')} in, ${u.output.toLocaleString('en-US')} out`])
  return code([table(rows), models.length ? `\n${table(models)}` : ''].join('\n').trim())
}

function contextText(agent) {
  const window = agent.model.window
  const used = agent.session.usage.context
  const filled = Math.min(30, Math.round((used / window) * 30))
  const memory = readProjectMemory(agent.cwd)
  return code(table([
    ['Window', `[${'#'.repeat(filled)}${'.'.repeat(30 - filled)}] ${used.toLocaleString('en-US')} / ${window.toLocaleString('en-US')}`],
    ['Instructions', `${agent.instructions().length.toLocaleString('en-US')} characters`],
    ['Memory file', memory ? memory.name : 'none'],
    ['Skills', String(agent.skills.length)],
    ['Compression', agent.config.get('compression') ? 'sliding window' : 'off'],
  ]))
}

function modelItems(agent) {
  return MODELS.map((model) => ({ value: model.id, label: model.label, detail: model.mode, active: model.id === agent.model.id }))
}

async function pickOr(ui, args, title, items) {
  if (args) return args
  const picked = await ui.pick(title, items)
  return picked?.value ?? null
}

function reconnect(ui) {
  ui.agent.disconnect()
  ui.refresh()
}

function setting(ui, key, value) {
  const stored = ui.agent.config.set(key, value)
  reconnect(ui)
  ui.notify(`${key}: ${Array.isArray(stored) ? stored.join(', ') : typeof stored === 'boolean' ? (stored ? 'on' : 'off') : stored}`)
}

function toggle(key) {
  return async (ui, args) => setting(ui, key, args || (ui.agent.config.get(key) ? 'off' : 'on'))
}

function loadSession(ui, session) {
  ui.agent.useSession(session)
  ui.reload()
}

const resumeItems = (ui) => listSessions(ui.agent.cwd).slice(0, 50).map((s) => ({
  value: s.id,
  label: sessionTitle(s),
  detail: `${s.updated.slice(0, 16).replace('T', ' ')}  ${s.messages.length} messages`,
  active: s.id === ui.agent.session.id,
}))

export const COMMANDS = {
  help: {
    description: 'List commands and keys',
    run: async (ui) => {
      const rows = allCommands(ui.agent).map((c) => [`/${c.name}`, c.description.slice(0, 80)])
      const keys = [
        ['Enter', 'send'], ['Alt+Enter, Ctrl+J', 'new line'], ['Esc', 'interrupt or close'], ['Shift+Tab', 'cycle permission mode'],
        ['Tab', 'complete'], ['Up, Down', 'history'], ['PgUp, PgDn, wheel', 'scroll'], ['Ctrl+O', 'expand tool output'],
        ['Ctrl+L', 'redraw'], ['Ctrl+C twice', 'exit'], ['! command', 'run in shell'], ['# note', 'add to GEMINI.md'], ['@path', 'attach file'],
      ]
      ui.show(code(`${table(rows)}\n\n${table(keys)}`))
    },
  },
  model: {
    description: 'Switch Live model',
    complete: () => MODELS.map((m) => m.id),
    run: async (ui, args) => {
      const choice = await pickOr(ui, args, 'Model', modelItems(ui.agent))
      if (!choice) return
      const model = findModel(choice)
      if (!model) throw new Error(`Unknown or ambiguous model: ${choice}`)
      ui.agent.setModel(model)
      ui.agent.config.set('model', model.id)
      ui.refresh()
      ui.notify(`Model: ${model.label}`)
    },
  },
  clear: {
    description: 'Start a new conversation',
    run: async (ui) => {
      saveSession(ui.agent.session)
      loadSession(ui, createSession(ui.agent.cwd, ui.agent.model.id))
    },
  },
  new: { description: 'Start a new session', run: async (ui) => COMMANDS.clear.run(ui) },
  resume: {
    description: 'Resume a session',
    run: async (ui, args) => {
      const choice = await pickOr(ui, args, 'Resume', resumeItems(ui))
      if (!choice) return
      const session = findSession(choice)
      if (!session) throw new Error(`No session matches ${choice}`)
      loadSession(ui, session)
    },
  },
  sessions: {
    description: 'List sessions, or delete <id>',
    run: async (ui, args) => {
      const [action, id] = args.split(/\s+/)
      if (action === 'delete') {
        const session = id && findSession(id)
        if (!session) throw new Error('Usage: /sessions delete <id>')
        if (session.id === ui.agent.session.id) throw new Error('Cannot delete the open session')
        deleteSession(session.id)
        return ui.notify(`Deleted ${session.id}`)
      }
      const rows = listSessions(ui.agent.cwd).slice(0, 30).map((s) => [s.id, sessionTitle(s)])
      ui.show(rows.length ? code(table(rows)) : 'No saved sessions')
    },
  },
  rename: {
    description: 'Name this session',
    run: async (ui, args) => {
      if (!args) throw new Error('Usage: /rename <name>')
      ui.agent.session.name = args.slice(0, 80)
      saveSession(ui.agent.session)
      ui.refresh()
      ui.notify(`Session: ${ui.agent.session.name}`)
    },
  },
  export: {
    description: 'Save the transcript as markdown',
    run: async (ui, args) => {
      const file = resolveInside(ui.agent.toolContext, args || `gemlive-${ui.agent.session.id}.md`)
      fs.writeFileSync(file, exportMarkdown(ui.agent.session), { flag: 'wx' })
      ui.notify(`Saved ${file}`)
    },
  },
  copy: {
    description: 'Copy the last reply to the clipboard',
    run: async (ui) => {
      const last = ui.agent.session.messages.findLast((m) => m.role === 'assistant' || m.role === 'show')
      if (!last) throw new Error('Nothing to copy')
      ui.copy(last.text)
      ui.notify('Copied')
    },
  },
  system: {
    description: 'Set the system prompt for every session',
    run: async (ui, args) => {
      const { config } = ui.agent
      const current = config.get('systemPrompt')
      if (!args) return current ? ui.prefill(`/system ${current}`) : ui.notify('System prompt: none')
      if (args === 'clear') config.unset('systemPrompt')
      else config.set('systemPrompt', args)
      ui.agent.session.resume = null
      reconnect(ui)
      ui.notify(args === 'clear' ? 'System prompt cleared' : 'System prompt saved')
    },
  },
  compact: {
    description: 'Summarize and shrink the context',
    run: async (ui) => {
      if (await ui.agent.summarize()) {
        ui.reload()
        ui.notify('Context compacted')
      }
    },
  },
  rewind: {
    description: 'Remove the last exchange',
    run: async (ui) => {
      const { session } = ui.agent
      const index = session.messages.findLastIndex((m) => m.role === 'user' || m.role === 'heard')
      if (index < 0) throw new Error('Nothing to rewind')
      session.messages.length = index
      session.resume = null
      reconnect(ui)
      saveSession(session)
      ui.reload()
    },
  },
  stats: { description: 'Session statistics', run: async (ui) => ui.show(statsText(ui.agent)) },
  allstats: { description: 'All-time token usage and estimated cost', run: async (ui) => ui.show(allStatsText(ui.agent)) },
  cost: { description: 'Token usage', run: async (ui) => ui.show(statsText(ui.agent)) },
  context: { description: 'Context window usage', run: async (ui) => ui.show(contextText(ui.agent)) },
  status: {
    description: 'Connection and settings summary',
    run: async (ui) => {
      const { agent } = ui
      ui.show(code(table([
        ['Model', agent.model.id],
        ['Connection', agent.connection?.open ? 'open' : 'closed'],
        ['API key', agent.config.apiKey() ? 'set' : 'not set'],
        ['Directory', agent.cwd],
        ['Added dirs', agent.dirs.join(', ') || 'none'],
        ['Permissions', agent.config.get('permissionMode')],
        ['Local tools', agent.config.get('tools') ? 'on' : 'off'],
        ['Thinking', thinkingChoice(agent.model, agent.config.get('think')) || 'not supported'],
        ['Voice', agent.config.get('voice')],
        ['System prompt', agent.config.get('systemPrompt') ? 'set' : 'none'],
        ['Auto compact', agent.config.get('autoCompact') ? 'on' : 'off'],
      ])))
    },
  },
  swarm: {
    description: 'Spawn agents to work on a task',
    run: async (ui, args) => {
      const parts = args.split(/\s+/)
      const count = parseInt(parts[0], 10)
      const task = parts.slice(1).join(' ').trim()
      if (isNaN(count) || count <= 0 || !task) throw new Error('Usage: /swarm <count> <task>')
      ui.notify(`Spawning ${count} agents for "${task}"...`)
      saveSession(ui.agent.session)
      const binPath = process.argv[1] || path.resolve(process.cwd(), 'bin', 'gemlive.js')
      const env = { ...process.env, GEMINI_API_KEY: ui.agent.config.apiKey() }
      const results = await Promise.all(Array.from({ length: count }, (_, i) => new Promise((resolve) => {
        const proc = spawn(process.execPath, [binPath, '-p', task, '-r', ui.agent.session.id], { env })
        let output = ''
        proc.stdout.on('data', (d) => { output += d })
        proc.stderr.on('data', (d) => { output += d })
        proc.on('error', (err) => resolve(`Agent ${i + 1}: Error: ${err.message}`))
        proc.on('close', () => resolve(`Agent ${i + 1}: ${output.trim() || 'Done'}`))
      })))
      const updatedSession = findSession(ui.agent.session.id)
      if (updatedSession) loadSession(ui, updatedSession)
      ui.show(code(results.join('\n\n')))
    },
  },
  config: {
    description: 'Show or change settings',
    complete: () => Object.keys(SETTINGS).filter((key) => key !== 'apiKey'),
    run: async (ui, args) => {
      const { config } = ui.agent
      let [key, ...rest] = args.split(/\s+/).filter(Boolean)
      let value = rest.join(' ')
      if (!key) {
        const picked = await ui.pick('Settings', config.describe().map(([name, shown]) => ({ value: name, label: name, detail: shown })))
        if (!picked) return
        key = picked.value
        if (key === 'model') return COMMANDS.model.run(ui, '')
        if (key === 'theme') return COMMANDS.theme.run(ui, '')
        if (key === 'apiKey') return COMMANDS.login.run(ui, '')
        if (key === 'systemPrompt') return COMMANDS.system.run(ui, '')
        const meta = SETTINGS[key]
        if (typeof meta.value === 'boolean') value = config.get(key) ? 'off' : 'on'
        else if (meta.options) {
          const option = await ui.pick(key, meta.options.map((o) => ({ value: o, label: o, active: o === config.get(key) })))
          if (!option) return
          value = option.value
        } else return ui.prefill(`/config ${key} `)
      }
      if (key === 'apiKey') throw new Error('Use /login <key>')
      if (!SETTINGS[key]) throw new Error(`Unknown setting: ${key}`)
      if (!value) return ui.notify(`${key}: ${[].concat(config.get(key)).join(', ')}`)
      if (key === 'model') return COMMANDS.model.run(ui, value)
      if (key === 'theme') return COMMANDS.theme.run(ui, value)
      if (key === 'systemPrompt') return COMMANDS.system.run(ui, value)
      setting(ui, key, value)
    },
  },
  theme: {
    description: 'Change colours',
    complete: (ui) => ui.themes(),
    run: async (ui, args) => {
      const current = ui.agent.config.get('theme')
      const choice = await pickOr(ui, args, 'Theme', ui.themes().map((t) => ({ value: t, label: t, active: t === current })))
      if (!choice) return
      if (!ui.themes().includes(choice)) throw new Error(`Themes: ${ui.themes().join(', ')}`)
      ui.agent.config.set('theme', choice)
      ui.refresh()
    },
  },
  permissions: {
    description: 'Permission mode and allow rules',
    complete: () => [...PERMISSION_MODES, 'reset'],
    run: async (ui, args) => {
      const { config } = ui.agent
      if (args === 'reset') {
        config.set('allow', [])
        return ui.notify('Allow rules cleared')
      }
      const rules = config.get('allow')
      const choice = await pickOr(ui, args, rules.length ? `Permissions (${rules.length} allow rules)` : 'Permissions', PERMISSION_MODES.map((m) => ({ value: m, label: m, active: m === config.get('permissionMode') })))
      if (choice) setting(ui, 'permissionMode', choice)
    },
  },
  plan: { description: 'Toggle plan mode', run: async (ui) => setting(ui, 'permissionMode', ui.agent.config.get('permissionMode') === 'plan' ? 'default' : 'plan') },
  'add-dir': {
    description: 'Allow another directory',
    run: async (ui, args) => {
      if (!args) throw new Error('Usage: /add-dir <path>')
      ui.notify(`Added ${ui.agent.addDir(args.replace(/^"|"$/g, ''))}`)
      ui.refresh()
    },
  },
  dirs: { description: 'List working directories', run: async (ui) => ui.show(code([ui.agent.cwd, ...ui.agent.dirs].join('\n'))) },
  cd: {
    description: 'Change current working directory',
    run: async (ui, args) => {
      if (args) {
        try {
          ui.agent.setCwd(args)
          ui.refresh()
          ui.notify(`Cwd: ${ui.agent.cwd}`)
          return
        } catch {}
      }
      let subdirs = []
      try {
        subdirs = fs.readdirSync(ui.agent.cwd, { withFileTypes: true })
          .filter((dirent) => dirent.isDirectory())
          .map((dirent) => ({ value: dirent.name, label: dirent.name }))
      } catch {}
      const picked = await ui.pick('Change Directory', subdirs)
      if (!picked) return
      ui.agent.setCwd(picked.value)
      ui.refresh()
      ui.notify(`Cwd: ${ui.agent.cwd}`)
    },
  },
  skills: {
    description: 'List and run skills',
    run: async (ui) => {
      ui.agent.refreshSkills()
      if (!ui.agent.skills.length) return ui.notify('No skills found')
      const picked = await ui.pick('Skills', ui.agent.skills.map((s) => ({ value: s.name, label: s.name, detail: s.description })))
      if (picked) ui.prefill(`/${picked.value} `)
    },
  },
  init: {
    description: 'Write GEMINI.md for this project',
    run: async (ui) => ui.prompt('Explore this project with your tools and write a concise GEMINI.md in the working directory: purpose, layout, commands, conventions. Only state what you verified.', '/init'),
  },
  memory: {
    description: 'Show project instructions',
    run: async (ui) => {
      const memory = readProjectMemory(ui.agent.cwd)
      ui.show(memory ? `**${memory.name}**\n\n${memory.text.slice(0, 4000)}` : 'No GEMINI.md or CLAUDE.md')
    },
  },
  think: {
    description: 'Set thinking level',
    complete: (ui) => ['default', ...(ui.agent.model.thinking?.levels || [])],
    run: async (ui, args) => {
      const levels = ui.agent.model.thinking?.levels
      if (!levels) throw new Error(`${ui.agent.model.label} has no thinking levels`)
      const choice = await pickOr(ui, args, 'Thinking', levels.map((l) => ({ value: l, label: l, active: l === thinkingChoice(ui.agent.model, ui.agent.config.get('think')) })))
      if (choice) setting(ui, 'think', choice)
    },
  },
  thoughts: { description: 'Show thought summaries', run: toggle('thoughts') },
  search: { description: 'Google Search grounding', run: toggle('search') },
  tools: { description: 'Local tools', run: toggle('tools') },
  speak: { description: 'Play spoken replies', run: toggle('speak') },
  mouse: { description: 'Mouse clicks and wheel', run: toggle('mouse') },
  voice: {
    description: 'Choose the voice',
    complete: () => VOICES,
    run: async (ui, args) => {
      const choice = await pickOr(ui, args, 'Voice', VOICES.map((v) => ({ value: v, label: v, active: v === ui.agent.config.get('voice') })))
      if (choice) setting(ui, 'voice', choice)
    },
  },
  target: {
    description: 'Translation target language code',
    run: async (ui, args) => {
      if (!args) return ui.notify(`target: ${ui.agent.config.get('target')}`)
      setting(ui, 'target', args)
    },
  },
  mic: {
    description: 'Start or stop talking, or list devices',
    complete: () => ['list'],
    run: async (ui, args) => {
      if (args === 'list') return ui.show(code(listMicrophones().join('\n') || 'No microphones found'))
      if (args) ui.agent.config.set('microphone', args)
      await ui.toggleMic()
    },
  },
  audio: {
    description: 'Send an audio file',
    run: async (ui, args) => {
      if (!args) throw new Error('Usage: /audio <file>')
      const file = resolveInside(ui.agent.toolContext, args.replace(/^"|"$/g, ''))
      await ui.agent.sendAudioBuffer(await decodeAudioFile(file), path.basename(file))
    },
  },
  image: {
    description: 'Send an image with a prompt',
    run: async (ui, args) => {
      const match = args.match(/^("[^"]+"|\S+)\s*(.*)$/)
      if (!match) throw new Error('Usage: /image <file> <prompt>')
      const file = resolveInside(ui.agent.toolContext, match[1].replace(/^"|"$/g, ''))
      const mimeType = IMAGE_TYPES[path.extname(file).toLowerCase()]
      if (!mimeType) throw new Error('Use a jpg, png or webp image')
      const prompt = match[2] || 'Describe this image.'
      await ui.agent.send(prompt, { display: `/image ${args}`, images: [{ data: fs.readFileSync(file).toString('base64'), mimeType }] })
    },
  },
  login: {
    description: 'Store an API key',
    run: async (ui, args) => {
      const key = args || (await ui.askSecret('API key'))
      if (!key?.trim()) return
      ui.agent.config.set('apiKey', key.trim())
      reconnect(ui)
      ui.notify('API key saved')
    },
  },
  logout: {
    description: 'Remove the stored API key',
    run: async (ui) => {
      ui.agent.config.unset('apiKey')
      reconnect(ui)
      ui.notify('Stored API key removed')
    },
  },
  doctor: {
    description: 'Check the environment',
    run: async (ui) => {
      const { hasBinary } = await import('./audio.js')
      ui.show(code(table([
        ['Node', process.version],
        ['API key', ui.agent.config.apiKey() ? 'set' : 'not set'],
        ['ffmpeg', hasBinary('ffmpeg') ? 'found' : 'missing'],
        ['ffplay', hasBinary('ffplay') ? 'found' : 'missing'],
        ['Terminal', `${process.stdout.columns || 0}x${process.stdout.rows || 0}`],
      ])))
    },
  },
  exit: {
    description: 'Disconnect and exit',
    run: async (ui) => {
      ui.exit?.()
      process.exit(0)
    },
  },
  quit: {
    description: 'Disconnect and exit',
    run: async (ui) => {
      ui.exit?.()
      process.exit(0)
    },
  },
}

export function allCommands(agent) {
  const builtin = Object.entries(COMMANDS).map(([name, command]) => ({ name, description: command.description, kind: 'builtin' }))
  const taken = new Set(Object.keys(COMMANDS))
  const custom = loadCustomCommands(agent.cwd, agent.dirs).filter((c) => !taken.has(c.name)).map((c) => ({ ...c, kind: 'custom' }))
  for (const c of custom) taken.add(c.name)
  const skills = agent.skills.filter((s) => !taken.has(s.name)).map((s) => ({ ...s, kind: 'skill' }))
  return [...builtin, ...custom, ...skills]
}

export async function runCommand(ui, line) {
  const match = line.match(/^\/(\S+)\s*([\s\S]*)$/)
  if (!match) return false
  const [, name, rest] = match
  const args = rest.trim()
  if (Object.hasOwn(COMMANDS, name)) {
    await COMMANDS[name].run(ui, args)
    return true
  }
  const found = allCommands(ui.agent).find((c) => c.name === name)
  if (!found) throw new Error(`Unknown command: /${name}`)
  const display = line.replace(/\s+$/, '')
  await ui.prompt(found.kind === 'skill' ? skillPrompt(found, args) : commandPrompt(found, args), display)
  return true
}
