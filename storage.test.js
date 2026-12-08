import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { installStorage } from './storage.js'

// Set DSH_APP_ROOT to a DSH installation to exercise its actual storage,
// including the background event router, native file locks and Cordis proxies.
const app = process.env.DSH_APP_ROOT
const load = async name => {
  const require = createRequire(path.join(app, 'package.json'))
  return import(pathToFileURL(require.resolve(`@deepseek-ai/${name}`)).href)
}
test('reject unsupported backends without installing partial protection', () => {
  assert.throws(() => installStorage({ sessionPersistence: {} }), /unsupported sessionPersistence/)
})
for (const compression of ['none', 'zstd']) test(`JSONL round trip (${compression})`, { skip: !app && 'set DSH_APP_ROOT to run' }, async t => {
  const { Context } = await load('cordis')
  const { default: Jsonl } = await load('dsh-session-persistence-jsonl')
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-placeholder-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const cwd = path.join(root, 'sample-project')
  const header = { version: 4, id: 'storage-test', cwd, isSeeded: false, createdAt: 1 }
  const make = async () => {
    const ctx = new Context()
    ctx.plugin(Jsonl, { root, compression })
    return ctx
  }
  const first = await make()
  try {
    const storage = first.sessionPersistence
    const handle = await storage.create(header)
    const dispose = installStorage(first)
    const title = `${cwd}${path.sep}session`
    const event = seq => ({ seq, type: 'session/title', time: 2 + seq, data: { title, source: { kind: 'user' }, messageSeqs: [] } })
    await handle.append([event(0)])
    const live = event(1)
    first.emit('session/event', { id: header.id }, live)
    await storage.flush()
    assert.deepEqual(live, event(1))
    const bytes = await readFile(storage.locate(header).path)
    const rows = compression === 'zstd' ? (await storage.readZstdPrefix(bytes)).events :
      bytes.toString().trim().split('\n').slice(1).map(s => JSON.parse(s))
    assert.equal(rows.length, 2)
    for (const row of rows) {
      assert.ok(JSON.stringify(row).includes('${user.dir}'))
      assert.ok(!JSON.stringify(row).includes('sample-project'))
    }
    assert.deepEqual((await handle.read(1, 1)).events, [event(1)])
    await dispose()
    assert.equal((await handle.read(1, 1)).events[0].data.title, '${user.dir}' + path.sep + 'session')
    await handle.close()
  } finally { await first.fiber.dispose() }
  const second = await make()
  try {
    installStorage(second)
    const storage = second.sessionPersistence
    assert.equal((await storage.stat(header.id)).header.cwd, cwd)
    assert.equal((await storage.list()).length, 1)
    const reader = await storage.open(header.id, 'read')
    const writer = await storage.open(header.id, 'write')
    for (const handle of [reader, writer]) {
      const restored = await handle.read()
      assert.equal(restored.eventState, 'detached')
      assert.equal(restored.events[1].data.title, path.join(cwd, 'session'))
      restored.events[0].data.title = 'changed locally'
      assert.equal((await handle.read(0, 1)).events[0].data.title, path.join(cwd, 'session'))
      await handle.close()
    }
  } finally { await second.fiber.dispose() }
})
