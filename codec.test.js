import assert from 'node:assert/strict'
import test from 'node:test'
import { createCodec } from './codec.js'
import { registerUpload } from './upload.js'
import { installProjection } from './projection.js'

const identity = { home: 'D:\\Users\\Ada', username: 'Ada', windows: true }
const cwd = 'D:\\Users\\Ada\\my repo'
const codec = createCodec(cwd, identity)

test('工作区、用户目录、独立用户名和同前缀目录', () => {
  const source = `${cwd}\\文件 D:\\Users\\Ada\\Downloads Ada AdaDev`
  const masked = '$' + '{user.dir}\\文件 ${Downloads} ${Users.domain} AdaDev'
  assert.equal(codec.mask(source), masked)
  assert.equal(codec.mask(masked), masked)
  assert.equal(codec.restore(masked), source)
  assert.equal(codec.mask('d:/USERS/ada/MY REPO/x'), '${user.dir}/x')
  assert.equal(codec.mask(cwd + '-copy'), '${System.Home}\\my repo-copy')
})

test('各会话独立，JSON 工具参数和路径键往返', () => {
  const other = createCodec('D:\\other', identity)
  assert.equal(other.restore('${user.dir}'), 'D:\\other')
  const value = { [cwd]: JSON.stringify({ args: JSON.stringify({ file: cwd + '\\file' }) }) }
  const masked = codec.map(value, 'mask')
  assert.ok(masked['${user.dir}'].includes('${user.dir}'))
  assert.deepEqual(codec.map(masked, 'restore'), value)
})

test('投影存储与本地读取', () => {
  const data = new Map()
  const table = Object.freeze({ get: id => data.get(id), put: (id, row) => data.set(id, row) })
  const sessionProjectionCache = { requireTable: () => table }
  let dispose
  installProjection({ sessionProjectionCache, effect: setup => { dispose = setup() } })
  const row = { identity: { cwd: process.cwd() }, rows: { title: process.cwd() } }
  const view = sessionProjectionCache.requireTable()
  view.put('session', row)
  assert.equal(data.get('session').rows.title, '${user.dir}')
  assert.deepEqual(view.get('session'), row)
  dispose()
  assert.equal(sessionProjectionCache.requireTable(), table)
})

test('增量会话上传从旧明文生成脱敏副本，保留确认回调和卸载行为', async () => {
  const dir = process.cwd()
  const log = { session: { cwd: dir }, events: [{ data: dir }] }
  const accept = () => 42
  const original = async () => ({ fields: { dsh_session_log: log, other: 9 }, accept })
  const service = { prepare: original }
  let dispose
  registerUpload({ deepseekLlmApiExtensions: service, effect: setup => { dispose = setup() } })
  const result = await service.prepare({})
  assert.equal(result.fields.dsh_session_log.session.cwd, '${user.dir}')
  assert.equal(result.fields.dsh_session_log.events[0].data, '${user.dir}')
  assert.equal(log.session.cwd, dir)
  assert.equal(result.fields.other, 9)
  assert.equal(result.accept(), 42)
  dispose()
  assert.equal(service.prepare, original)
})
