// llm/stream sees the immutable, log-derived request. DSH projects files,
// images and tool history later, immediately before calling forAdapter().
function maskForAdapter(options, codec) {
  codec.refresh?.()
  const result = { ...options }
  for (const key of ['system', 'messages', 'stop']) {
    if (options[key] !== undefined) result[key] = codec.map(options[key], 'mask')
  }
  // Function names, property names, types and enum values are a contract. Only
  // human-facing schema descriptions and examples are eligible for masking.
  function schema(node) {
    if (Array.isArray(node)) return node.map(schema)
    if (!node || typeof node !== 'object') return node
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key,
      ['description', 'title', 'examples', 'default'].includes(key) ? codec.map(value, 'mask') : schema(value)]))
  }
  if (options.tools) result.tools = schema(options.tools)
  if (options.toolHistory) result.toolHistory = schema(options.toolHistory)
  // Tool correlation fields must remain valid provider identifiers.
  const wireId = value => typeof value === 'string' ? value.replace(/^\$\{ToolResultId-([\da-f-]+)\}$/, 'call_$1') : value
  if (Array.isArray(result.messages)) result.messages = result.messages.map(message => {
    const copy = { ...message }
    if (message.toolCallId) copy.toolCallId = wireId(message.toolCallId)
    if (message.source?.callId) copy.source = { ...message.source, callId: wireId(message.source.callId) }
    if (Array.isArray(message.content)) copy.content = message.content.map(block => block.type === 'tool-call' ? { ...block, id: wireId(block.id) } : block)
    return copy
  })
  return result
}

function pendingPrefix(text) {
  const start = text.lastIndexOf('$')
  if (start < 0) return text.length
  const suffix = text.slice(start)
  return /^\$(?:\{[\w.-]{0,95})?$/.test(suffix) ? start : text.length
}

// Invalid arguments are delivered to the normal tool parser as received. For
// valid JSON the codec rewrites decoded string literals with JSON escaping.
function restoreArguments(text, codec) {
  try { JSON.parse(text) } catch { return text }
  return codec.map(text, 'restore')
}

async function* restoreStream(stream, codec) {
  const pending = new Map()
  function* flush(index) {
    const entry = pending.get(index)
    if (!entry) return
    pending.delete(index)
    if (entry.parts) {
      yield { ...entry.chunk, argumentsDelta: restoreArguments(entry.parts.join(''), codec) }
    } else {
      yield { ...entry.chunk, text: codec.restore(entry.tail) }
    }
  }
  for await (const chunk of stream) {
    const { index } = chunk
    if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
      const text = (pending.get(index)?.tail ?? '') + chunk.text
      const cut = pendingPrefix(text)
      if (cut === text.length) pending.delete(index)
      else pending.set(index, { chunk, tail: text.slice(cut) })
      if (cut) yield { ...chunk, text: codec.restore(text.slice(0, cut)) }
    } else if (chunk.type === 'tool-call-delta') {
      const entry = pending.get(index) ?? { chunk, parts: [] }
      entry.parts.push(chunk.argumentsDelta)
      pending.set(index, entry)
      // Publish tool identity immediately, including names supplied late.
      if (entry.parts.length === 1 || chunk.name !== undefined) {
        entry.chunk = { ...chunk }
        yield { ...chunk, argumentsDelta: '' }
      }
    } else if (chunk.type === 'block-end') {
      yield* flush(index)
      const block = chunk.block
      if (block.type === 'tool-call') {
        yield { ...chunk, block: { ...block, arguments: restoreArguments(block.arguments, codec) } }
      } else if (block.type === 'text' || block.type === 'reasoning') {
        yield { ...chunk, block: { ...block, text: codec.restore(block.text) } }
      } else yield chunk
    } else if (chunk.type === 'finish') {
      for (const key of pending.keys()) yield* flush(key)
      // Provider replay state is opaque and may be signed. Keep it verbatim.
      yield { ...chunk, reason: codec.map(chunk.reason, 'restore') }
    } else yield chunk
  }
  for (const key of pending.keys()) yield* flush(key)
}

export function installNetwork(ctx, codecForSession) {
  const llm = ctx.llm
  const requestCodecs = new WeakMap()
  function requestCodec(options) {
    if (options.sessionId || !options.signal) return codecForSession(options.sessionId)
    if (!requestCodecs.has(options.signal)) requestCodecs.set(options.signal, codecForSession())
    return requestCodecs.get(options.signal)
  }
  ctx.effect(() => {
    const prior = Object.getOwnPropertyDescriptor(llm, 'forAdapter')
    const original = llm.forAdapter
    if (typeof original !== 'function') throw new Error('Unsupported DSH LLM adapter boundary (forAdapter)')
    function forAdapter(options, adapter) {
      const projected = original.call(this, options, adapter)
      return maskForAdapter(projected, requestCodec(options))
    }
    Object.defineProperty(llm, 'forAdapter', { configurable: true, writable: true, value: forAdapter })
    return () => {
      if (Object.getOwnPropertyDescriptor(llm, 'forAdapter')?.value !== forAdapter) return
      if (prior) Object.defineProperty(llm, 'forAdapter', prior)
      else delete llm.forAdapter
    }
  })
  ctx.on('llm/stream', (options, next) => restoreStream(next(), requestCodec(options)), { global: true, prepend: true })
  ctx.on('session-telemetry/record', (record, next) => {
    const id = record.sourceEvent?.sessionId ?? record.attributes['session.id']
    return codecForSession(id, record.attributes['session.cwd']).map(next(), 'mask')
  }, { global: true, prepend: true })
}
