import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { home, readJson, writeJson } from './config.js'

const HANDLE_TTL_MS = 2 * 60 * 60 * 1000
const directory = () => path.join(home(), 'sessions')
const fileFor = (id) => path.join(directory(), `${id}.json`)

export const emptyUsage = () => ({ input: 0, output: 0, thoughts: 0, total: 0, context: 0, turns: 0, toolCalls: 0, apiMs: 0 })

export function createSession(cwd, model) {
  const now = new Date().toISOString()
  const id = `${now.slice(0, 19).replace(/[-:T]/g, '')}-${crypto.randomBytes(3).toString('hex')}`
  return { id, name: '', cwd, model, dirs: [], created: now, updated: now, messages: [], usage: emptyUsage(), byModel: {}, resume: null, summary: '' }
}

export function saveSession(session) {
  if (!session.messages.length) return
  session.updated = new Date().toISOString()
  writeJson(fileFor(session.id), session)
}

export function listSessions(cwd) {
  let names
  try {
    names = fs.readdirSync(directory())
  } catch {
    return []
  }
  return names
    .filter((name) => name.endsWith('.json'))
    .flatMap((name) => {
      try {
        return [readJson(path.join(directory(), name), null)]
      } catch {
        return []
      }
    })
    .filter((session) => session && (!cwd || session.cwd === cwd))
    .sort((a, b) => b.updated.localeCompare(a.updated))
}

export function findSession(query) {
  const all = listSessions()
  const session = all.find((s) => s.id === query || s.name === query) || all.find((s) => s.id.startsWith(query))
  return session || null
}

export function deleteSession(id) {
  fs.rmSync(fileFor(path.basename(id)), { force: true })
}

export function sessionTitle(session) {
  if (session.name) return session.name
  const first = session.messages.find((m) => m.role === 'user')
  return first ? first.text.replace(/\s+/g, ' ').slice(0, 60) : 'empty'
}

export function freshHandle(session, signature) {
  const resume = session.resume
  if (!resume || resume.signature !== signature) return null
  return Date.now() - resume.at < HANDLE_TTL_MS ? resume.handle : null
}

export function historyText(session, limit = 60000) {
  const lines = session.messages
    .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'tool' || m.role === 'show')
    .map((m) => {
      if (m.role === 'tool') return `tool ${m.name} ${JSON.stringify(m.args).slice(0, 200)} -> ${String(m.result).slice(0, 600)}`
      return `${m.role === 'user' ? 'user' : 'assistant'}: ${m.text}`
    })
  const body = lines.join('\n').slice(-limit)
  return [session.summary && `Summary of earlier conversation:\n${session.summary}`, body].filter(Boolean).join('\n\n')
}

export function exportMarkdown(session) {
  const blocks = session.messages.map((m) => {
    if (m.role === 'user') return `## You\n\n${m.text}`
    if (m.role === 'assistant') return `## Gemini\n\n${m.text}`
    if (m.role === 'show' || m.role === 'summary') return m.text
    if (m.role === 'tool') return `> ${m.name} ${JSON.stringify(m.args)}`
    return `> ${m.text}`
  })
  return `# ${sessionTitle(session)}\n\n${blocks.join('\n\n')}\n`
}
