import { createCodec } from './codec.js'

// Read descriptors, not proxy-bound methods: Cordis creates a fresh callable
// for each property access. Preserve the receiver and the original ownership.
function wrap(target, key, build) {
  const own = Object.getOwnPropertyDescriptor(target, key)
  let desc = own
  for (let proto = target; !desc && proto; proto = Object.getPrototypeOf(proto)) {
    desc = Object.getOwnPropertyDescriptor(proto, key)
  }
  if (typeof desc?.value !== 'function') throw new Error(`Unsupported JSONL method: ${key}`)
  const value = build(desc.value)
  Object.defineProperty(target, key, { configurable: true, writable: true, value })
  return () => {
    if (Object.getOwnPropertyDescriptor(target, key)?.value !== value) return
    if (own) Object.defineProperty(target, key, own)
    else delete target[key]
  }
}

export function installStorage(ctx, codecForSession = (_, cwd) => createCodec(cwd)) {
  const storage = ctx.sessionPersistence
  // DSH 0.2.0-rc.2: no public serialization hook. The live-event drain
  // bypasses handle.append, but shares persistBatch with explicit writes.
  const tracker = storage.tracker
  if (storage.name !== 'session-persistence-jsonl' || !(tracker?.openHandles instanceof Set) ||
      typeof tracker.adopt !== 'function' || typeof storage.persistBatch !== 'function') {
    throw new Error('dsh-path-placeholder: unsupported sessionPersistence; expected the DSH JSONL backend (tested on 0.2.0-rc.2)')
  }
  return ctx.effect(() => {
    const codecs = new WeakMap()
    function codec(header) {
      if (!codecs.has(header)) codecs.set(header, codecForSession(header.id, header.cwd ?? process.cwd()))
      return codecs.get(header)
    }
    const undoReads = new WeakMap()
    function attach(handle) {
      if (!undoReads.has(handle)) undoReads.set(handle, wrap(handle, 'read', original => async function (...args) {
        const result = await original.apply(this, args)
        const events = codec(this.header).map(result.events, 'restore')
        if (events === result.events) return result
        // Unchanged descendants may alias the backend's frozen cache. Detached
        // results must be exclusively owned before Session adopts their seed.
        return { ...result, eventState: 'detached', events: structuredClone(events) }
      }))
      return handle
    }
    const undo = []
    const dispose = () => {
      for (const remove of undo.reverse()) remove()
      for (const handle of tracker.openHandles) undoReads.get(handle)?.()
    }
    try {
      undo.push(wrap(storage, 'persistBatch', original => function (header, events, ...rest) {
        const mapper = codec(header)
        mapper.refresh?.()
        return original.call(this, header, mapper.map(events, 'mask'), ...rest)
      }))
      // adopt also catches a create/open that was in flight at activation.
      undo.push(wrap(tracker, 'adopt', original => function (handle) {
        attach(handle)
        return original.call(this, handle)
      }))
      for (const handle of tracker.openHandles) attach(handle)
      return dispose
    } catch (error) {
      dispose()
      throw error
    }
  }, 'path-placeholder session storage')
}
