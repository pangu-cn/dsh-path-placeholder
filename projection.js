import { createCodec } from './codec.js'

// Projection checkpoints include session titles and plugin-owned state. DSH
// reads its private table for both warm and cold views, including startup.
export function installProjection(ctx, codecForSession = (_, cwd) => createCodec(cwd)) {
  const cache = ctx.sessionProjectionCache
  const table = cache.requireTable()
  const codecFor = (id, row) => codecForSession(id, row.identity.cwd)
  const wrapped = Object.create(table, {
    put: { value: (id, record) => table.put(id, { ...record, rows: codecFor(id, record).map(record.rows, 'mask') }) },
    get: { value: id => {
      const record = table.get(id)
      return record && { ...record, rows: codecFor(id, record).map(record.rows, 'restore') }
    } }
  })
  ctx.effect(() => {
    const prior = Object.getOwnPropertyDescriptor(cache, 'requireTable')
    const requireTable = () => wrapped
    Object.defineProperty(cache, 'requireTable', { configurable: true, value: requireTable })
    return () => {
      if (Object.getOwnPropertyDescriptor(cache, 'requireTable')?.value !== requireTable) return
      if (prior) Object.defineProperty(cache, 'requireTable', prior)
      else delete cache.requireTable
    }
  })
}
