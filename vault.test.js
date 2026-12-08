import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createCipheriv, createHmac, randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { createVault } from './vault.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'vault-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('cold restore preserves distinct values, types, and session boundaries', t => {
  const root = fixture(t)
  const scope = 'private/session-one'
  const values = ['a-long-secret-000001', 'b-long-secret-000002', '', '\ud800\u0000😃']
  const first = createVault(root, scope)
  const tokens = values.map(value => first.alias('Secret', value))
  assert.equal(new Set(tokens).size, values.length)
  const cold = createVault(root, scope)
  const other = createVault(root, 'session-two')
  for (const [index, token] of tokens.entries()) {
    assert.match(token, /^\$\{Secret-[\da-f]{8}-[\da-f]{4}-8[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}\}$/)
    assert.equal(cold.restore(token), values[index])
    assert.equal(cold.alias('Secret', values[index]), token)
    assert.notEqual(other.alias('Secret', values[index]), token)
    assert.equal(other.restore(token), token)
    assert.notEqual(first.alias('SessionId', values[index]), token)
  }
  for (const unknown of ['${Secret}', tokens[0].replace('Secret', 'URL'), null]) assert.equal(cold.restore(unknown), unknown)
  for (const name of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!name.isFile()) continue
    const bytes = readFileSync(join(name.parentPath, name.name))
    for (const plaintext of [scope, values[0], values[1], tokens[0]]) assert.equal(bytes.includes(Buffer.from(plaintext)), false)
  }
})

test('fresh processes can race on key creation, shared aliases and independent values', async t => {
  const root = fixture(t)
  const child = `import { createVault } from ${JSON.stringify(new URL('./vault.js', import.meta.url).href)};
    const vault = createVault(process.argv[1], 'scope');
    const aliases = ['shared', process.argv[2]].map(value => vault.alias('URL', value));
    console.log(JSON.stringify(aliases));`
  const rows = await Promise.all(Array.from({ length: 8 }, async (_, i) => {
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', child, root, String(i)])
    return JSON.parse(stdout)
  }))
  const vault = createVault(root, 'scope')
  for (const [i, [shared, unique]] of rows.entries()) {
    assert.equal(shared, rows[0][0])
    assert.equal(vault.restore(shared), 'shared')
    assert.equal(vault.restore(unique), String(i))
  }
})

test('known values share a session index, prefer longest matches and preserve placeholders', t => {
  const root = fixture(t)
  const reader = createVault(root, 'scope')
  const writer = createVault(root, 'scope')
  assert.equal(reader.maskKnown('empty'), 'empty')
  const short = writer.alias('PERSON_NAME', 'June')
  const long = writer.alias('PERSON_NAME', 'June West')
  const cn = writer.alias('ORG_NAME', '虚构组织')
  writer.alias('PASSWORD', 'a')
  writer.alias('SessionId', 'user')
  writer.alias('URL', 'unnamed endpoint')
  const input = 'June West / June / Juneau / 在虚构组织工作 / ${June} {{June}} user a unnamed endpoint'
  assert.equal(reader.maskKnown(input), `${long} / ${short} / Juneau / 在${cn}工作 / ` + '${June} {{June}} user a unnamed endpoint')
  assert.equal(createVault(root, 'other').maskKnown(input), input)
})

test('request refresh discovers other processes and fresh processes mask persisted values', async t => {
  const root = fixture(t)
  const reader = createVault(root, 'scope')
  const secret = 'fixture_token_ABCDEF'
  assert.equal(reader.maskKnown(secret), secret)
  const child = `import { createVault } from ${JSON.stringify(new URL('./vault.js', import.meta.url).href)};
    const v = createVault(process.argv[1], 'scope');
    console.log(process.argv[2] === 'write' ? v.alias('TOKEN', process.argv[3]) : v.maskKnown(process.argv[3]));`
  const run = async mode => (await promisify(execFile)(process.execPath, ['--input-type=module', '-e', child, root, mode, secret])).stdout.trim()
  const token = await run('write')
  assert.equal(await run('read'), token)
  reader.refreshKnown()
  assert.equal(reader.maskKnown(secret), token)
  assert.equal(reader.restore(token), secret)
})

test('Windows migrates an existing AES key and cold-opens pre-upgrade ciphertext', { skip: process.platform !== 'win32' }, async t => {
  const root = fixture(t)
  const key = randomBytes(32)
  const keyFile = join(root, 'vault-v1.key')
  writeFileSync(keyFile, key)
  const derive = (k, msg) => createHmac('sha256', k).update(msg).digest()
  const session = derive(key, JSON.stringify(['vault-v1', 'old']))
  const folder = join(root, derive(session, 'directory').toString('hex'))
  mkdirSync(folder)
  const token = '$' + '{URL-41234567-1234-8123-8123-123456789abc}'
  const name = derive(derive(session, 'alias'), token).toString('hex')
  const value = randomBytes(15).toString('hex')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', derive(session, 'encryption'), iv)
  cipher.setAAD(Buffer.from(token))
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
  writeFileSync(join(folder, name), Buffer.concat([iv, cipher.getAuthTag(), encrypted]))
  assert.equal(createVault(root, 'old').restore(token), value)
  const migrated = readFileSync(keyFile)
  assert.ok(migrated.length > 32)
  assert.ok(!migrated.includes(key))
  const code = `import { createVault } from ${JSON.stringify(new URL('./vault.js', import.meta.url).href)}; console.log(createVault(process.argv[1], 'old').restore(process.argv[2]))`
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, root, token])
  assert.equal(stdout.trim(), value)
})

test('cold restore authenticates encrypted values before returning them', t => {
  const root = fixture(t)
  const token = createVault(root, 'scope').alias('Secret', 'sensitive')
  const folder = readdirSync(root, { withFileTypes: true }).find(entry => entry.isDirectory()).name
  const directory = join(root, folder)
  const file = join(directory, readdirSync(directory)[0])
  const bytes = readFileSync(file)
  bytes[bytes.length - 1] ^= 1
  writeFileSync(file, bytes)
  assert.throws(() => createVault(root, 'scope').restore(token))
})
