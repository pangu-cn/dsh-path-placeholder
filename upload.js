import { createCodec } from './codec.js'

/** The official adapter adds its incremental session log after llm/stream. */
export function registerUpload(ctx, codecForSession = (_, cwd) => createCodec(cwd)) {
  const service = ctx.deepseekLlmApiExtensions
  ctx.effect(() => {
    const prior = Object.getOwnPropertyDescriptor(service, 'prepare')
    const original = service.prepare
    async function prepare(request) {
      const result = await original.call(this, request)
      const log = result.fields.dsh_session_log
      if (!log) return result
      const codec = codecForSession(log.session?.id ?? request.sessionId, log.session?.cwd)
      const fields = { ...result.fields, dsh_session_log: codec.map(log, 'mask') }
      return { ...result, fields: Object.freeze(fields) }
    }
    Object.defineProperty(service, 'prepare', { value: prepare, configurable: true, writable: true })
    return () => {
      if (Object.getOwnPropertyDescriptor(service, 'prepare')?.value !== prepare) return
      if (prior) Object.defineProperty(service, 'prepare', prior)
      else delete service.prepare
    }
  })
}
