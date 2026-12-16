import { spawn, spawnSync } from 'node:child_process'

export const INPUT_RATE = 16000
export const CHUNK_BYTES = 3200

const available = new Map()

export function hasBinary(name) {
  if (!available.has(name)) available.set(name, !spawnSync(name, ['-version'], { stdio: 'ignore' }).error)
  return available.get(name)
}

export class Player {
  constructor() {
    this.process = null
  }

  write(chunk) {
    if (!hasBinary('ffplay')) return
    if (!this.process) {
      this.process = spawn('ffplay', ['-nodisp', '-autoexit', '-loglevel', 'quiet', '-f', 's16le', '-ar', '24000', '-ch_layout', 'mono', '-i', 'pipe:0'], { stdio: ['pipe', 'ignore', 'ignore'] })
      this.process.stdin.on('error', () => {})
      this.process.on('error', () => {})
    }
    this.process.stdin.write(chunk)
  }

  end() {
    this.process?.stdin.end()
    this.process = null
  }

  stop() {
    this.process?.kill()
    this.process = null
  }
}

export function decodeAudioFile(file) {
  return new Promise((resolve, reject) => {
    if (!hasBinary('ffmpeg')) return reject(new Error('ffmpeg is not installed'))
    const child = spawn('ffmpeg', ['-loglevel', 'error', '-i', file, '-f', 's16le', '-ar', String(INPUT_RATE), '-ac', '1', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] })
    const out = []
    let errors = ''
    child.stdout.on('data', (data) => out.push(data))
    child.stderr.on('data', (data) => (errors += data))
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(errors.trim() || 'ffmpeg failed'))))
  })
}

export function listMicrophones() {
  if (process.platform !== 'win32' || !hasBinary('ffmpeg')) return []
  const result = spawnSync('ffmpeg', ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { encoding: 'utf8' })
  return [...(result.stderr || '').matchAll(/"([^"]+)" \(audio\)/g)].map((match) => match[1])
}

function captureArgs(device) {
  if (process.platform === 'win32') {
    const name = device || listMicrophones()[0]
    if (!name) throw new Error('No microphone found')
    return ['-f', 'dshow', '-audio_buffer_size', '50', '-i', `audio=${name}`]
  }
  if (process.platform === 'darwin') return ['-f', 'avfoundation', '-i', `:${device || '0'}`]
  return ['-f', 'pulse', '-i', device || 'default']
}

export function startMicrophone(device, onChunk, onError) {
  if (!hasBinary('ffmpeg')) throw new Error('ffmpeg is not installed')
  const child = spawn('ffmpeg', ['-loglevel', 'error', ...captureArgs(device), '-f', 's16le', '-ar', String(INPUT_RATE), '-ac', '1', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let pending = Buffer.alloc(0)
  let errors = ''
  let stopped = false
  child.stdout.on('data', (data) => {
    pending = Buffer.concat([pending, data])
    while (pending.length >= CHUNK_BYTES) {
      onChunk(pending.subarray(0, CHUNK_BYTES))
      pending = pending.subarray(CHUNK_BYTES)
    }
  })
  child.stderr.on('data', (data) => (errors += data))
  child.on('error', (error) => onError(error))
  child.on('close', () => {
    if (!stopped) onError(new Error(errors.trim() || 'Microphone stopped'))
  })
  return () => {
    stopped = true
    child.kill()
  }
}
