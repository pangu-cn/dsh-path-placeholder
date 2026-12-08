import test from 'node:test'
import assert from 'node:assert/strict'
import { createCodec } from './codec.js'
import { installNetwork } from './network.js'

const cwd = String.raw`Q:\FixtureUsers\alice\a & b`
const codec = createCodec(cwd, { windows: true, username: 'alice', home: String.raw`Q:\FixtureUsers\alice` })
function fixture(getCodec = () => codec) {
  const hooks = new Map()
  const llm = Object.create({ forAdapter(options) { return options } })
  let dispose
  installNetwork({ llm, effect: setup => { dispose = setup() }, on: (key, cb) => hooks.set(key, cb) }, getCodec)
  return { llm, hooks, dispose }
}

test('transport copy masks projected message, tool history and escaped arguments while preserving request and signal', () => {
  const { llm, dispose } = fixture()
  const options = Object.freeze({ sessionId: 'session', provider: 'adapter', model: 'model', signal: new AbortController().signal,
    messages: [{ content: [{ type: 'text', text: cwd }, { type: 'tool-call', arguments: JSON.stringify({ path: cwd }) }] }],
    tools: [{ description: cwd }], toolHistory: { tools: [{ description: cwd }] }, system: cwd, stop: [cwd] })
  const result = llm.forAdapter(options, {})
  assert.equal(result.signal, options.signal)
  assert.equal(result.system, '${user.dir}')
  assert.equal(result.messages[0].content[0].text, '${user.dir}')
  assert.equal(JSON.parse(result.messages[0].content[1].arguments).path, '${user.dir}')
  assert.equal(result.toolHistory.tools[0].description, '${user.dir}')
  assert.equal(options.messages[0].content[0].text, cwd)
  dispose()
  assert.equal(llm.forAdapter(options), options)
})

test('interleaved character deltas, nested tool JSON and authoritative blocks round-trip', async () => {
  const { hooks } = fixture()
  const text = '前${user.dir}/${Users.uuid} 后$'
  const args = '{ "path":"${user.dir}\\\\child", "nested":"{\\"dir\\":\\"${System.Users}\\"}", "id":99999999999999999 }'
  const feed = []
  for (let i = 0; i < Math.max(text.length, args.length); i++) {
    if (i < text.length) for (const [index, type] of [[0,'text-delta'],[1,'reasoning-delta']]) feed.push({ type, index, text: text[i] })
    if (i < args.length) feed.push({ type: 'tool-call-delta', index: 2, id: 'id', ...(i === 1 ? { name: 'read' } : {}), argumentsDelta: args[i] })
  }
  for (const [index, block] of [[0,{type:'text',text}],[1,{type:'reasoning',text}],[2,{type:'tool-call',id:'id',name:'read',arguments:args}]]) feed.push({type:'block-end', index, block})
  const output = []
  for await (const c of hooks.get('llm/stream')({}, () => feed)) output.push(c)
  for (const type of ['text-delta','reasoning-delta']) assert.equal(output.filter(c => c.type === type).map(c => c.text).join(''), `前${cwd}/alice 后$`)
  const json = output.filter(c => c.type === 'tool-call-delta').map(c => c.argumentsDelta).join('')
  assert.equal(JSON.parse(json).path, cwd + '\\child')
  assert.equal(JSON.parse(JSON.parse(json).nested).dir, String.raw`Q:\FixtureUsers`)
  assert.ok(json.includes('99999999999999999'))
  assert.equal(output.at(-1).block.arguments, json)
})

test('telemetry masks the final downstream copy, resolves cold cwd, handles split records', () => {
  const { hooks } = fixture((id, hint) => { assert.equal(id, 'cold'); assert.equal(hint, cwd); return codec })
  const record = { sourceEvent: { sessionId: 'cold' }, attributes: { 'session.cwd': cwd }, body: {} }
  const out = hooks.get('session-telemetry/record')(record, () => ({ ...record, body: { type:'text-chunks', texts: [cwd.slice(0,5), cwd.slice(5)] } }))
  assert.equal(out.attributes['session.cwd'], '${user.dir}')
  assert.equal(out.body.texts.join(''), '${user.dir}')
  assert.equal(record.attributes['session.cwd'], cwd)
})
