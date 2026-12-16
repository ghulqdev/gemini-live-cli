const ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'

export const scrubSecrets = (text) => String(text).replace(/([?&]key=)[^&\s"']+/g, '$1***').replace(/\b(AIza[\w-]{20,}|AQ\.[\w-]{20,})/g, '***')

export function explainClose(code, reason) {
  const text = scrubSecrets(reason || '')
  if (/quota|rate/i.test(text)) return 'Quota exceeded for this model. Wait a moment or switch with /model.'
  if (/api key|unauthenticated|permission/i.test(text)) return `API key rejected. ${text}`
  return text || `Connection closed (${code})`
}

export class LiveError extends Error {
  constructor(code, reason) {
    super(explainClose(code, reason))
    this.code = code
    this.reason = reason
  }
}

export class LiveConnection {
  constructor({ apiKey, setup, onMessage, onClose, WebSocketImpl = globalThis.WebSocket, timeoutMs = 20000 }) {
    Object.assign(this, { apiKey, setup, onMessage, onClose, WebSocketImpl, timeoutMs })
    this.socket = null
    this.open = false
  }

  connect() {
    return new Promise((resolve, reject) => {
      const socket = new this.WebSocketImpl(`${ENDPOINT}?key=${encodeURIComponent(this.apiKey)}`)
      this.socket = socket
      let settled = false
      let queue = Promise.resolve()
      const fail = (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      }
      const timer = setTimeout(() => {
        fail(new LiveError(0, 'Timed out while connecting'))
        this.close()
      }, this.timeoutMs)
      socket.onopen = () => socket.send(JSON.stringify({ setup: this.setup }))
      socket.onerror = () => {}
      socket.onclose = (event) => {
        const wasOpen = this.open
        this.open = false
        queue.then(() => {
          fail(new LiveError(event.code, event.reason))
          if (wasOpen && this.socket === socket) this.onClose?.(new LiveError(event.code, event.reason))
        })
      }
      socket.onmessage = (event) => {
        queue = queue.then(async () => {
          const raw = typeof event.data === 'string' ? event.data : event.data.text ? await event.data.text() : Buffer.from(event.data).toString('utf8')
          const message = JSON.parse(raw)
          if (message.setupComplete) {
            this.open = true
            settled = true
            clearTimeout(timer)
            resolve(this)
            return
          }
          if (this.socket === socket) this.onMessage?.(message)
        }).catch((error) => fail(error))
      }
    })
  }

  send(payload) {
    if (!this.open) throw new LiveError(0, 'Not connected')
    this.socket.send(JSON.stringify(payload))
  }

  close() {
    const socket = this.socket
    this.socket = null
    this.open = false
    try {
      socket?.close()
    } catch {}
  }
}
