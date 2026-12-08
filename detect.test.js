import test from 'node:test'
import assert from 'node:assert/strict'
import { fieldKind, maskSensitive } from './detect.js'

// All examples are fabricated fixtures. The allocator only records them in memory.
function check(input, key, expected, pairs) {
  const seen = []
  const alias = (kind, original) => {
    seen.push([kind, original])
    return '${' + kind + '.' + seen.length + '}'
  }
  const result = maskSensitive(input, key, alias)
  assert.equal(result, expected)
  assert.equal(result.replace(/\$\{([\w]+)\.(\d+)\}/g, (token, kind, n) => seen[n - 1]?.[0] === kind ? seen[n - 1][1] : token), input)
  assert.deepEqual(seen, pairs)
  assert.equal(maskSensitive(result, key, alias), expected)
  assert.deepEqual(seen, pairs)
}

test('explicit fields cover every category and preserve surrounding whitespace', () => {
  for (const [key, kind] of Object.entries({
    API_KEY: 'API_KEY', access_token: 'TOKEN', password: 'PASSWORD', secretKey: 'SK_KEY',
    pem: 'PEM', jwt: 'JWT', connectionString: 'CONNECTION_STRING', private_ip: 'PrivateIP',
    internalDomain: 'InternalDomain', macAddress: 'MAC', url: 'URL', email: 'EMAIL',
    phoneNumber: 'PHONE', id_card: 'ID_CARD', creditCard: 'CREDIT_CARD', address: 'ADDRESS',
    fullName: 'PERSON_NAME', organizationName: 'ORG_NAME', tool_call_id: 'ToolResultId', session_id: 'SessionId',
  })) check('  fabricated value\n', key, '  ${' + kind + '.1}\n', [[kind, 'fabricated value']])
})

test('distinctive free text values retain punctuation and enclosing context', () => {
  const examples = [
    ['PEM', '-----BEGIN TEST DATA-----\nZmFrZQ==\n-----END TEST DATA-----'],
    ['SK_KEY', 'sk-fictional-sample'], ['JWT', 'eyJmb28iOjF9.ZmljdGlvbg.ZmFrZQ'],
    ['CONNECTION_STRING', 'postgresql://fiction:pretend@database.internal/demo'],
    ['URL', 'https://fiction.example.invalid/(draft)'], ['PrivateIP', '172.31.255.9'],
    ['PrivateIP', 'fd12:3456::9'], ['InternalDomain', 'printer.test.internal'],
    ['EMAIL', 'fixture+sample@example.invalid'], ['MAC', '02:00:00:00:01:02'],
    ['PHONE', '+1 (202) 555-0108'], ['ID_CARD', '00000020000101000X'],
    ['CREDIT_CARD', '4242 4242 4242 4242'], ['ToolResultId', 'call_Fictitious01'],
    ['SessionId', 'session-00000000-0000-0000-0000-000000000001'],
  ]
  for (const [kind, value] of examples) check(`see (${value}) now`, 'text', 'see (${' + kind + '.1}) now', [[kind, value]])
})

test('free text labels preserve field spelling, delimiters and authentication schemes', () => {
  check('姓名：虚构甲；公司名称：虚构组织；地址：虚构路 0 号。', '', '姓名：${PERSON_NAME.1}；公司名称：${ORG_NAME.2}；地址：${ADDRESS.3}。', [
    ['PERSON_NAME', '虚构甲'], ['ORG_NAME', '虚构组织'], ['ADDRESS', '虚构路 0 号'],
  ])
  check('api_key="test-only"; password=pretend; Authorization: Bearer fabricated', '', 'api_key="${API_KEY.1}"; password=${PASSWORD.2}; Authorization: Bearer ${TOKEN.3}', [
    ['API_KEY', 'test-only'], ['PASSWORD', 'pretend'], ['TOKEN', 'fabricated'],
  ])
  check('Bearer made-up', 'Authorization', 'Bearer ${TOKEN.1}', [['TOKEN', 'made-up']])
})

test('authorization and cookie headers retain schemes and never expose trailing values', () => {
  for (const name of ['Authorization', 'Proxy-Authorization']) {
    for (const scheme of ['Basic', 'Bearer']) {
      const header = `${name}: ${scheme}\t`
      check(header + 'sample+/==\r\nNext: OK', '', header + '${TOKEN.1}\r\nNext: OK', [['TOKEN', 'sample+/==']])
    }
  }
  check('Cookie: one=fiction; two="mock, two"\r\nSet-Cookie: three=draft; Path=/; HttpOnly', '', 'Cookie: ${TOKEN.1}\r\nSet-Cookie: ${TOKEN.2}', [['TOKEN', 'one=fiction; two="mock, two"'], ['TOKEN', 'three=draft; Path=/; HttpOnly']])
  check("curl -H 'Cookie: one=demo; two=demo' local", '', "curl -H 'Cookie: ${TOKEN.1}' local", [['TOKEN', 'one=demo; two=demo']])
})

test('CLI flag classification and shell quoting preserve complete argument spans', () => {
  for (const [flag, category] of [['--password', 'PASSWORD'], ['--token', 'TOKEN'], ['--api-key', 'API_KEY'], ['--client-secret', 'SK_KEY']]) {
    assert.equal(fieldKind(flag.slice(2)), category)
    for (const sep of ['=', '\t']) for (const quote of ['', '"', "'"]) {
      const value = quote ? 'fabricated value;tail' : 'fabricated=value'
      const prefix = `cmd ${flag}${sep}${quote}`
      check(prefix + value + quote + ' --verbose', '', prefix + '${' + category + '.1}' + quote + ' --verbose', [[category, value]])
    }
  }
  check(String.raw`cmd --password="demo\" tail" --token=a\ b`, '', 'cmd --password="${PASSWORD.1}" --token=${TOKEN.2}', [['PASSWORD', String.raw`demo\" tail`], ['TOKEN', String.raw`a\ b`]])
  for (const [word, quote, value] of [['mock` value', '', 'mock` value'], ['"mock`" tail"', '"', 'mock`" tail'], ["'mock'' tail'", "'", "mock'' tail"]]) {
    check('cmd --password ' + word + ' --verbose', '', 'cmd --password ' + quote + '${PASSWORD.1}' + quote + ' --verbose', [['PASSWORD', value]])
  }
  check('cmd --password --token demo', '', 'cmd --password --token ${TOKEN.1}', [['TOKEN', 'demo']])
})

test('OAuth, explicit OTP and signed template query fields protect placeholders', () => {
  check('client_secret=fiction; otp_code: 000123; count: 000123', '', 'client_secret=${SK_KEY.1}; otp_code: ${OTP.2}; count: 000123', [['SK_KEY', 'fiction'], ['OTP', '000123']])
  check('000123', 'one_time_password', '${OTP.1}', [['OTP', '000123']])
  for (const key of ['sig', 'signature', 'X-Amz-Signature', 'X-Goog-Signature', 'oauth_signature']) {
    const prefix = '${ORIGIN}/files?view=test&' + key + '='
    check(prefix + 'fixture%2Fmock==&page=2', '', prefix + '${TOKEN.1}&page=2', [['TOKEN', 'fixture%2Fmock==']])
  }
  check('cmd --client-secret="pre${KNOWN}post"', '', 'cmd --client-secret="${SK_KEY.1}${KNOWN}${SK_KEY.2}"', [['SK_KEY', 'pre'], ['SK_KEY', 'post']])
  check('Cookie: a={{EXISTING_sample}}; b=last', '', 'Cookie: ${TOKEN.1}{{EXISTING_sample}}${TOKEN.2}', [['TOKEN', 'a='], ['TOKEN', '; b=last']])
})

test('DSH identifiers and prefixed environment variable assignments', () => {
  check('callId=fixture1; parentSession=fixture2; session.id=fixture3', 'text', 'callId=${ToolResultId.1}; parentSession=${SessionId.2}; session.id=${SessionId.3}', [['ToolResultId', 'fixture1'], ['SessionId', 'fixture2'], ['SessionId', 'fixture3']])
  check('open session-00000000000a now', '', 'open ${SessionId.1} now', [['SessionId', 'session-00000000000a']])
  check('EXAMPLE_API_KEY=fake1 SERVICE_TOKEN=fake2 DB_PASSWORD=fake3', '', 'EXAMPLE_API_KEY=${API_KEY.1} SERVICE_TOKEN=${TOKEN.2} DB_PASSWORD=${PASSWORD.3}', [['API_KEY', 'fake1'], ['TOKEN', 'fake2'], ['PASSWORD', 'fake3']])
})

test('Chinese entity cues preserve introductions and distinguish descriptive prose', () => {
  check('我叫虚构甲，任职于虚构纸舟股份有限公司，住在虚构省云纸市样本区样本路19号。', '', '我叫${PERSON_NAME.1}，任职于${ORG_NAME.2}，住在${ADDRESS.3}。', [['PERSON_NAME', '虚构甲'], ['ORG_NAME', '虚构纸舟股份有限公司'], ['ADDRESS', '虚构省云纸市样本区样本路19号']])
  check('角色名叫纸舟。', '', '角色名叫${PERSON_NAME.1}。', [['PERSON_NAME', '纸舟']])
  check('公司组织了市区路况讨论。', '', '公司组织了市区路况讨论。', [])
  check('(https://draft.example.invalid/a(b)).', '', '(${URL.1}).', [['URL', 'https://draft.example.invalid/a(b)']])
})

test('preserves placeholders, enums, ordinary numbers and ambiguous names', () => {
  for (const text of ['$' + '{user.dir}/$' + '{Users.uuid}', '${PrivateIP.42}', '192.169.0.1 172.32.1.2 10.999.1.1', 'id: abc, name: tool', 'assistant']) check(text, '', text, [])
  check('api_key: ${API_KEY.9}, contact fixture@example.invalid', 'content', 'api_key: ${API_KEY.9}, contact ${EMAIL.1}', [['EMAIL', 'fixture@example.invalid']])
  check('{{EXISTING_sample}}', 'password', '{{EXISTING_sample}}', [])
  check('call_fictional_tool', 'type', 'call_fictional_tool', [])
})
