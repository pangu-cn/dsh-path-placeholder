import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const token = name => '${' + name + '}'
const word = '[\\p{L}\\p{N}_-]'
const folderNames = ['Desktop', 'Downloads', 'Documents']
let cachedFolders

function windowsFolders() {
  if (cachedFolders) return cachedFolders
  // Shell resolves per-user folder redirection, including OneDrive. Query once
  // per process. UTF-8 output also preserves localized directory names.
  const script = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $shell = New-Object -ComObject Shell.Application
    $result = @{}
    foreach ($item in @{Desktop='Desktop'; Downloads='Downloads'; Documents='Personal'}.GetEnumerator()) {
      $dir = $shell.NameSpace('shell:' + $item.Value)
      if ($dir) { $result[$item.Key] = $dir.Self.Path }
    }
    ConvertTo-Json -InputObject $result -Compress`
  try {
    const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const json = execFileSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
    })
    cachedFolders = JSON.parse(json.replace(/^\uFEFF/, ''))
  } catch { cachedFolders = {} }
  return cachedFolders
}

// @deepseek-ai/dsh-session-persistence-jsonl projectKey uses UTF-16 units.
function projectKey(cwd) {
  const readable = cwd.replace(/[/\\:]+|[^A-Za-z0-9._-]/g, unit =>
    /[/\\:]/.test(unit) ? '-' : '~' + unit.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'))
  return '--' + (readable.replace(/^-+/, '') || 'root').slice(0, 251) + '--'
}

// Both directions skip whole template expressions, including nested braces.
function transform(text, plain, placeholder) {
  let start = 0
  let result = ''
  for (let open = text.indexOf('${'); open >= 0; open = text.indexOf('${', start)) {
    let end = open + 2
    let depth = 1
    while (depth && end < text.length) {
      if (text[end] === '{') depth++
      if (text[end] === '}') depth--
      end++
    }
    // An unfinished expression isn't a placeholder. Keep scanning its content.
    if (depth) break
    result += plain(text.slice(start, open), start) + placeholder(text.slice(open, end))
    start = end
  }
  return result + plain(text.slice(start), start)
}

export function createPaths(cwd, options = {}) {
  const windows = options.windows ?? (process.platform === 'win32')
  const paths = windows ? path.win32 : path.posix
  const env = options.env ?? process.env
  const settings = windows ? Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v])) : env
  const home = options.home ?? os.homedir()
  const username = options.username ?? os.userInfo().username
  const machine = options.machineName ?? settings.COMPUTERNAME
  const hostname = options.hostname ?? os.hostname()
  const users = paths.dirname(home)
  const folders = options.knownFolders ?? (windows && process.platform === 'win32' && options.home === undefined && options.env === undefined ? windowsFolders() : {})
  const values = new Map()
  const rules = []
  const sep = windows ? '[\\\\/]+' : '/'
  const right = '(?=$|[\\\\/\\s"\'`<>|),;:\\]!?}，。；：！？）]|\\.(?=\\s|$))'
  function addPath(name, input, aliases = []) {
    if (!input || !paths.isAbsolute(input)) return
    const root = paths.parse(input).root
    const value = input.length > root.length ? (input.replace(windows ? /[\\/]+$/ : /\/+$/, '') || root) : input
    values.set(token(name), value)
    const prefix = windows ? value.split(/[\\/]+/).map(escape).join(sep) : escape(value)
    const pattern = value === root && /[\\/]$/.test(root) ? `(?<![\\p{L}\\p{N}_./\\\\}~-])${prefix}` : prefix + right
    rules.push({ name, pattern, length: value.length })
    for (const alias of aliases) rules.push({ name, pattern: alias, length: alias.length })
  }
  function addWord(name, value, pattern, aliases = []) {
    if (!value) return
    values.set(token(name), value)
    rules.push({ name, pattern: pattern ?? `(?<!${word})${escape(value)}(?!${word})`, length: value.length })
    for (const alias of aliases) rules.push({ name, pattern: alias, length: alias.length })
  }

  addPath('user.dir', cwd)
  if (cwd) addWord('CWD_SLUG', projectKey(cwd))
  let dshHome = options.dshHome ?? (settings.DSH_HOME?.trim() ? settings.DSH_HOME : paths.join(home, '.dsh'))
  if (dshHome === '~' || /^~[/\\]/.test(dshHome)) dshHome = paths.join(home, dshHome.slice(2))
  addPath('DSH_HOME', paths.resolve(dshHome), ['%DSH_HOME%'])
  for (const name of folderNames) addPath(name, folders[name] || paths.join(home, name))
  addPath('System.Home', home, windows ? ['%USERPROFILE%'] : [])
  if (users !== paths.parse(home).root || windows) addPath('System.Users', users)
  if (windows) {
    const systemRoot = settings.SYSTEMROOT || settings.WINDIR
    addPath('APPDATA', settings.APPDATA, ['%APPDATA%'])
    addPath('LOCALAPPDATA', settings.LOCALAPPDATA, ['%LOCALAPPDATA%'])
    addPath('Windows.Temp', systemRoot && paths.join(systemRoot, 'Temp'), ['%(?:SYSTEMROOT|WINDIR)%' + sep + 'Temp' + right])
    addPath('ProgramFiles', settings.PROGRAMFILES, ['%PROGRAMFILES%'])
    addPath('SystemRoot', systemRoot, ['%SYSTEMROOT%', '%WINDIR%'])
  }
  const temp = settings.TEMP || settings.TMP || settings.TMPDIR || (!options.env && os.tmpdir())
  addPath('USER.TEMP', temp, ['%TEMP%'])
  const pathKey = value => windows ? paths.normalize(value).toLowerCase() : paths.normalize(value)
  if (settings.TMP && pathKey(settings.TMP) !== pathKey(temp)) addPath('USER.TMP', settings.TMP, ['%TMP%'])
  else if (temp) rules.push({ name: 'USER.TEMP', pattern: '%TMP%', length: 5 })

  if (username) {
    // Keep the old spelling for a username component of another path.
    const user = escape(username)
    addWord('Users.uuid', username, `(?:(?<=[\\\\/])${user}(?!${word})|(?<!${word})${user}(?=[\\\\/]))`)
    addWord('Users.domain', username, undefined, windows ? ['%USERNAME%'] : [])
  }
  addWord('MachineName', machine, undefined, windows ? ['%COMPUTERNAME%'] : [])
  addWord('HostName', hostname)

  rules.sort((a, b) => b.length - a.length)
  const matcher = new RegExp(rules.map(rule => `(${rule.pattern})`).join('|'), windows ? 'giu' : 'gu')
  const keep = text => text
  const maskPlain = (text, start) => {
    // Preserve the lookbehind context at the end of a reserved placeholder.
    const input = start ? '}' + text : text
    return input.replace(matcher, (whole, ...captures) => token(rules[captures.findIndex(Boolean)].name)).slice(start ? 1 : 0)
  }
  return {
    mask: text => transform(text, maskPlain, keep),
    restore: text => transform(text, keep, value => values.get(value) ?? value),
  }
}
