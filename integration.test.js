import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { createCodec } from './codec.js'
import { createVault } from './vault.js'
import { registerUpload } from './upload.js'
import { installNetwork } from './network.js'

const id = 'session-a123456789ab'
const cwd = 'D:\\Demo\\Work'
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'placeholder-integration-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const codecFor = scope => createCodec(cwd, { windows: true, home: 'D:\\Dummy\\TestAccount', username: 'TestAccount', env: {}, knownFolders: {}, vault: createVault(root, scope) })
  const hooks = new Map()
  let log
  const ctx = { on: (k, cb) => hooks.set(k, cb), effect: f => f(), llm: { forAdapter: v => v },
    deepseekLlmApiExtensions: { prepare: async () => ({ fields: { dsh_session_log: log }, accept: () => true }) } }
  installNetwork(ctx, codecFor)
  registerUpload(ctx, codecFor)
  return { ctx, codecFor, hooks, setLog: v => { log = v } }
}

test('credentials in JSON and split model output survive local replay and repeated upload', async t => {
  const { ctx, codecFor, hooks, setLog } = fixture(t)
  const secret = 'fixtureValueOnly9047'
  const raw = `{ "password": "${secret}", "large": 99999999999999999999 }`
  const args = codecFor(id).map(raw, 'mask')
  assert.ok(!args.includes(secret)); assert.ok(args.includes('99999999999999999999'))
  assert.equal(codecFor(id).map(args, 'restore'), raw)
  const alias = JSON.parse(args).password
  assert.equal(codecFor('different-session').restore(alias), alias)
  const stream = [...alias].map(text => ({ index: 0, type: 'text-delta', text }))
  const result = []
  for await (const c of hooks.get('llm/stream')({ sessionId: id }, () => stream)) result.push(c.text)
  assert.equal(result.join(''), secret)
  setLog({ session: { id, cwd }, events: [{ data: { text: `local result: ${secret}` } }] })
  const { fields } = await ctx.deepseekLlmApiExtensions.prepare({ sessionId: id })
  const payload = JSON.stringify(fields)
  assert.ok(!payload.includes(secret)); assert.ok(!payload.includes(id)); assert.ok(payload.includes(alias))
})

test('synthetic credentials stay masked through transport, restoration and subsequent log upload', async t => {
  const { ctx, codecFor, setLog } = fixture(t)
  const sample = () => randomBytes(16).toString('hex')
  const [basic, cookie, cli, oauth, env, item] = Array.from({ length: 6 }, sample)
  const phone = 13000000000 + randomBytes(3).readUIntBE(0, 3)
  const records = { headers: `Authorization: Basic ${basic}\nCookie: sid=${cookie}`, command: ['tool', '--password', cli], client_secret: oauth, environment: [{ name: 'DB_PASSWORD', value: env }], password: [item], phone }
  const text = JSON.stringify(records)
  const request = ctx.llm.forAdapter({ sessionId: id, messages: [{ role: 'user', content: [{ type: 'text', text }] }] })
  const masked = request.messages[0].content[0].text
  const values = [basic, cookie, cli, oauth, env, item, String(phone)]
  for (const value of values) assert.equal(masked.includes(value), false)
  assert.deepEqual(JSON.parse(codecFor(id).map(masked, 'restore')), records)
  setLog({ session: { id, cwd }, events: [{ data: records }] })
  const result = await ctx.deepseekLlmApiExtensions.prepare({ sessionId: id })
  for (const value of values) assert.equal(JSON.stringify(result.fields).includes(value), false)
})

test('transport keeps schema contract and correlates pseudonymous calls and results', t => {
  const { ctx } = fixture(t)
  const callId = 'call_fictional8821'
  const messages = [{ role: 'assistant', content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{}' }] }, { role: 'tool', toolCallId: callId, source: { callId }, content: [] }]
  const tools = [{ name: 'submit', parameters: { type: 'object', properties: { password: { type: 'string' } }, required: ['password'] } }]
  const projected = ctx.llm.forAdapter({ sessionId: id, messages, tools })
  assert.deepEqual(projected.tools, tools)
  const wire = projected.messages[0].content[0].id
  assert.notEqual(wire, callId); assert.match(wire, /^call_[\da-f-]+$/)
  assert.equal(wire, projected.messages[1].toolCallId); assert.equal(wire, projected.messages[1].source.callId)
})
