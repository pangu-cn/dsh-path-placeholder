import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const prefix = Buffer.from('DSH-DPAPI-1\n')
const keys = new Map()

// Pass only data on stdin. Neither the key nor the wrapped blob enters argv.
function dpapi(bytes, operation) {
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $outputBytes=[System.Security.Cryptography.ProtectedData]::${operation}($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($outputBytes))`
  try {
    const out = execFileSync(exe, ['-NoLogo','-NoProfile','-NonInteractive','-Command',script], { input: bytes.toString('base64'), encoding: 'ascii', windowsHide: true, timeout: 30000, stdio: ['pipe','pipe','ignore'] })
    return Buffer.from(out, 'base64')
  } catch { throw new Error('Windows DPAPI could not protect or open the placeholder vault key for this user') }
}

export function loadMasterKey(root, publish) {
  const filename = 'vault-v1.key'
  const file = path.join(root, filename)
  if (keys.has(file)) return keys.get(file)
  let stored
  try { stored = readFileSync(file) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const windows = process.platform === 'win32'
  const wrap = key => Buffer.concat([prefix, dpapi(key, 'Protect')])
  let key
  if (!stored) {
    const candidate = randomBytes(32)
    if (publish(root, filename, windows ? wrap(candidate) : candidate)) key = candidate
    else stored = readFileSync(file)
  }
  if (!key && stored.length === 32) {
    key = stored
    if (windows) {
      // Racing migrators encrypt the same immutable legacy key. Publish only
      // after a successful DPAPI round trip and a durable temporary write.
      const wrapped = wrap(key)
      if (!dpapi(wrapped.subarray(prefix.length), 'Unprotect').equals(key)) throw new Error('Vault key migration verification failed')
      const temp = path.join(root, '.wrap-' + randomUUID())
      const fd = openSync(temp, 'wx', 0o600)
      try {
        try { writeFileSync(fd, wrapped); fsyncSync(fd) } finally { closeSync(fd) }
        renameSync(temp, file)
      } finally { try { unlinkSync(temp) } catch (error) { if (error.code !== 'ENOENT') throw error } }
    }
  } else if (!key && windows && stored.subarray(0, prefix.length).equals(prefix)) {
    key = dpapi(stored.subarray(prefix.length), 'Unprotect')
  }
  if (key?.length !== 32) throw new Error('Unsupported or invalid vault key')
  keys.set(file, key)
  return key
}
