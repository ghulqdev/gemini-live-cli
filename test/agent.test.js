import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { complete, makeAgent, said, sandbox } from './helpers.js'
import { listSessions } from '../src/sessions.js'

const roles = (agent) => agent.session.messages.map((m) => m.role)
const call = (name, args, id = '1') => ({ toolCall: { functionCalls: [{ id, name, args }] } })

test('a turn streams the transcript, counts usage and saves the session', async (t) => {
  const { cwd } = sandbox(t)
  const { agent } = makeAgent(cwd, (payload, socket) => {
    if (payload.realtimeInput?.text) socket.reply(said('Hel'), said('lo'), { ...complete(), usageMetadata: { promptTokenCount: 10, responseTokenCount: 2, totalTokenCount: 12 } })
  })
  const result = await agent.send('hi')
  assert.equal(result.error, undefined)
  assert.deepEqual(agent.session.messages.map((m) => m.text), ['hi', 'Hello'])
  assert.equal(agent.session.usage.total, 12)
  assert.equal(listSessions(cwd).length, 1)
  assert.ok(!JSON.stringify(listSessions(cwd)).includes('test-key'))
})

test('a tool call runs and its result goes back to the model', async (t) => {
  const { cwd } = sandbox(t)
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'alpha')
  const { agent, sockets } = makeAgent(cwd, (payload, socket) => {
    if (payload.realtimeInput) socket.reply(call('read_file', { path: 'a.txt' }))
    if (payload.toolResponse) socket.reply(said('done'), complete())
  })
  await agent.send('read it')
  const response = sockets[0].sent.find((p) => p.toolResponse).toolResponse.functionResponses[0]
  assert.equal(response.response.output, '1\talpha')
  assert.deepEqual(roles(agent), ['user', 'tool', 'assistant'])
})

test('a declined edit never touches the disk', async (t) => {
  const { cwd } = sandbox(t)
  const { agent, sockets } = makeAgent(cwd, (payload, socket) => {
    if (payload.realtimeInput) socket.reply(call('write_file', { path: 'x.txt', content: 'x' }))
    if (payload.toolResponse) socket.reply(complete())
  })
  agent.approve = async () => 'no'
  await agent.send('write')
  assert.equal(fs.existsSync(path.join(cwd, 'x.txt')), false)
  assert.match(sockets[0].sent.at(-1).toolResponse.functionResponses[0].response.error, /declined/)
})

test('always allow stores a rule and stops asking', async (t) => {
  const { cwd } = sandbox(t)
  let asked = 0
  const { agent } = makeAgent(cwd, (payload, socket) => {
    if (payload.realtimeInput) socket.reply(call('write_file', { path: 'x.txt', content: 'x' }))
    if (payload.toolResponse) socket.reply(complete())
  })
  agent.approve = async () => {
    asked += 1
    return 'always'
  }
  await agent.send('write')
  await agent.send('write again')
  assert.equal(asked, 1)
  assert.deepEqual(agent.config.get('allow'), ['write_file'])
})

test('an in progress turn waits for the final one', async (t) => {
  const { cwd } = sandbox(t)
  const { agent } = makeAgent(cwd, (payload, socket) => {
    if (!payload.realtimeInput) return
    socket.reply(said('Checking.'), complete({ interactionStatus: 'IN_PROGRESS' }))
    setTimeout(() => socket.reply(said('Found.'), complete({ interactionStatus: 'IDLE' })), 20)
  })
  await agent.send('go')
  assert.equal(agent.session.messages.at(-1).text, 'Checking. Found.')
})

test('a long silent stretch of work is not cut off and the connection is kept alive', async (t) => {
  const { cwd } = sandbox(t)
  const { agent, sockets } = makeAgent(cwd, (payload, socket) => {
    if (!payload.realtimeInput?.text) return
    socket.reply(said('Working.'), complete({ interactionStatus: 'IN_PROGRESS' }), { serverContent: {} })
    setTimeout(() => socket.reply(said('Written.'), complete({ interactionStatus: 'IDLE' })), 400)
  }, { stallMs: 100, keepAliveMs: 50 })
  await agent.send('write a big file')
  assert.equal(agent.session.messages.at(-1).text, 'Working. Written.')
  assert.ok(sockets[0].sent.filter((p) => p.realtimeInput?.audio).length >= 3)
})

test('a silent server ends the turn with an error', async (t) => {
  const { cwd } = sandbox(t)
  const { agent } = makeAgent(cwd, () => {}, { stallMs: 30 })
  const result = await agent.send('hello?')
  assert.match(result.error.message, /No response/)
})

test('a quota close is reported and the next prompt replays history', async (t) => {
  const { cwd } = sandbox(t)
  let attempt = 0
  const { agent, sockets } = makeAgent(cwd, (payload, socket) => {
    if (!payload.realtimeInput) return
    attempt += 1
    if (attempt === 1) socket.drop(1011, 'You exceeded your current quota')
    else socket.reply(said('ok'), complete())
  })
  const first = await agent.send('remember zebra')
  assert.match(first.error.message, /Quota/)
  await agent.send('again')
  const instructions = JSON.stringify(sockets.at(-1).sent[0].setup.systemInstruction)
  assert.match(instructions, /remember zebra/)
})

test('interrupt keeps the partial reply above the notice', async (t) => {
  const { cwd } = sandbox(t)
  const { agent } = makeAgent(cwd, (payload, socket) => {
    if (payload.realtimeInput) socket.reply(said('one two'))
  })
  const pending = agent.send('count')
  await new Promise((resolve) => agent.once('text', resolve))
  agent.interrupt()
  await pending
  assert.deepEqual(roles(agent), ['user', 'assistant', 'info'])
  assert.equal(agent.session.resume, null)
})

test('compact replaces the history with the summary', async (t) => {
  const { cwd } = sandbox(t)
  const { agent } = makeAgent(cwd, (payload, socket) => {
    if (payload.realtimeInput?.text?.startsWith('Summarize')) socket.reply(call('show', { markdown: 'SUMMARY' }))
    else if (payload.realtimeInput) socket.reply(said('hi'), complete())
    if (payload.toolResponse) socket.reply(complete())
  })
  await agent.send('hello')
  assert.equal(await agent.summarize(), true)
  assert.equal(agent.session.summary, 'SUMMARY')
  assert.equal(agent.session.messages.length, 1)
})

test('a full context compacts first and the system prompt goes with every setup', async (t) => {
  const { cwd } = sandbox(t)
  const { agent, sockets } = makeAgent(cwd, (payload, socket) => {
    if (payload.realtimeInput?.text?.startsWith('Summarize')) socket.reply(call('show', { markdown: 'SUMMARY' }))
    else if (payload.realtimeInput?.text) socket.reply(said('ok'), complete())
    if (payload.toolResponse) socket.reply(complete())
  })
  agent.config.set('systemPrompt', 'ALWAYS-PIRATE')
  await agent.send('first')
  agent.session.usage.context = agent.model.window * 0.8
  await agent.send('second')
  const instructions = sockets.at(-1).sent[0].setup.systemInstruction.parts.map((p) => p.text).join('\n')
  assert.match(instructions, /ALWAYS-PIRATE/)
  assert.equal(instructions.match(/SUMMARY/g).length, 1)
  assert.deepEqual(roles(agent), ['summary', 'user', 'assistant'])
})

test('audio only models refuse text and get the right setup', async (t) => {
  const { cwd } = sandbox(t)
  const { agent } = makeAgent(cwd)
  agent.session.model = 'gemini-transcribe-live-1'
  await assert.rejects(agent.send('hi'), /audio only/)
  assert.deepEqual(agent.buildSetup().generationConfig, { responseModalities: ['TEXT'] })
  agent.session.model = 'gemini-4-live-translate'
  assert.equal(agent.buildSetup().generationConfig.translationConfig.targetLanguageCode, 'en')
  assert.equal(agent.buildSetup().tools, undefined)
})

test('setup follows each model and the settings', (t) => {
  const { cwd } = sandbox(t)
  const { agent } = makeAgent(cwd)
  const thinking = () => agent.buildSetup().generationConfig.thinkingConfig
  agent.session.model = 'gemini-3.8-live'
  assert.equal(thinking(), undefined)
  assert.equal(agent.buildSetup().tools[0].functionDeclarations[0].behavior, 'BLOCKING')
  agent.session.model = 'gemini-3.8-live-extended-thinking'
  assert.deepEqual(thinking(), { thinkingLevel: 'LOW' })
  agent.session.model = 'gemini-2.5-flash-native-audio-preview-12-2025'
  assert.deepEqual(thinking(), { thinkingBudget: 0 })
  agent.config.set('search', 'on')
  agent.config.set('tools', 'off')
  assert.deepEqual(agent.buildSetup().tools, [{ googleSearch: {} }])
})
