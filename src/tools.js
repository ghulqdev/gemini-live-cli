import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const MAX_OUTPUT = 30000
const SKIP = new Set(['.git', 'node_modules', '.venv', '__pycache__', 'dist', 'build'])

const STRING = (description) => ({ type: 'STRING', description })
const schema = (properties, required) => ({ type: 'OBJECT', properties, required })

export const clip = (text, limit = MAX_OUTPUT) => (text.length > limit ? `${text.slice(0, limit)}\n[truncated ${text.length - limit} characters]` : text)

function realPath(target) {
  let current = target
  const tail = []
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...tail)
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return target
      tail.unshift(path.basename(current))
      current = parent
    }
  }
}

export function resolveInside(context, target = '.') {
  const absolute = realPath(path.resolve(context.cwd, target))
  const inside = [context.cwd, ...context.dirs].some((root) => {
    const relative = path.relative(realPath(path.resolve(root)), absolute)
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  })
  if (!inside) throw new Error(`${target} is outside the allowed directories. Add it with /add-dir.`)
  return absolute
}

export function globToRegExp(pattern) {
  let out = ''
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i]
    if (char === '*' && pattern[i + 1] === '*') {
      const slash = pattern[i + 2] === '/'
      out += slash ? '(?:.*/)?' : '.*'
      i += slash ? 2 : 1
    } else if (char === '*') out += '[^/]*'
    else if (char === '?') out += '[^/]'
    else if (char === '{') {
      const close = pattern.indexOf('}', i)
      if (close < 0) out += '\\{'
      else {
        out += `(?:${pattern.slice(i + 1, close).split(',').map((part) => part.replace(/[.+^$()|[\]\\*?]/g, '\\$&')).join('|')})`
        i = close
      }
    } else out += char.replace(/[.+^$()|[\]\\}]/g, '\\$&')
  }
  return new RegExp(`^${out}$`, 'i')
}

export async function* walk(root, limit = 20000) {
  const queue = [root]
  let seen = 0
  while (queue.length) {
    const dir = queue.shift()
    let items
    try {
      items = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const item of items) {
      const full = path.join(dir, item.name)
      if (item.isDirectory()) {
        if (!SKIP.has(item.name)) queue.push(full)
      } else if (item.isFile()) {
        yield full
        seen += 1
        if (seen >= limit) return
      }
    }
  }
}

const relativeName = (root, file) => path.relative(root, file).split(path.sep).join('/')

export function runShell(command, cwd, signal, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const windows = process.platform === 'win32'
    const child = windows
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { cwd, windowsHide: true, env: shellEnv() })
      : spawn('/bin/sh', ['-c', command], { cwd, detached: true, env: shellEnv() })
    let output = ''
    let note = ''
    const collect = (data) => {
      if (output.length < MAX_OUTPUT * 2) output += data
    }
    const kill = (reason) => {
      note = reason
      try {
        if (windows) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true })
        else process.kill(-child.pid)
      } catch {}
    }
    const timer = setTimeout(() => kill('timed out'), timeoutMs)
    const abort = () => kill('interrupted')
    signal?.addEventListener('abort', abort, { once: true })
    child.stdin.end()
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    const finish = (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      resolve(clip(`${output.trimEnd()}\n[${note || `exit ${code}`}]`.trim()))
    }
    child.on('error', (error) => {
      output += error.message
      finish(1)
    })
    child.on('close', finish)
  })
}

function shellEnv() {
  const env = { ...process.env }
  delete env.GEMINI_API_KEY
  delete env.GOOGLE_API_KEY
  return env
}

export const TOOLS = {
  show: {
    kind: 'display',
    description: 'Print exact text in the user terminal. Always use this for code, commands, file paths, tables and any markdown, because your voice is only transcribed.',
    parameters: schema({ markdown: STRING('Markdown to print') }, ['markdown']),
    summary: () => '',
    run: async () => 'shown to the user',
  },
  read_file: {
    kind: 'read',
    description: 'Read a UTF-8 text file with line numbers.',
    parameters: schema({ path: STRING('File path'), offset: { type: 'INTEGER', description: 'First line, 1 based' }, limit: { type: 'INTEGER', description: 'Number of lines' } }, ['path']),
    summary: (args) => args.path,
    async run(args, context) {
      const file = resolveInside(context, args.path)
      const stat = await fs.promises.stat(file)
      if (stat.size > 2_000_000) throw new Error('File is larger than 2 MB')
      const text = await fs.promises.readFile(file, 'utf8')
      if (text.includes('\u0000')) throw new Error('Binary file')
      const lines = text.split(/\r?\n/)
      const start = Math.max(1, Number(args.offset) || 1)
      const slice = lines.slice(start - 1, start - 1 + (Number(args.limit) || 2000))
      return clip(slice.map((line, index) => `${start + index}\t${line}`).join('\n'))
    },
  },
  list_dir: {
    kind: 'read',
    description: 'List a directory.',
    parameters: schema({ path: STRING('Directory path, default is the working directory') }, []),
    summary: (args) => args.path || '.',
    async run(args, context) {
      const items = await fs.promises.readdir(resolveInside(context, args.path), { withFileTypes: true })
      return clip(items.map((item) => (item.isDirectory() ? `${item.name}/` : item.name)).sort().join('\n') || '(empty)')
    },
  },
  glob: {
    kind: 'read',
    description: 'Find files by glob pattern such as src/**/*.js.',
    parameters: schema({ pattern: STRING('Glob pattern'), path: STRING('Directory to search') }, ['pattern']),
    summary: (args) => args.pattern,
    async run(args, context) {
      const root = resolveInside(context, args.path)
      const test = globToRegExp(args.pattern)
      const matches = []
      for await (const file of walk(root)) {
        const name = relativeName(root, file)
        if (test.test(name)) matches.push(name)
        if (matches.length >= 500) break
      }
      return matches.sort().join('\n') || 'no matches'
    },
  },
  grep: {
    kind: 'read',
    description: 'Search file contents with a JavaScript regular expression.',
    parameters: schema({ pattern: STRING('Regular expression'), path: STRING('Directory or file'), glob: STRING('Only files matching this glob') }, ['pattern']),
    summary: (args) => args.pattern,
    async run(args, context) {
      const root = resolveInside(context, args.path)
      const test = new RegExp(args.pattern, 'i')
      const filter = args.glob ? globToRegExp(args.glob.includes('/') ? args.glob : `**/${args.glob}`) : null
      const single = (await fs.promises.stat(root)).isFile()
      const matches = []
      for await (const file of single ? [root] : walk(root)) {
        const name = single ? path.basename(file) : relativeName(root, file)
        if (filter && !filter.test(name)) continue
        const stat = await fs.promises.stat(file).catch(() => null)
        if (!stat || stat.size > 1_000_000) continue
        const text = await fs.promises.readFile(file, 'utf8').catch(() => '')
        if (text.includes('\u0000')) continue
        text.split(/\r?\n/).forEach((line, index) => {
          if (matches.length < 200 && test.test(line)) matches.push(`${name}:${index + 1}: ${line.slice(0, 300)}`)
        })
        if (matches.length >= 200) break
      }
      return clip(matches.join('\n') || 'no matches')
    },
  },
  write_file: {
    kind: 'edit',
    description: 'Create or overwrite a file.',
    parameters: schema({ path: STRING('File path'), content: STRING('Full file content') }, ['path', 'content']),
    summary: (args) => args.path,
    preview: (args) => String(args.content ?? '').split('\n').map((line) => `+ ${line}`).join('\n'),
    async run(args, context) {
      const file = resolveInside(context, args.path)
      await fs.promises.mkdir(path.dirname(file), { recursive: true })
      await fs.promises.writeFile(file, String(args.content ?? ''))
      return `wrote ${String(args.content ?? '').split('\n').length} lines to ${args.path}`
    },
  },
  edit_file: {
    kind: 'edit',
    description: 'Replace one exact occurrence of old_text with new_text in a file.',
    parameters: schema({ path: STRING('File path'), old_text: STRING('Exact text to replace'), new_text: STRING('Replacement') }, ['path', 'old_text', 'new_text']),
    summary: (args) => args.path,
    preview: (args) => [...String(args.old_text ?? '').split('\n').map((l) => `- ${l}`), ...String(args.new_text ?? '').split('\n').map((l) => `+ ${l}`)].join('\n'),
    async run(args, context) {
      const file = resolveInside(context, args.path)
      const text = await fs.promises.readFile(file, 'utf8')
      const crlf = text.includes('\r\n')
      const normal = (value) => (crlf ? String(value).replace(/\r?\n/g, '\r\n') : String(value))
      const before = normal(args.old_text)
      const count = before ? text.split(before).length - 1 : 0
      if (count !== 1) throw new Error(count ? `old_text matches ${count} times, include more context` : 'old_text not found')
      await fs.promises.writeFile(file, text.replace(before, () => normal(args.new_text)))
      return `edited ${args.path}`
    },
  },
  run_shell: {
    kind: 'shell',
    description: process.platform === 'win32' ? 'Run a PowerShell command in the working directory.' : 'Run a shell command in the working directory.',
    parameters: schema({ command: STRING('Command line') }, ['command']),
    summary: (args) => args.command,
    preview: (args) => String(args.command ?? ''),
    run: (args, context) => runShell(String(args.command), context.cwd, context.signal),
  },
  use_skill: {
    kind: 'read',
    description: 'Load the instructions of a skill by name before doing a task it covers.',
    parameters: schema({ name: STRING('Skill name') }, ['name']),
    summary: (args) => args.name,
    async run(args, context) {
      const skill = context.skills.find((s) => s.name === args.name)
      if (!skill) throw new Error(`Unknown skill ${args.name}`)
      return clip(`Skill directory: ${skill.dir}\n\n${skill.body}`)
    },
  },
}

export function declarations(behavior, hasSkills) {
  return Object.entries(TOOLS)
    .filter(([name]) => hasSkills || name !== 'use_skill')
    .map(([name, tool]) => ({ name, description: tool.description, parameters: tool.parameters, ...(behavior && { behavior }) }))
}

export function permissionFor(name, args, { mode, allow }) {
  const tool = TOOLS[name]
  if (!tool) return 'deny'
  if (name === 'show' || name === 'use_skill') return 'allow'
  if (tool.kind === 'read') return 'allow'
  if (mode === 'plan') return 'deny'
  if (mode === 'bypass') return 'allow'
  if (mode === 'accept-edits' && tool.kind === 'edit') return 'allow'
  return allow.includes(ruleFor(name, args)) || allow.includes(name) ? 'allow' : 'ask'
}

export const ruleFor = (name, args) => (name === 'run_shell' ? `run_shell:${String(args.command).trim()}` : name)
