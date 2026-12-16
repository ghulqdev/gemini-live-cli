import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Agent } from '../src/agent.js'
import { Config } from '../src/config.js'

export function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gemlive-'))
  const cwd = path.join(root, 'work')
  fs.mkdirSync(cwd)
  const saved = { ...process.env }
  process.env.GEMLIVE_HOME = path.join(root, 'home')
  process.env.HOME = process.env.USERPROFILE = path.join(root, 'user')
  process.env.GEMINI_API_KEY = 'test-key'
  t.after(() => {
    process.env = saved
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { root, cwd }
}

export function fakeSocket(respond) {
  const sockets = []
  class FakeSocket {
    constructor(url) {
      this.url = url
      this.sent = []
      sockets.push(this)
      queueMicrotask(() => this.onopen())
    }

    send(data) {
      const payload = JSON.parse(data)
      this.sent.push(payload)
      if (payload.setup) return this.reply({ setupComplete: {} })
      respond?.(payload, this)
    }

    reply(...messages) {
      queueMicrotask(() => messages.forEach((message) => this.onmessage({ data: JSON.stringify(message) })))
    }

    drop(code, reason) {
      queueMicrotask(() => this.onclose({ code, reason }))
    }

    close() {}
  }
  return { FakeSocket, sockets }
}

export const said = (text) => ({ serverContent: { outputTranscription: { text } } })
export const complete = (extra = {}) => ({ serverContent: { turnComplete: true, ...extra } })

export function makeAgent(cwd, respond, options = {}) {
  const fake = fakeSocket(respond)
  const agent = new Agent({ config: new Config(cwd), cwd, WebSocketImpl: fake.FakeSocket, settleMs: 40, idleMs: 40, ...options })
  return { agent, sockets: fake.sockets }
}
