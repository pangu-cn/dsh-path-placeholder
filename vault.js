import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { loadMasterKey } from './master-key.js'

const kindPattern = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const tokenPattern = /^\$\{([A-Za-z][A-Za-z0-9_.-]{0,63})-([0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\}$/

function readIfPresent(file) {
  try { return readFileSync(file) } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

// Publish only complete, immutable files. A writer that dies before linkSync
// leaves an unreferenced temporary file without blocking any other process.
function publish(dir, name, bytes) {
  const temporary = join(dir, `.tmp-${randomUUID()}`)
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    try { linkSync(temporary, join(dir, name)) } catch (error) {
      if (error.code === 'EEXIST') return false
      throw error
    }
    if (process.platform !== 'win32') {
      const directoryFd = openSync(dir, 'r')
      try { fsyncSync(directoryFd) } finally { closeSync(directoryFd) }
    }
    return true
  } finally { unlinkSync(temporary) }
}

const derive = (key, text) => createHmac('sha256', key).update(text).digest()

const knownKinds = new Set(['API_KEY', 'TOKEN', 'PASSWORD', 'SK_KEY', 'PEM', 'JWT', 'CONNECTION_STRING', 'PERSON_NAME', 'ORG_NAME', 'ADDRESS', 'SessionId', 'ToolResultId'])
const protectedTokens = /\$\{[^{}\r\n]+\}|\{\{[A-Za-z][\w.-]*\}\}/g
const asciiWord = /[A-Za-z0-9_]/
const indexes = new Map()
const cleanup = new FinalizationRegistry(([dir, ref]) => {
  if (indexes.get(dir) === ref) indexes.delete(dir)
})

function sharedIndex(dir) {
  const live = indexes.get(dir)?.deref()
  if (live) return live
  const index = { trie: new Map(), loaded: new Set(), ready: false }
  const ref = new WeakRef(index)
  indexes.set(dir, ref)
  cleanup.register(index, [dir, ref])
  return index
}

function eligible(kind, value) {
  if (!knownKinds.has(kind) || !value.trim()) return false
  if (/\p{Script=Han}/u.test(value)) return [...value].length >= 2
  return value.length >= 4 && !/^(?:true|false|null|undefined|assistant|system|user|tool|function|object|string|number|array|text|message)$/i.test(value)
}

function addKnown(index, name, token, value) {
  if (index.loaded.has(name)) return
  let node = index.trie
  for (let i = 0; i < value.length; i++) {
    if (!node.has(value[i])) node.set(value[i], new Map())
    node = node.get(value[i])
  }
  // Equal raw values across kinds share a deterministic choice in free text.
  if (!node.token || token < node.token) node.token = token
  index.loaded.add(name)
}

function maskSegment(text, trie) {
  let result = '', start = 0
  for (let i = 0; i < text.length; i++) {
    if (i && asciiWord.test(text[i - 1]) && asciiWord.test(text[i])) continue
    let node = trie, token, end
    for (let j = i; j < text.length; j++) {
      node = node.get(text[j])
      if (!node) break
      if (node.token && !(j + 1 < text.length && asciiWord.test(text[j]) && asciiWord.test(text[j + 1]))) {
        token = node.token
        end = j + 1
      }
    }
    if (token) {
      result += text.slice(start, i) + token
      start = end
      i = end - 1
    }
  }
  return result + text.slice(start)
}

export function createVault(root, scope) {
  if (typeof root !== 'string' || !root || typeof scope !== 'string' || !scope) throw new TypeError('Vault requires a directory and a session scope')
  root = resolve(root)
  let session
  function open() {
    if (session) return session
    mkdirSync(root, { recursive: true, mode: 0o700 })
    const master = loadMasterKey(root, publish)
    const sessionKey = derive(master, JSON.stringify(['vault-v1', scope]))
    const dir = join(root, derive(sessionKey, 'directory').toString('hex'))
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    session = { dir, index: sharedIndex(dir), encryptionKey: derive(sessionKey, 'encryption'), aliasKey: derive(sessionKey, 'alias') }
    return session
  }

  const cache = new Map()
  function remember(token, value) {
    if (cache.size >= 256) cache.delete(cache.keys().next().value)
    cache.set(token, value)
  }

  function decode(context, bytes) {
    const decipher = createDecipheriv('aes-256-gcm', open().encryptionKey, bytes.subarray(0, 12))
    decipher.setAAD(Buffer.from(context))
    decipher.setAuthTag(bytes.subarray(12, 28))
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'))
  }

  function alias(kind, value) {
    if (typeof kind !== 'string' || !kindPattern.test(kind) || typeof value !== 'string') throw new TypeError('Invalid vault kind or value')
    const { dir, aliasKey, encryptionKey, index } = open()
    // UUIDv8 reserves the version and variant bits for application-defined IDs.
    const digest = derive(aliasKey, JSON.stringify([kind, value]))
    digest[6] = (digest[6] & 0x0f) | 0x80
    digest[8] = (digest[8] & 0x3f) | 0x80
    const hex = digest.toString('hex', 0, 16)
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    const token = '${' + kind + '-' + id + '}'
    if (cache.get(token) === value) return token
    const indexed = eligible(kind, value)
    const hash = derive(aliasKey, token).toString('hex')
    const name = indexed ? `known-${hash}` : hash
    const file = join(dir, name)
    let existing = readIfPresent(file)
    if (!existing) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv)
      cipher.setAAD(Buffer.from(indexed ? name : token))
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(indexed ? [token, value] : value), 'utf8'), cipher.final()])
      if (!publish(dir, name, Buffer.concat([iv, cipher.getAuthTag(), encrypted]))) existing = readFileSync(file)
    }
    if (existing) {
      const restored = indexed ? decode(name, existing)[1] : decode(token, existing)
      if (restored !== value) throw new Error('Vault alias collision')
    }
    if (indexed) addKnown(index, name, token, value)
    remember(token, value)
    return token
  }

  function restore(token) {
    if (typeof token !== 'string') return token
    if (cache.has(token)) return cache.get(token)
    const match = tokenPattern.exec(token)
    if (!match) return token
    const { dir, aliasKey } = open()
    const hash = derive(aliasKey, token).toString('hex')
    const name = `known-${hash}`
    const indexed = knownKinds.has(match[1]) && readIfPresent(join(dir, name))
    const bytes = indexed || readIfPresent(join(dir, hash))
    if (!bytes) return token
    const value = indexed ? decode(name, bytes)[1] : decode(token, bytes)
    remember(token, value)
    return value
  }
  function refreshKnown() {
    const { dir, index } = open()
    for (const name of readdirSync(dir)) {
      if (!/^known-[0-9a-f]{64}$/.test(name) || index.loaded.has(name)) continue
      const [token, value] = decode(name, readFileSync(join(dir, name)))
      addKnown(index, name, token, value)
    }
    index.ready = true
  }

  function maskKnown(text) {
    if (typeof text !== 'string' || !text) return text
    const { index } = open()
    if (!index.ready) refreshKnown()
    if (!index.trie.size) return text
    let result = '', start = 0
    for (const match of text.matchAll(protectedTokens)) {
      result += maskSegment(text.slice(start, match.index), index.trie) + match[0]
      start = match.index + match[0].length
    }
    return result + maskSegment(text.slice(start), index.trie)
  }
  return { alias, restore, maskKnown, refreshKnown }
}
