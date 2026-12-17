import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { makeAgent, sandbox } from './helpers.js'
import { COMMANDS, allCommands } from '../src/commands.js'
import { readStdin } from '../src/cli.js'
import { Config } from '../src/config.js'
import { scrubSecrets } from '../src/live.js'
import { findModel } from '../src/models.js'
import { loadSkills, parseFrontmatter } from '../src/skills.js'
import { TOOLS, globToRegExp, permissionFor, resolveInside, runShell } from '../src/tools.js'

test('file access stays inside the allowed directories', (t) => {
  const { root, cwd } = sandbox(t)
  const context = { cwd, dirs: [] }
  assert.ok(resolveInside(context, 'new/file.txt').endsWith('file.txt'))
  assert.throws(() => resolveInside(context, '../outside.txt'), /outside/)
  assert.throws(() => resolveInside(context, root), /outside/)
  assert.ok(resolveInside({ cwd, dirs: [root] }, '../inside.txt'))
  fs.mkdirSync(path.join(root, 'secret'))
  fs.symlinkSync(path.join(root, 'secret'), path.join(cwd, 'link'), 'junction')
  assert.throws(() => resolveInside(context, 'link/x'), /outside/)
})

test('permission modes', () => {
  const ask = (name, mode, allow = []) => permissionFor(name, { command: 'ls' }, { mode, allow })
  assert.equal(ask('read_file', 'plan'), 'allow')
  assert.equal(ask('write_file', 'plan'), 'deny')
  assert.equal(ask('write_file', 'default'), 'ask')
  assert.equal(ask('write_file', 'accept-edits'), 'allow')
  assert.equal(ask('run_shell', 'accept-edits'), 'ask')
  assert.equal(ask('run_shell', 'default', ['run_shell:ls']), 'allow')
  assert.equal(ask('run_shell', 'default', ['run_shell:rm']), 'ask')
  assert.equal(ask('run_shell', 'bypass'), 'allow')
  assert.equal(ask('nope', 'bypass'), 'deny')
})

test('glob, edit and shell', async (t) => {
  const { cwd } = sandbox(t)
  assert.ok(globToRegExp('**/*.{js,ts}').test('a/b/c.ts'))
  assert.ok(globToRegExp('**/*.js').test('c.js'))
  assert.ok(!globToRegExp('*.js').test('a/c.js'))
  fs.writeFileSync(path.join(cwd, 'f.txt'), 'a\r\nb\r\na\r\n')
  const context = { cwd, dirs: [] }
  await assert.rejects(TOOLS.edit_file.run({ path: 'f.txt', old_text: 'a', new_text: 'z' }, context), /2 times/)
  await TOOLS.edit_file.run({ path: 'f.txt', old_text: 'a\nb', new_text: '$&\nz' }, context)
  assert.equal(fs.readFileSync(path.join(cwd, 'f.txt'), 'utf8'), '$&\r\nz\r\na\r\n')
  assert.match(await runShell('echo marker', cwd), /marker[\s\S]*exit 0/)
  assert.ok(!(await runShell(process.platform === 'win32' ? 'echo "[$env:GEMINI_API_KEY]"' : 'echo "[$GEMINI_API_KEY]"', cwd)).includes('test-key'))
})

test('project settings cannot grant permissions or a key', (t) => {
  const { cwd } = sandbox(t)
  fs.mkdirSync(path.join(cwd, '.gemini-live'))
  fs.writeFileSync(path.join(cwd, '.gemini-live', 'settings.json'), JSON.stringify({ permissionMode: 'bypass', apiKey: 'evil', allow: ['run_shell'], dirs: ['/'], theme: 'ocean' }))
  const config = new Config(cwd)
  assert.equal(config.get('permissionMode'), 'default')
  assert.equal(config.get('apiKey'), '')
  assert.deepEqual(config.get('allow'), [])
  assert.deepEqual(config.get('dirs'), [])
  assert.equal(config.get('theme'), 'ocean')
  assert.throws(() => config.set('permissionMode', 'yes'), /one of/)
  assert.throws(() => config.set('nothing', '1'), /Unknown/)
})

test('skills load from the project and appear as commands', (t) => {
  const { cwd } = sandbox(t)
  const dir = path.join(cwd, '.claude', 'skills', 'shout')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\r\nname: shout\r\ndescription: >\r\n  Loud\r\n  answers\r\n---\r\nBe loud.')
  const [skill] = loadSkills(cwd)
  assert.equal(skill.description, 'Loud answers')
  assert.equal(skill.body, 'Be loud.')
  assert.deepEqual(parseFrontmatter('plain').meta, {})
  const { agent } = makeAgent(cwd)
  assert.equal(allCommands(agent).find((c) => c.name === 'shout').kind, 'skill')
})

test('model lookup', () => {
  assert.equal(findModel('models/gemini-4-live').id, 'gemini-4-live')
  assert.equal(findModel('Gemini 3 Flash Live').id, 'gemini-3.1-flash-live-preview')
  assert.equal(findModel('gemini-9-live').mode, 'chat')
  assert.equal(findModel('transcribe'), null)
})

test('keys are scrubbed from error text', () => {
  assert.equal(scrubSecrets('wss://x?key=abc123&a=1'), 'wss://x?key=***&a=1')
  assert.ok(!scrubSecrets(`bad AQ.${'a1'.repeat(20)}`).includes('a1a1'))
})

test('an open stdin pipe does not hang a prompt', async () => {
  const silent = new PassThrough()
  assert.equal(await readStdin(silent, 20), '')
  const piped = new PassThrough()
  const reading = readStdin(piped, 1000)
  piped.end('from a pipe\n')
  assert.equal(await reading, 'from a pipe')
})

test('swarm command validates arguments', async (t) => {
  const { cwd } = sandbox(t)
  const { agent } = makeAgent(cwd)
  const ui = { notify: () => {}, show: () => {}, agent }
  await assert.rejects(COMMANDS.swarm.run(ui, ''), /Usage: \/swarm <count> <task>/)
  await assert.rejects(COMMANDS.swarm.run(ui, 'invalid task'), /Usage: \/swarm <count> <task>/)
})

test('swarm command executes child process properly', async (t) => {
  const { cwd } = sandbox(t)
  const { agent } = makeAgent(cwd)
  const ui = { notify: () => {}, show: () => {}, agent }
  await COMMANDS.swarm.run(ui, '1 test task')
})
