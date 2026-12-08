import { isIP } from 'node:net'

// Deliberately omit ambiguous protocol keys such as id, name, key and value.
const fields = new Map()
for (const [kind, names] of Object.entries({
  API_KEY: ['apikey', 'xapikey', 'accesskey', 'accesskeyid', '接口密钥'],
  TOKEN: ['token', 'accesstoken', 'refreshtoken', 'authtoken', 'idtoken', 'authorization', 'proxyauthorization', 'cookie', 'setcookie', '令牌'],
  PASSWORD: ['password', 'passwd', 'pwd', '密码'],
  SK_KEY: ['skkey', 'secretkey', 'secretaccesskey', 'clientsecret', 'oauthclientsecret'],
  OTP: ['otp', 'otpcode', 'totp', 'totpcode', 'onetimepassword', 'onetimecode', 'verificationcode', '验证码', '动态口令'],
  PEM: ['pem', 'privatekey', 'privatekeypem', 'certificatepem'],
  JWT: ['jwt', 'jwttoken'], CONNECTION_STRING: ['connectionstring', 'databaseurl', 'dsn'],
  PrivateIP: ['privateip', 'privateipaddress'], InternalDomain: ['internaldomain', 'internalhostname'],
  MAC: ['mac', 'macaddress'], URL: ['url', 'uri', 'website', 'endpointurl'],
  EMAIL: ['email', 'emailaddress', '邮箱', '电子邮箱'], PHONE: ['phone', 'phonenumber', 'mobile', 'telephone', '手机号', '手机号码', '电话'],
  ID_CARD: ['idcard', 'idcardnumber', '身份证', '身份证号', '身份证号码'],
  CREDIT_CARD: ['creditcard', 'creditcardnumber', 'cardnumber', '信用卡号'],
  ADDRESS: ['address', 'streetaddress', 'postaladdress', 'homeaddress', 'mailingaddress', '住址', '地址'],
  PERSON_NAME: ['personname', 'fullname', '姓名', '联系人'], ORG_NAME: ['orgname', 'organization', 'organizationname', 'companyname', '组织名称', '公司名称'],
  ToolResultId: ['toolresultid', 'toolcallid', 'tooluseid', 'callid'], SessionId: ['sessionid', 'parentsessionid', 'parentsession'],
})) {
  for (const name of names) fields.set(name, kind)
}
export function fieldKind(key) {
  const name = String(key ?? '')
  const environment = /^(?:[A-Z][A-Z0-9]*_)+(API_KEY|TOKEN|PASSWORD)$/.exec(name)
  return environment?.[1] ?? fields.get(name.toLowerCase().replace(/[.\s_-]/g, ''))
}
const protocolKey = /^(?:role|type|kind|object|finish_reason|stop_reason|protocol|jsonrpc)$/i
const placeholder = /\$\{[^{}\r\n]+\}|\{\{[A-Za-z][\w.-]*\}\}/g
const connection = /\b(?:jdbc:[\w+-]+|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis(?:s)?|amqps?|mssql|sqlserver):\/\/[^\s<>"'`，。；]+/gi
const jwt = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g
const sk = /\bsk[-_][A-Za-z0-9_-]{8,}/g
const pem = /-----BEGIN ([A-Z0-9 ]{1,64})-----[\s\S]*?-----END \1-----/g
const email = /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi
const url = /\b(?:https?|wss?|ftp):\/\/[^\s\uFFFC<>"'`，。；]+/gi
const idCard = /(?<!\d)\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![\dA-Za-z])/g
const phone = /(?<![\w+])(?:(?:\+?86[ -]?)?1[3-9]\d{9}|(?:\+?1[ .-]?)?(?:\(\d{3}\)[ -]?|\d{3}[ .-])\d{3}[ .-]\d{4}|\+[1-9]\d{7,14})(?!\w)/g
const ipv4 = /(?<![\w.])(?:10|172|192|127|169)(?:\.\d{1,3}){3}(?!\w|\.\w)/g
const ipv6 = /(?<![\w:])(?:f[cd][\da-f]{2}:|fe[89ab][\da-f]:|::1\b)[\da-f:]*(?![\w:])/gi
const mac = /(?<![\da-f:])(?:[\da-f]{2})([:-])(?:[\da-f]{2}\1){4}[\da-f]{2}(?![\da-f:])/gi
const internal = /(?<![\w.-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:internal|local|localhost|lan|corp|intranet|home\.arpa)\b/gi
const card = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g
function validCard(value) {
  const digits = value.replace(/\D/g, '')
  if (/^(\d)\1+$/.test(digits)) return false
  let sum = 0
  for (let i = digits.length - 1, double = false; i >= 0; i--, double = !double) {
    const n = Number(digits[i]) * (double ? 2 : 1)
    sum += n > 9 ? n - 9 : n
  }
  return sum % 10 === 0
}

// Prefer a familiar introducer over an empty start-of-string match.
const entityStart = String.raw`(?:任职于|就职于|来自|前往|位于|住在|寄往|地址是|(?<![^\s，。；：、（(]))`
const company = new RegExp(entityStart + String.raw`([\p{Script=Han}]{2,32}(?:股份有限公司|有限责任公司|有限公司))`, 'gu')
const address = new RegExp(entityStart + String.raw`((?:[\p{Script=Han}]{2,8}省)?[\p{Script=Han}]{2,10}市[\p{Script=Han}]{1,10}(?:区|县)[\p{Script=Han}]{1,16}(?:路|街|巷|大道)\d{1,6}号)`, 'gu')
const introducedName = /(?:我叫|名叫)[ \t]*([\p{Script=Han}]{2,4})(?=$|[\s，。；、！？,;!?])/gu
const label = /(?<![\p{L}\p{N}_-])([\p{L}][\p{L}\p{N}_.-]*(?:[ \t]+(?:name|address|number|id|key|string|token))?)["']?[ \t]*[:=：][ \t]*/giu
const longFields = new Set(['ADDRESS', 'ORG_NAME', 'PERSON_NAME'])
function classify(kind, value) {
  if (['API_KEY', 'TOKEN', 'SK_KEY'].includes(kind)) {
    if (/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) return 'JWT'
    if (/^sk[-_][\w-]{8,}$/.test(value)) return 'SK_KEY'
  }
  return kind
}
function trimLink(value) {
  let end = value.replace(/[.,;!?]+$/, '')
  for (const [left, right] of [['(', ')'], ['[', ']'], ['{', '}']]) {
    let extra = end.split(right).length - end.split(left).length
    while (extra-- > 0 && end.endsWith(right)) end = end.slice(0, -1)
  }
  return end
}

/** Transform one string value. alias owns allocation, persistence and reversal. */
export function maskSensitive(text, key, alias) {
  if (!text || protocolKey.test(key ?? '')) return text
  const kind = fieldKind(key)
  // Keep offsets and field context across placeholders without inspecting their contents.
  const view = text.replace(placeholder, token => '\uFFFC'.repeat(token.length))
  function redact(at, length, category) {
    const original = text.slice(at, at + length)
    let end = 0
    const pieces = []
    for (const m of original.matchAll(placeholder)) {
      if (m.index > end) pieces.push(alias(category, original.slice(end, m.index)))
      pieces.push(m[0])
      end = m.index + m[0].length
    }
    if (end < original.length) pieces.push(alias(category, original.slice(end)))
    return pieces.join('')
  }
  function scan(part) {
    if (kind) {
      const [, prefix, value, suffix] = /^(\s*)([\s\S]*?)(\s*)$/.exec(part)
      if (!value || (kind === 'TOKEN' && /^(Bearer|Basic)$/i.test(value))) return part
      const scheme = kind === 'TOKEN' ? /^(?:Bearer|Basic)\s+/i.exec(value)?.[0] ?? '' : ''
      const original = value.slice(scheme.length)
      return prefix + scheme + redact(prefix.length + scheme.length, original.length, classify(kind, original)) + suffix
    }
    const matches = []
    function add(at, value, category) {
      if (value) matches.push({ at, value, category })
    }
    function collect(pattern, category, check = () => true) {
      for (const m of part.matchAll(pattern)) {
        if (check(m[0])) add(m.index, category === 'URL' || category === 'CONNECTION_STRING' ? trimLink(m[0]) : m[0], category)
      }
    }
    collect(pem, 'PEM')
    collect(connection, 'CONNECTION_STRING')
    collect(/\b(?:Server|Data Source)=[^;\r\n]+;(?:[ \t]*(?:Database|Initial Catalog|User Id|UID|Password|PWD|Integrated Security|Encrypt|TrustServerCertificate)=[^;\r\n]+;?)+/gi, 'CONNECTION_STRING')
    collect(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, 'API_KEY')
    collect(/\bgh[pousr]_[a-zA-Z0-9]{20,}\b/g, 'TOKEN')
    collect(/\bsession-(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|[\da-f]{12,32})\b/gi, 'SessionId')
    for (const [pattern, category] of [[company, 'ORG_NAME'], [address, 'ADDRESS'], [introducedName, 'PERSON_NAME']]) {
      for (const m of part.matchAll(pattern)) add(m.index + m[0].length - m[1].length, m[1], category)
    }
    collect(/\b(?:call_|toolu_)[a-zA-Z0-9_-]{8,}\b/g, 'ToolResultId')
    collect(url, 'URL')
    collect(jwt, 'JWT')
    collect(sk, 'SK_KEY')
    collect(email, 'EMAIL')
    collect(mac, 'MAC')
    collect(ipv4, 'PrivateIP', value => isIP(value) === 4 && /^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(value))
    collect(ipv6, 'PrivateIP', value => isIP(value) === 6)
    collect(internal, 'InternalDomain')
    collect(idCard, 'ID_CARD')
    collect(card, 'CREDIT_CARD', validCard)
    collect(phone, 'PHONE')
    for (const m of part.matchAll(/\bBearer[ \t]+([A-Za-z0-9._~+/=-]+)/gi)) {
      add(m.index + m[0].length - m[1].length, m[1], classify('TOKEN', m[1]))
    }
    for (const m of part.matchAll(/(?<!\S)--([a-z][\w-]*)(=|[ \t]+)/gi)) {
      const category = fieldKind(m[1])
      if (!category) continue
      let start = m.index + m[0].length
      if (m[2] !== '=' && part.startsWith('--', start)) continue
      let i = start, quote = '', firstClose = -1
      for (; i < part.length; i++) {
        const c = part[i]
        if ((c === '\\' || c === '`') && quote !== "'" && i + 1 < part.length) { i++; continue }
        if (quote && c === quote && part[i + 1] === quote) { i++; continue }
        if (quote) {
          if (quote === c) { quote = ''; if (firstClose < 0) firstClose = i }
        } else if (c === '"' || c === "'") quote = c
        else if (/[\s;&|<>]/.test(c)) break
      }
      if ((part[start] === '"' || part[start] === "'") && firstClose === i - 1) { start++; i-- }
      const value = part.slice(start, i)
      add(start, value, classify(category, value))
    }
    for (const m of part.matchAll(/[?&](?:sig|signature|x-amz-signature|x-goog-signature|oauth_signature)=([^&#\s<>"'`]+)/gi)) {
      add(m.index + m[0].length - m[1].length, m[1], 'TOKEN')
    }
    for (const m of part.matchAll(label)) {
      const category = fieldKind(m[1])
      if (!category) continue
      let start = m.index + m[0].length
      const quote = ['"', "'", '`'].includes(part[start]) ? part[start++] : undefined
      let tail = part.slice(start)
      const header = /^(?:proxy-)?authorization$/i.test(m[1])
      const cookie = /^(?:set-)?cookie$/i.test(m[1])
      const scheme = header && /^(?:Basic|Bearer)[ \t]+/i.exec(tail)
      if (scheme) { start += scheme[0].length; tail = part.slice(start) }
      const enclosing = quote || (cookie && ['"', "'", '`'].includes(part[m.index - 1]) && part[m.index - 1])
      let end
      if (enclosing) {
        end = 0
        while (end < tail.length && tail[end] !== enclosing) end += tail[end] === '\\' ? 2 : 1
      } else if (cookie) end = tail.search(/[\r\n]/)
      else if (/[?&]/.test(part[m.index - 1] ?? '\0')) end = tail.search(/[&#\s<>"'`]/)
      else end = tail.search(longFields.has(category) ? /[\r\n,;，；。]|\s+(?=[\p{L}_-]+\s*[:=：])/u : /[\s,;，；。"'`<>]/)
      const value = (end < 0 ? tail : tail.slice(0, end)).trimEnd()
      if (category === 'TOKEN' && /^(?:Basic|Bearer)$/i.test(value)) continue
      add(start, value, classify(category, value))
    }
    // Prefer enclosing matches (PEM, URLs) and keep registration order on ties.
    matches.sort((a, b) => a.at - b.at || b.value.length - a.value.length)
    let end = 0
    const result = []
    for (const { at, value, category } of matches) {
      if (at < end) continue
      result.push(text.slice(end, at), redact(at, value.length, category))
      end = at + value.length
    }
    return result.join('') + text.slice(end)
  }
  return scan(view)
}
