import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { home } from './config.js'

export function parseFrontmatter(source) {
  const match = source.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!match) return { meta: {}, body: source }
  const meta = {}
  let key = null
  for (const line of match[1].split(/\r?\n/)) {
    const entry = line.match(/^([\w-]+):\s*(.*)$/)
    if (entry) {
      key = entry[1]
      meta[key] = /^[>|][+-]?$/.test(entry[2]) ? '' : entry[2].replace(/^(["'])(.*)\1$/, '$2')
    } else if (key && /^\s+\S/.test(line)) {
      meta[key] = `${meta[key]} ${line.trim()}`.trim()
    }
  }
  return { meta, body: source.slice(match[0].length) }
}

function roots(cwd, extraDirs, folder) {
  const bases = [cwd, ...extraDirs].flatMap((dir) => [path.join(dir, '.gemini-live', folder), path.join(dir, '.claude', folder)])
  return [...new Set([...bases, path.join(home(), folder), path.join(os.homedir(), '.claude', folder)])]
}

function entries(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

export function loadSkills(cwd, extraDirs = []) {
  const found = new Map()
  for (const root of roots(cwd, extraDirs, 'skills')) {
    for (const entry of entries(root)) {
      const dir = path.join(root, entry.name)
      const source = read(path.join(dir, 'SKILL.md'))
      if (source === null) continue
      const { meta, body } = parseFrontmatter(source)
      const name = (meta.name || entry.name).replace(/\s+/g, '-')
      if (!found.has(name)) found.set(name, { name, description: meta.description || '', body, dir })
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export function loadCustomCommands(cwd, extraDirs = []) {
  const found = new Map()
  for (const root of roots(cwd, extraDirs, 'commands')) {
    for (const entry of entries(root)) {
      if (!entry.name.endsWith('.md')) continue
      const source = read(path.join(root, entry.name))
      if (source === null) continue
      const { meta, body } = parseFrontmatter(source)
      const name = entry.name.slice(0, -3)
      if (!found.has(name)) found.set(name, { name, description: meta.description || 'custom command', body })
    }
  }
  return [...found.values()]
}

export function skillPrompt(skill, args) {
  return `Skill "${skill.name}" from ${skill.dir}:\n\n${skill.body.trim()}\n\n${args ? `Task: ${args}` : 'Apply this skill now.'}`
}

export function commandPrompt(command, args) {
  return command.body.includes('$ARGUMENTS') ? command.body.replaceAll('$ARGUMENTS', args) : `${command.body.trim()}\n\n${args}`.trim()
}
