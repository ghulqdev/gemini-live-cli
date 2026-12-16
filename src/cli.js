import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { Agent } from './agent.js'
import { Config, coerce } from './config.js'
import { scrubSecrets } from './live.js'
import { MODELS, findModel } from './models.js'
import { findSession, listSessions, sessionTitle } from './sessions.js'

const OPTIONS = {
  print: { type: 'boolean', short: 'p' },
  continue: { type: 'boolean', short: 'c' },
  resume: { type: 'string', short: 'r' },
  model: { type: 'string', short: 'm' },
  'add-dir': { type: 'string', multiple: true },
  'permission-mode': { type: 'string' },
  yolo: { type: 'boolean' },
  audio: { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
}

const USAGE = `gemlive [prompt]
  -p, --print                 answer once and exit
  -c, --continue              continue the latest session here
  -r, --resume <id|name>      resume a session
  -m, --model <id>            Live model
      --add-dir <path>        allow another directory
      --permission-mode <m>   default, accept-edits, plan, bypass
      --yolo                  permission mode bypass
      --audio <file>          send an audio file (implies --print)
      --json                  JSON output with --print
  -v, --version
  -h, --help

gemlive models
gemlive sessions
gemlive config [key] [value]`

const version = () => JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

export function readStdin(stream = process.stdin, waitMs = 0) {
  if (stream.isTTY) return Promise.resolve('')
  return new Promise((resolve) => {
    let text = ''
    const done = () => {
      clearTimeout(timer)
      stream.removeAllListeners('data')
      stream.pause()
      stream.unref?.()
      resolve(text.trim())
    }
    const timer = waitMs ? setTimeout(done, waitMs) : null
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => {
      clearTimeout(timer)
      text += chunk
    })
    stream.once('end', done)
    stream.once('error', done)
  })
}

function configCommand(config, [key, ...rest]) {
  if (!key) {
    for (const [name, value] of config.describe()) console.log(`${name.padEnd(16)}${value}`)
    return
  }
  if (!rest.length) {
    console.log(key === 'apiKey' ? (config.apiKey() ? 'set' : 'not set') : [].concat(config.get(coerceKey(key))).join(', '))
    return
  }
  config.set(key, rest.join(' '))
}

function coerceKey(key) {
  coerce(key, 'on')
  return key
}

async function run(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true })
  if (values.help) return console.log(USAGE)
  if (values.version) return console.log(version())
  const cwd = process.cwd()
  const config = new Config(cwd)
  if (positionals[0] === 'models') {
    for (const model of MODELS) console.log(`${model.id.padEnd(48)}${model.mode.padEnd(12)}${model.label}`)
    return
  }
  if (positionals[0] === 'sessions') {
    for (const session of listSessions(cwd)) console.log(`${session.id}  ${sessionTitle(session)}`)
    return
  }
  if (positionals[0] === 'config') return configCommand(config, positionals.slice(1))
  if (values.yolo) config.override('permissionMode', 'bypass')
  if (values['permission-mode']) config.override('permissionMode', values['permission-mode'])

  let session = null
  if (values.resume) {
    session = findSession(values.resume)
    if (!session) throw new Error(`No session matches ${values.resume}`)
  } else if (values.continue) {
    session = listSessions(cwd)[0] || null
  }
  const agent = new Agent({ config, cwd, session })
  if (values.model) {
    const model = findModel(values.model)
    if (!model) throw new Error(`Unknown or ambiguous model: ${values.model}`)
    agent.setModel(model)
  }
  for (const dir of values['add-dir'] || []) agent.addDir(dir)

  const printing = values.print || values.audio || !process.stdin.isTTY || !process.stdout.isTTY
  const argument = positionals.join(' ')
  if (printing) {
    const piped = values.audio ? '' : await readStdin(process.stdin, argument ? 2000 : 0)
    const prompt = [argument, piped].filter(Boolean).join('\n\n')
    if (!prompt && !values.audio) throw new Error('No prompt given')
    const { runPrint } = await import('./print.js')
    return runPrint({ agent, prompt, audio: values.audio, json: values.json })
  }
  const { App } = await import('./tui/app.js')
  const app = new App({ agent })
  const crash = (error) => {
    app.restore?.()
    console.error(scrubSecrets(error.stack || error.message))
    process.exit(1)
  }
  process.on('uncaughtException', crash)
  process.on('unhandledRejection', crash)
  const closed = app.start()
  if (argument) app.submit(argument)
  await closed
  if (agent.session.messages.length) console.log(`gemlive -r ${agent.session.id}`)
}

export async function main(argv) {
  try {
    return (await run(argv)) || 0
  } catch (error) {
    console.error(scrubSecrets(error.message))
    return 1
  }
}
