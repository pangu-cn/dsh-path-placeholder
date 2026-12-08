import assert from 'node:assert/strict'
import test from 'node:test'
import { createCodec } from './codec.js'

const codec = () => createCodec('D:\\Fixture\\Work', { windows: true, home: 'D:\\Fixture\\Home', username: 'FixtureAccount', env: {}, knownFolders: {} })

for (const serialized of [false, true]) {
  test(`sensitive array, named value and argv contexts (${serialized ? 'JSON' : 'object'})`, () => {
    const c = codec()
    const source = {
      password: ['fixture-one', [321, '321'], '{"ordinary":"fixture-nested"}'],
      env: [{ value: 'fixture-two', name: 'DEMO_PASSWORD' }],
      headers: [{ name: 'Authorization', value: 'Bearer fabricated-three' }, { name: 'Accept', value: 'text/plain' }, ['X-Api-Key', 'fixture-header']],
      argv: ['tool', '--password', 'fixture-four', '--token', 961, '--', '--password', 'ordinary'],
      other: ['--password', 'ordinary'], plain: { name: 'color', value: 321 }, model: '{"password":"ordinary"}',
    }
    const input = serialized ? JSON.stringify(source) : source
    const masked = c.map(input, 'mask')
    const view = serialized ? JSON.parse(masked) : masked
    assert.match(view.password[0], /^\$\{PASSWORD-/)
    assert.match(view.password[1][0], /^\$\{PASSWORD_NUM-/)
    assert.match(view.password[1][1], /^\$\{PASSWORD-/)
    assert.match(view.password[2], /^\$\{PASSWORD-/)
    assert.match(view.env[0].value, /^\$\{PASSWORD-/)
    assert.match(view.headers[0].value, /^Bearer \$\{TOKEN-/)
    assert.deepEqual(view.headers[1], source.headers[1])
    assert.match(view.headers[2][1], /^\$\{API_KEY-/)
    assert.match(view.argv[2], /^\$\{PASSWORD-/)
    assert.match(view.argv[4], /^\$\{TOKEN_NUM-/)
    assert.deepEqual(view.argv.slice(5), source.argv.slice(5))
    assert.deepEqual(view.other, source.other)
    assert.deepEqual(view.plain, source.plain)
    assert.equal(view.model, source.model)
    assert.deepEqual(c.map(masked, 'mask'), masked)
    assert.deepEqual(c.map(masked, 'restore'), input)
  })
}

test('preserve source lexemes, duplicate keys, formatting and nested JSON', () => {
  const c = codec()
  const json = String.raw` { "phone" : [99999999999999999999999999999999, 1.200E+004, -0], "phone": "00123", "plain" : 12345678901234567890 , "escaped":"\u0061\/b" } `
  const encoded = JSON.stringify({ arguments: json })
  const masked = c.map(encoded, 'mask')
  const inner = JSON.parse(masked).arguments
  assert.match(inner, /\["\$\{PHONE_NUM-/)
  assert.equal((inner.match(/PHONE_NUM-/g) ?? []).length, 3)
  assert.ok(!inner.includes('99999999999999999999999999999999'))
  assert.ok(inner.includes('"plain" : 12345678901234567890'))
  assert.ok(inner.includes(String.raw`"escaped":"\u0061\/b"`))
  assert.equal(c.map(masked, 'restore'), encoded)
  assert.equal(codec().map(masked, 'restore'), masked)
})

test('root argv also accepts serialized arrays; ordinary positional values remain strings', () => {
  const c = codec()
  for (const input of [['--password', 'fixture-123'], '[ "--password", "fixture-123" ]']) {
    const masked = c.map(input, 'mask')
    assert.ok(!JSON.stringify(masked).includes('fixture-123'))
    assert.deepEqual(c.map(masked, 'restore'), input)
  }
})

test('numeric aliases are kind-specific and session-scoped, preserving JS negative zero', () => {
  const c = codec()
  const original = { password: -0, token: 0, plain: 0 }
  const masked = c.map(original, 'mask')
  assert.match(masked.password, /^\$\{PASSWORD_NUM-/)
  assert.match(masked.token, /^\$\{TOKEN_NUM-/)
  assert.equal(masked.plain, 0)
  assert.deepEqual(c.map(masked, 'restore'), original)
  assert.deepEqual(codec().map(masked, 'restore'), masked)
  assert.equal(c.restore(`text ${masked.password}`), 'text -0')
})
