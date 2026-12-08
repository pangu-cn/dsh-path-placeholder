import os from 'node:os'
import path from 'node:path'
import { createVault } from './vault.js'
import { createCodec } from './codec.js'
import { installStorage } from './storage.js'
import { installNetwork } from './network.js'
import { registerUpload } from './upload.js'
import { installProjection } from './projection.js'

export const name = 'dsh-path-placeholder'
export const inject = ['sessions', 'sessionPersistence', 'llm', 'deepseekLlmApiExtensions']

export function apply(ctx) {
  const codecs = new WeakMap()
  const profile = process.env.DSH_PROFILE_DIR || process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const root = path.join(profile, 'dsh-path-placeholder-vault')
  // A call lacking a session has no durable identity to share with other calls.
  const anonymous = () => createCodec(process.cwd())
  function codecForSession(id, cwdHint) {
    if (!id) return anonymous()
    const session = ctx.sessions.get(id)
    if (session && codecs.has(session)) return codecs.get(session)
    const cwd = session?.header.cwd || cwdHint || process.cwd()
    const vault = createVault(root, id)
    const codec = createCodec(cwd, { vault })
    if (session) codecs.set(session, codec)
    return codec
  }
  installStorage(ctx, codecForSession)
  installNetwork(ctx, codecForSession)
  registerUpload(ctx, codecForSession)
  ctx.inject(['sessionProjectionCache'], child => installProjection(child, codecForSession))
}
