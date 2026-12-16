const level = (levels, fallback, upper) => ({ kind: 'level', levels, fallback, upper })

export const MODELS = [
  { id: 'gemini-4-live', label: 'Gemini 4 Live', mode: 'chat', window: 131072, thinking: level(['minimal', 'low', 'medium', 'high'], 'minimal', true), thoughts: true, blocking: (think) => think === 'minimal' },
  { id: 'gemini-3.8-live', label: 'Gemini 3.8 Live', mode: 'chat', window: 131072, blocking: () => true },
  { id: 'gemini-3.8-live-extended-thinking', label: 'Gemini 3.8 Live Extended Thinking', mode: 'chat', window: 131072, thinking: level(['low', 'medium', 'high'], 'low', true), thoughts: true },
  { id: 'gemini-3.1-flash-live-preview', label: 'Gemini 3 Flash Live', mode: 'chat', window: 131072, thinking: level(['minimal', 'low', 'medium', 'high'], 'minimal', false), thoughts: true },
  { id: 'gemini-2.5-flash-native-audio-preview-12-2025', label: 'Gemini 2.5 Flash Native Audio Dialog', mode: 'chat', window: 131072, thinking: { kind: 'budget', levels: ['off', 'low', 'medium', 'high'], fallback: 'off', budgets: { off: 0, low: 1024, medium: 4096, high: 16384 } }, thoughts: true },
  { id: 'gemini-4-live-translate', label: 'Gemini 4 Live Translate', mode: 'translate', window: 16384 },
  { id: 'gemini-3.5-live-translate-preview', label: 'Gemini 3.5 Live Translate', mode: 'translate', window: 16384 },
  { id: 'gemini-transcribe-live-1', label: 'Gemini Transcribe Live 1', mode: 'transcribe', window: 32768 },
  { id: 'gemini-3.5-transcribe-live', label: 'Gemini 3.5 Transcribe Live', mode: 'transcribe', window: 131072 },
]

export const DEFAULT_MODEL = 'gemini-3.8-live'

export function findModel(query) {
  const wanted = String(query).toLowerCase().replace(/^models\//, '')
  const exact = MODELS.find((m) => m.id === wanted || m.label.toLowerCase() === wanted)
  if (exact) return exact
  const partial = MODELS.filter((m) => m.id.includes(wanted) || m.label.toLowerCase().includes(wanted))
  if (partial.length === 1) return partial[0]
  if (/^[a-z0-9.-]+$/.test(wanted) && wanted.startsWith('gemini-')) {
    const mode = wanted.includes('translate') ? 'translate' : wanted.includes('transcribe') ? 'transcribe' : 'chat'
    return { id: wanted, label: wanted, mode, window: 131072 }
  }
  return null
}

export function thinkingChoice(model, requested) {
  if (!model.thinking) return null
  return model.thinking.levels.includes(requested) ? requested : model.thinking.fallback
}

export function thinkingConfig(model, requested, showThoughts) {
  const choice = thinkingChoice(model, requested)
  if (choice === null) return undefined
  const config = model.thinking.kind === 'budget'
    ? { thinkingBudget: model.thinking.budgets[choice] }
    : { thinkingLevel: model.thinking.upper ? choice.toUpperCase() : choice }
  if (showThoughts && model.thoughts) config.includeThoughts = true
  return config
}
