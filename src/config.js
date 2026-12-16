import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_MODEL } from './models.js'

export const PERMISSION_MODES = ['default', 'accept-edits', 'plan', 'bypass']

export const SETTINGS = {
  model: { value: DEFAULT_MODEL, project: true },
  theme: { value: 'ember', project: true },
  voice: { value: 'Kore', project: true },
  think: { value: 'default', project: true, options: ['default', 'off', 'minimal', 'low', 'medium', 'high'] },
  thoughts: { value: false, project: true },
  speak: { value: false, project: false },
  search: { value: false, project: true },
  tools: { value: true, project: true },
  compression: { value: true, project: true },
  mouse: { value: true, project: true },
  target: { value: 'en', project: true },
  microphone: { value: '', project: false },
  permissionMode: { value: 'default', project: false, options: PERMISSION_MODES },
  apiKey: { value: '', project: false, secret: true },
  systemPrompt: { value: '', project: false },
  autoCompact: { value: true, project: true },
  allow: { value: [], project: false },
  dirs: { value: [], project: false },
}

export const home = () => process.env.GEMLIVE_HOME || path.join(os.homedir(), '.gemini-live')

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return fallback
    throw new Error(`Cannot read ${file}: ${error.message}`)
  }
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(temp, file)
}

export function coerce(key, raw) {
  const setting = SETTINGS[key]
  if (!setting) throw new Error(`Unknown setting: ${key}`)
  let value = raw
  if (typeof setting.value === 'boolean') {
    if (/^(true|on|yes|1)$/i.test(raw)) value = true
    else if (/^(false|off|no|0)$/i.test(raw)) value = false
    else if (typeof raw !== 'boolean') throw new Error(`${key} expects on or off`)
  } else if (Array.isArray(setting.value)) {
    value = Array.isArray(raw) ? raw : String(raw).split(',').map((item) => item.trim()).filter(Boolean)
  } else {
    value = String(raw)
  }
  if (setting.options && !setting.options.includes(value)) throw new Error(`${key} expects one of: ${setting.options.join(', ')}`)
  return value
}

export class Config {
  constructor(cwd) {
    this.userFile = path.join(home(), 'config.json')
    this.projectFile = path.join(cwd, '.gemini-live', 'settings.json')
    this.user = readJson(this.userFile, {})
    this.project = path.resolve(this.projectFile) === path.resolve(this.userFile) ? {} : readJson(this.projectFile, {})
    this.overrides = {}
  }

  get(key) {
    if (key in this.overrides) return this.overrides[key]
    if (SETTINGS[key].project && key in this.project) return this.project[key]
    return key in this.user ? this.user[key] : SETTINGS[key].value
  }

  set(key, raw) {
    const value = coerce(key, raw)
    this.user[key] = value
    delete this.overrides[key]
    delete this.project[key]
    writeJson(this.userFile, this.user)
    return value
  }

  override(key, raw) {
    this.overrides[key] = coerce(key, raw)
  }

  unset(key) {
    delete this.user[key]
    delete this.overrides[key]
    writeJson(this.userFile, this.user)
  }

  apiKey() {
    return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || this.get('apiKey')
  }

  describe() {
    return Object.keys(SETTINGS).map((key) => {
      const value = this.get(key)
      const shown = SETTINGS[key].secret ? (this.apiKey() ? 'set' : 'not set') : Array.isArray(value) ? value.join(', ') : String(value)
      return [key, shown]
    })
  }
}
