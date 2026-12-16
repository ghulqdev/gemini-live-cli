import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { complete, makeAgent, said, sandbox } from './helpers.js'
import { App } from '../src/tui/app.js'
import { createParser } from '../src/tui/input.js'
import { renderMarkdown } from '../src/tui/markdown.js'
import { sanitize, spansWidth, width, wrap } from '../src/tui/text.js'

const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

function boot(t, respond) {
  const { cwd } = sandbox(t)
  const { agent } = makeAgent(cwd, respond)
  const screen = Array(24).fill('')
  const stdout = Object.assign(new EventEmitter(), {
    columns: 80,
    rows: 24,
    write(data) {
      for (const m of data.matchAll(/\x1b\[(\d+);1H\x1b\[2K([\s\S]*?)(?=\x1b\[\d+;1H|\x1b\[\?2026l)/g)) screen[m[1] - 1] = m[2].replace(/\x1b\[[0-9;]*m/g, '')
    },
  })
  const stdin = Object.assign(new PassThrough(), { setRawMode() {} })
  const app = new App({ agent, stdin, stdout })
  app.start()
  t.after(() => app.exit())
  const send = async (data) => {
    stdin.write(data)
    await wait()
  }
  const click = async (label) => {
    const y = screen.findLastIndex((line) => line.includes(label))
    assert.ok(y >= 0, `not on screen: ${label}`)
    await send(`\x1b[<0;${screen[y].indexOf(label) + 1};${y + 1}M`)
  }
  return { app, agent, send, click, text: () => screen.join('\n') }
}

test('parser reads keys, mouse, wheel and split paste', () => {
  const events = []
  const feed = createParser((event) => events.push(event))
  feed('a\r\x1b[A\x1b[<0;5;3M\x1b[<0;5;3m\x1b[<65;1;1M\x1b[Z\x1b[200~x\ny')
  feed('z\x1b[201~')
  assert.deepEqual(events.map((e) => e.name || e.type), ['text', 'enter', 'up', 'click', 'wheel', 'shift-tab', 'paste'])
  assert.deepEqual(events[3], { type: 'click', x: 4, y: 2 })
  assert.equal(events.at(-1).text, 'x\nyz')
})

test('text is sanitized and wrapped by display width', () => {
  assert.equal(sanitize('a\x1b[31mb\x1b]0;title\x07c\x08‮'), 'abc')
  assert.equal(width('漢字ab'), 6)
  for (const line of wrap([{ text: 'word '.repeat(30) + 'x'.repeat(50) + '漢'.repeat(30) }], 20)) assert.ok(spansWidth(line) <= 20)
  for (const line of renderMarkdown('# T\n- item\n```js\nconst a = 1\n```\n|a|b|\n|-|-|\n|1|2|', 30)) assert.ok(spansWidth(line) <= 30)
})

test('clicking the status bar switches the model', async (t) => {
  const ui = boot(t)
  await wait()
  await ui.click('Gemini 3.8 Live')
  assert.match(ui.text(), /Transcribe/)
  await ui.click('Gemini 4 Live   ')
  assert.equal(ui.agent.session.model, 'gemini-4-live')
})

test('slash completion, shift tab and unknown commands', async (t) => {
  const ui = boot(t)
  await ui.send('/st')
  assert.match(ui.text(), /Session statistics/)
  await ui.send('\r')
  assert.match(ui.text(), /Total tokens/)
  await ui.send('\x1b[Z')
  assert.equal(ui.agent.config.get('permissionMode'), 'accept-edits')
  await ui.send('/nonsense\r')
  assert.match(ui.text(), /Unknown command/)
})

test('a prompt is sent and the permission panel is clickable', async (t) => {
  const ui = boot(t, (payload, socket) => {
    if (payload.realtimeInput) socket.reply({ toolCall: { functionCalls: [{ id: '1', name: 'run_shell', args: { command: 'echo clicked' } }] } })
    if (payload.toolResponse) socket.reply(said('finished'), complete())
  })
  await ui.send('run it\r')
  assert.match(ui.text(), /Allow Shell/)
  await ui.click('Yes')
  for (let i = 0; i < 100 && ui.app.busy; i += 1) await wait(100)
  await wait()
  assert.match(ui.text(), /finished/)
})

test('bare login asks for the key and takes a paste', async (t) => {
  const ui = boot(t)
  ui.app.readClipboard = async () => 'pasted-key\r\n'
  await ui.send('/login\r')
  assert.match(ui.text(), /API key ›/)
  await ui.send('\x1b[<2;5;5M')
  assert.doesNotMatch(ui.text(), /pasted-key/)
  await ui.send('\r')
  assert.equal(ui.agent.config.get('apiKey'), 'pasted-key')
  assert.match(ui.text(), /API key saved/)
  assert.doesNotMatch(ui.text(), /API key ›/)
})

test('system prompt is saved, shown for editing and cleared', async (t) => {
  const ui = boot(t)
  await ui.send('/system be brief\r')
  assert.equal(ui.agent.config.get('systemPrompt'), 'be brief')
  await ui.send('/system\r')
  assert.equal(ui.app.editor.value, '/system be brief')
  await ui.send('\x15/system clear\r')
  assert.equal(ui.agent.config.get('systemPrompt'), '')
  await ui.send('/system\r')
  assert.match(ui.text(), /System prompt: none/)
})

test('the api key is masked and kept out of history', async (t) => {
  const ui = boot(t)
  await ui.send('/login sekrit')
  assert.doesNotMatch(ui.text(), /sekrit/)
  await ui.send('\r')
  assert.equal(ui.agent.config.get('apiKey'), 'sekrit')
  assert.deepEqual(ui.app.editor.history, [])
})
