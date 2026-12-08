import assert from 'node:assert/strict'
import test from 'node:test'
import { createPaths } from './paths.js'

const home = 'Q:\\Profiles\\Ada'
const cwd = home + '\\Work ~😀'
const env = {
  USERPROFILE: home, TEMP: 'T:\\User tmp', TMP: 'T:\\Other tmp',
  APPDATA: home + '\\AppData\\Roaming', LOCALAPPDATA: home + '\\AppData\\Local',
  SystemRoot: 'Q:\\Windows', ProgramFiles: 'Q:\\Program Files',
  DSH_HOME: '~\\runtime', COMPUTERNAME: 'A-PC',
}
const knownFolders = { Desktop: 'R:\\桌面', Downloads: 'R:\\下载', Documents: 'R:\\团队资料' }
const options = { home, username: 'Ada', hostname: 'node.example', windows: true, env, knownFolders }
const codec = createPaths(cwd, options)
const tok = name => '${' + name + '}'

test('真实目录和重定向目录优先匹配最长前缀，并恢复为原目录', () => {
  const entries = {
    'user.dir': cwd, 'System.Home': home, 'System.Users': 'Q:\\Profiles', 'DSH_HOME': home + '\\runtime',
    ...knownFolders, APPDATA: env.APPDATA, LOCALAPPDATA: env.LOCALAPPDATA, 'Windows.Temp': 'Q:\\Windows\\Temp',
    'USER.TEMP': env.TEMP, 'USER.TMP': env.TMP, ProgramFiles: env.ProgramFiles, SystemRoot: env.SystemRoot,
  }
  for (const [key, value] of Object.entries(entries)) {
    assert.equal(codec.mask(value + '\\file'), tok(key) + '\\file')
    assert.equal(codec.restore(tok(key) + '\\file'), value + '\\file')
  }
  assert.equal(codec.mask('q:/profiles/ADA/runtime/x'), tok('DSH_HOME') + '/x')
  assert.equal(codec.mask(cwd + '-extra'), tok('System.Home') + '\\Work ~😀-extra')
  assert.equal(createPaths(home, options).mask(home), tok('user.dir'))
})

test('环境变量的引用统一为可在本机还原的固定名称', () => {
  const refs = { '%appdata%': 'APPDATA', '%localappdata%': 'LOCALAPPDATA', '%TEMP%': 'USER.TEMP',
    '%tmp%': 'USER.TMP', '%windir%/Temp': 'Windows.Temp', '%SystemRoot%': 'SystemRoot',
    '%ProgramFiles%': 'ProgramFiles', '%userprofile%': 'System.Home', '%dsh_home%': 'DSH_HOME',
    '%username%': 'Users.domain', '%computername%': 'MachineName' }
  for (const [input, name] of Object.entries(refs)) assert.equal(codec.mask(input), tok(name))
  assert.equal(codec.mask('%MISSING%'), '%MISSING%')
  assert.equal(createPaths(cwd, { ...options, env: { ...env, TMP: env.TEMP } }).mask('%TMP%'), tok('USER.TEMP'))
})

test('用户名、主机名和兼容的旧路径段；完整占位符保持原样', () => {
  assert.equal(codec.mask('Ada A-PC node.example AdaDev pre-Ada'), [tok('Users.domain'), tok('MachineName'), tok('HostName'), 'AdaDev', 'pre-Ada'].join(' '))
  assert.equal(codec.mask('other/Ada/cache'), 'other/' + tok('Users.uuid') + '/cache')
  assert.equal(codec.restore(tok('System.Users') + '\\' + tok('Users.uuid')), home)
  const template = tok('unknown:{' + tok('Ada') + '} node.example ' + cwd)
  assert.equal(codec.mask(template + ' Ada'), template + ' ' + tok('Users.domain'))
  assert.equal(codec.restore(tok('outer ' + tok('Users.uuid'))), tok('outer ' + tok('Users.uuid')))
  assert.equal(codec.mask(codec.mask(cwd + ' ' + home)), codec.mask(cwd + ' ' + home))
})

test('项目目录键编码 UTF-16 码元、连续分隔符、根、尾部分隔符和 251 码元上限', () => {
  const entries = [[cwd, '--Q-Profiles-Ada-Work~0020~007E~D83D~DE00--'], ['///', '--root--'],
    ['//abc///d:', '--abc-d---'], ['/' + 'a'.repeat(300), '--' + 'a'.repeat(251) + '--']]
  for (const [dir, slug] of entries) {
    const instance = createPaths(dir, options)
    assert.equal(instance.mask('logs/' + slug + '/id'), 'logs/' + tok('CWD_SLUG') + '/id')
    assert.equal(instance.restore(tok('CWD_SLUG')), slug)
  }
})

test('POSIX 区分大小写、单层主目录和未设置的变量', () => {
  const posix = createPaths('/srv/team', { windows: false, home: '/root', username: 'root', env: {}, hostname: 'host-x' })
  assert.equal(posix.mask('/other /Root /root /root/.dsh /srv/team2'), '/other /Root ' + tok('System.Home') + ' ' + tok('DSH_HOME') + ' /srv/team2')
  assert.equal(posix.mask('%APPDATA%'), '%APPDATA%')
})
