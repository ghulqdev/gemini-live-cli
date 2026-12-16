import { decodeAudioFile } from './audio.js'
import { allCommands } from './commands.js'
import { commandPrompt, skillPrompt } from './skills.js'
import { sanitize } from './tui/text.js'

function expandCommand(agent, prompt) {
  const match = prompt.match(/^\/(\S+)\s*([\s\S]*)$/)
  if (!match) return prompt
  const found = allCommands(agent).find((c) => c.name === match[1] && c.kind !== 'builtin')
  if (!found) return prompt
  return found.kind === 'skill' ? skillPrompt(found, match[2]) : commandPrompt(found, match[2])
}

export async function runPrint({ agent, prompt, audio, json, stdout = process.stdout, stderr = process.stderr }) {
  let written = ''
  let wrote = false
  const write = (text) => {
    wrote = true
    stdout.write(text)
  }
  agent.on('text', (reply) => {
    if (json || !reply) return
    const clean = sanitize(reply)
    write(clean.slice(written.length))
    written = clean
  })
  agent.on('message', (entry) => {
    if (entry.role === 'assistant') {
      if (written) write('\n')
      else if (!json) write(`${sanitize(entry.text)}\n`)
      written = ''
      return
    }
    if (json || agent.compacting) return
    if (entry.role === 'show' || entry.role === 'heard') write(`${sanitize(entry.text)}\n`)
    else if (entry.role === 'tool') stderr.write(`${entry.name} ${sanitize(entry.summary)}\n`)
  })
  agent.on('notice', (text) => stderr.write(`${sanitize(text)}\n`))
  const start = agent.session.messages.length
  const result = audio
    ? await agent.sendAudioBuffer(await decodeAudioFile(audio), audio)
    : await agent.send(expandCommand(agent, prompt), { display: prompt })
  const added = agent.session.messages.slice(start)
  if (json) {
    write(`${JSON.stringify({
      session: agent.session.id,
      model: agent.model.id,
      result: added.filter((m) => ['assistant', 'show', 'heard'].includes(m.role)).map((m) => m.text).join('\n'),
      error: result.error?.message || null,
      tools: added.filter((m) => m.role === 'tool').map(({ name, args, status }) => ({ name, args, status })),
      usage: agent.session.usage,
    })}\n`)
  } else if (result.error) stderr.write(`${sanitize(result.error.message)}\n`)
  if (!wrote && !result.error) stderr.write('No reply\n')
  agent.disconnect()
  return result.error ? 1 : 0
}
