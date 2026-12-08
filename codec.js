import { createPaths } from './paths.js'
import { fieldKind, maskSensitive } from './detect.js'
import { mapJson } from './json-map.js'
import { randomUUID } from 'node:crypto'

// Used by standalone codecs. The Host supplies a persistent per-session vault.
function memoryVault() {
  const tokens = new Map()
  const originals = new Map()
  return {
    alias(kind, value) {
      const key = JSON.stringify([kind, value])
      if (!tokens.has(key)) {
        const token = '${' + kind + '-' + randomUUID() + '}'
        tokens.set(key, token)
        originals.set(token, value)
      }
      return tokens.get(key)
    },
    restore(token) { return originals.get(token) ?? token }
  }
}

const tokenPattern = /\$\{[\w.-]+\}/g
const uuidBinding = /^\$\{[\w.]+-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\}$/i
const numberLexeme = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/
const protocol = /^(?:role|type|kind|object|finish_reason|stop_reason|protocol|jsonrpc|provider|model)$/i

function field(parent, name, record) {
  if (name === 'value' && typeof record.name === 'string' && fieldKind(record.name)) return record.name
  if (name === 'id' && (parent === 'session' || Object.hasOwn(record, 'isSeeded'))) return 'sessionId'
  if (name === 'id' && ['tool-call', 'tool-call-chunks', 'tool-call-delta'].includes(record.type)) return 'toolCallId'
  return name
}

function arrayFields(key, items) {
  const fields = items.map(() => key ?? '')
  if (/^(?:headers?|env)$/i.test(key ?? '') && items.length === 2 && typeof items[0] === 'string' && fieldKind(items[0])) fields[1] = items[0]
  if (key !== undefined && !/^(?:argv|args|arguments|command|cmd)$/i.test(key)) return fields
  for (let i = 0; i < items.length; i++) {
    const flag = items[i]
    if (flag === '--') break
    if (typeof flag !== 'string' || !/^--[\w.-]+$/.test(flag)) continue
    const name = flag.slice(2)
    if (fieldKind(name) && i + 1 < items.length && !String(items[i + 1] ?? '').startsWith('--')) fields[++i] = name
  }
  return fields
}

export function createCodec(cwd, options = {}) {
  const paths = createPaths(cwd, options)
  const vault = options.vault ?? memoryVault()
  const alias = (kind, value) => vault.alias(kind, value)
  function mask(text, key) {
    if (protocol.test(key ?? '')) return text
    const detected = maskSensitive(text, key, alias)
    return paths.mask(vault.maskKnown ? vault.maskKnown(detected) : detected)
  }
  const restore = text => paths.restore(text).replace(tokenPattern, token => uuidBinding.test(token) ? vault.restore(token) : token)

  function knownNumber(text) {
    if (!text.includes('_NUM-') || !uuidBinding.test(text)) return undefined
    const raw = vault.restore(text)
    return typeof raw === 'string' && numberLexeme.test(raw) ? raw : undefined
  }

  function map(value, direction, key) {
    const restoring = direction === 'restore'
    const transform = restoring ? restore : mask
    function number(raw, field) {
      const kind = !restoring && fieldKind(field)
      if (kind) return alias(kind + '_NUM', raw)
    }
    function literal(raw, decoded, field, isKey) {
      if (restoring && !isKey && !protocol.test(field ?? '')) {
        const numeric = knownNumber(decoded)
        if (numeric !== undefined) return numeric
      }
      const next = isKey ? transform(decoded) : map(decoded, direction, field)
      return next === decoded ? raw : JSON.stringify(next)
    }
    if (typeof value === 'string') {
      if (protocol.test(key ?? '')) return value
      if (restoring) {
        const numeric = knownNumber(value)
        if (numeric !== undefined) return Number(numeric)
      }
      // A JSON-looking password or token is still one string credential.
      if (fieldKind(key)) return transform(value, key)
      return mapJson(value, key, { number, field, arrayFields, literal }) ?? transform(value, key)
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return number(Object.is(value, -0) ? '-0' : String(value), key) ?? value
    }
    if (!value || typeof value !== 'object') return value
    const array = Array.isArray(value)
    if (!array && ![null, Object.prototype].includes(Object.getPrototypeOf(value))) return value
    const fields = array && arrayFields(key, value)
    const chunkKey = value.type === 'tool-call-chunks' ? 'args' : ['text-chunks', 'reasoning-chunks'].includes(value.type) ? 'texts' : undefined
    let source = value
    if (chunkKey && Array.isArray(value[chunkKey]) && value[chunkKey].every(part => typeof part === 'string')) {
      const joined = value[chunkKey].join('')
      const mapped = chunkKey === 'args' ? map(joined, direction) : transform(joined)
      if (mapped !== joined) source = { ...value, [chunkKey]: value[chunkKey].map((_, i) => i ? '' : mapped) }
    }
    const result = array ? new Array(value.length) : Object.create(Object.getPrototypeOf(value))
    let changed = source !== value
    for (const [name, child] of Object.entries(source)) {
      const nextKey = transform(name)
      const childField = array ? fields[name] : field(key, name, source)
      const next = name === chunkKey && source !== value ? child : map(child, direction, childField)
      if (Object.hasOwn(result, nextKey)) throw new Error('Placeholder collision in object keys')
      Object.defineProperty(result, nextKey, { value: next, enumerable: true, writable: true, configurable: true })
      changed ||= nextKey !== name || !Object.is(child, next)
    }
    return changed ? result : value
  }
  return { mask, restore, map, refresh: () => vault.refreshKnown?.() }
}
