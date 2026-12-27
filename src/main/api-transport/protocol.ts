import { ErrorCode as Code, type ApiConfig, type ApiProtocol } from '@shared/contracts'
import { ensure, Fault } from './network'

export type Message = { role: 'system' | 'user' | 'assistant'; text: string }

export function payload({ apiProtocol, model }: ApiConfig, input: readonly Message[]) {
  ensure(input.some(m => m.role === 'user') && input.every(m =>
    ['system', 'user', 'assistant'].includes(m.role) && typeof m.text === 'string'), Code.INVALID)
  const system = input.filter(m => m.role === 'system').map(m => m.text).join('\n\n')
  const turns = input.filter(m => m.role !== 'system')
  const messages = (list: readonly Message[]) => list.map(({ role, text }) => ({ role, content: text }))
  switch (apiProtocol) {
    case 'openai-compatible': return { route: '/chat/completions',
      body: { model, stream: true, messages: messages(input) } }
    case 'anthropic': return { route: '/messages',
      body: { model, stream: true, max_tokens: 4096, ...(system && { system }), messages: messages(turns) } }
    case 'gemini': return { route: '/models/' + model + ':streamGenerateContent?alt=sse',
      body: { ...(system && { systemInstruction: { parts: [{ text: system }] } }),
        contents: turns.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text }] })) } }
  }
}

export function auth(protocol: ApiProtocol, key: string): Record<string, string> {
  switch (protocol) {
    case 'anthropic': return { 'anthropic-version': '2023-06-01', 'x-api-key': key }
    case 'gemini': return { 'x-goog-api-key': key }
    case 'openai-compatible': return { Authorization: 'Bearer ' + key }
  }
}

export function json(data: string) {
  try {
    const obj = JSON.parse(data)
    ensure(obj && typeof obj === 'object' && !Array.isArray(obj))
    return obj
  } catch { throw new Fault(Code.PROTOCOL_ERROR) }
}

export function statusError(status: number, detail?: unknown) {
  const fields = detail && typeof detail === 'object' ? detail as Record<string, unknown> : {}
  const has = (...codes: string[]) => [fields.code, fields.type, fields.status].some(c =>
    typeof c === 'string' && codes.includes(c))
  if (has('insufficient_quota', 'quota_exhausted', 'billing_hard_limit_reached', 'insufficient_balance') || status === 402)
    return Code.QUOTA_EXHAUSTED
  if (has('model_not_found', 'not_found_error', 'NOT_FOUND') || status === 404) return Code.MODEL_NOT_FOUND
  if (has('authentication_error', 'permission_error', 'invalid_api_key', 'UNAUTHENTICATED', 'PERMISSION_DENIED') ||
    status === 401 || status === 403) return Code.AUTH_REQUIRED
  if (has('rate_limit_error', 'rate_limit_exceeded', 'RESOURCE_EXHAUSTED') || status === 429) return Code.RATE_LIMITED
  if (status >= 500 || has('overloaded_error', 'api_error', 'UNAVAILABLE')) return Code.NETWORK_ERROR
  return Code.PROTOCOL_ERROR
}

export function metadata(config: ApiConfig, raw: string) {
  const obj = json(raw)
  if (obj.error) throw new Fault(statusError(200, obj.error))
  const named = config.apiPreset === 'ollama' || config.apiProtocol === 'gemini'
  const rows = named ? obj.models : obj.data
  ensure(Array.isArray(rows) && rows.every(row => {
    const value = named ? row?.name : row?.id
    return typeof value === 'string' && value.length > 0
  }))
}

// Stateful decoders emit only text. EOF alone is never an acknowledgement.
export function decoder(protocol: ApiProtocol) {
  let truncated = false
  let started = false, stopped = false, done = false, block = false, index = 0, visible = false
  function decode(raw: string, event: string) {
    ensure(!done)
    if (protocol === 'openai-compatible' && raw === '[DONE]') {
      ensure(stopped)
      done = true
      return
    }
    const obj = json(raw)
    if (obj.error || event === 'error' || obj.type === 'error') throw new Fault(statusError(200, obj.error))
    if (protocol === 'openai-compatible') {
      ensure(Array.isArray(obj.choices))
      if (!obj.choices.length) { ensure(obj.usage); return }
      ensure(!obj.choices.some((item: {delta?: Record<string,unknown>}) =>
        item?.delta?.tool_calls || item?.delta?.function_call))
      const choice = obj.choices[0]
      ensure(!stopped && choice?.delta && !Array.isArray(choice.delta) && typeof choice.delta === 'object' &&
        !choice.delta.tool_calls && !choice.delta.function_call && !choice.delta.refusal)
      if (choice.finish_reason != null) {
        truncated = choice.finish_reason === 'length'
        ensure(truncated || choice.finish_reason === 'stop')
        stopped = true
      }
      return choice.delta.content ?? ''
    }
    ensure(!stopped || protocol === 'anthropic')
    if (protocol === 'gemini') {
      const first = obj.candidates?.[0]
      ensure(!obj.promptFeedback?.blockReason && Array.isArray(obj.candidates) && first &&
        !first.safetyRatings?.some((r: { blocked?: boolean }) => r.blocked))
      if (first.finishReason != null) {
        truncated = first.finishReason === 'MAX_TOKENS'
        ensure(truncated || first.finishReason === 'STOP')
        stopped = done = true
      }
      const parts = first.content?.parts ?? []
      ensure(Array.isArray(parts) && (parts.length || done))
      let text = ''
      for (const part of parts) {
        ensure(typeof part?.text === 'string' && !part.functionCall && !part.functionResponse &&
          !part.executableCode && !part.codeExecutionResult)
        if (!part.thought) text += part.text
      }
      return text
    }
    ensure(typeof obj.type === 'string' && (!event || event === 'message' || obj.type === event))
    switch (obj.type) {
      case 'ping': return
      case 'message_start':
        ensure(!started && !obj.message?.content?.length && !obj.message?.stop_reason)
        started = true
        return
      case 'content_block_start':
        ensure(started && !stopped && !block && obj.index === index && obj.content_block?.type === 'text')
        block = true
        return obj.content_block.text ?? ''
      case 'content_block_delta':
        ensure(block && obj.index === index && obj.delta?.type === 'text_delta' && typeof obj.delta.text === 'string')
        return obj.delta.text
      case 'content_block_stop':
        ensure(block && obj.index === index)
        index++
        block = false
        return
      case 'message_delta':
        truncated = obj.delta?.stop_reason === 'max_tokens'
        ensure(started && !block && !stopped && (truncated || ['end_turn', 'stop_sequence'].includes(obj.delta?.stop_reason)))
        stopped = true
        return
      case 'message_stop':
        ensure(stopped)
        done = true
        return
      default: throw new Fault(Code.PROTOCOL_ERROR)
    }
  }
  return {
    frame(data: string, event: string) {
      const text = decode(data, event) ?? ''
      ensure(typeof text === 'string')
      visible ||= !!text
      return text as string
    },
    end() {
      ensure(done && (visible || truncated))
      return { truncated }
    },
  }
}
