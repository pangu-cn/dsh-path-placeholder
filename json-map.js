// Keep offsets into the original text: JSON.parse alone loses duplicate keys,
// whitespace and number lexemes. Validate before invoking any vault operation.
const tokens = /"(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}\[\],:]/g
export function mapJson(text, key, ops) {
  if (!/^\s*[\[{]/.test(text)) return undefined
  try { JSON.parse(text) } catch { return undefined }
  const stream = text.matchAll(tokens)
  let token = stream.next().value
  function take() {
    const current = token
    token = stream.next().value
    return current
  }
  function parse() {
    const match = take()
    const raw = match[0]
    const node = { raw, at: match.index }
    if (raw[0] === '"') node.string = JSON.parse(raw)
    if (raw === '{' || raw === '[') {
      node.entries = []
      const close = raw === '{' ? '}' : ']'
      while (token[0] !== close) {
        let name
        if (raw === '{') { name = parse(); take() } // colon
        node.entries.push([name, parse()])
        if (token[0] === ',') take()
      }
      take()
    }
    return node
  }
  const edits = []
  function replace(node, replacement) {
    if (replacement !== node.raw) edits.push([node.at, node.at + node.raw.length, replacement])
  }
  function visit(node, field) {
    if (node.raw === '{') {
      const meta = Object.create(null)
      for (const [name, value] of node.entries) meta[name.string] = value.string
      for (const [name, child] of node.entries) {
        replace(name, ops.literal(name.raw, name.string, undefined, true))
        visit(child, ops.field(field, name.string, meta))
      }
    } else if (node.raw === '[') {
      const fields = ops.arrayFields(field, node.entries.map(([, child]) => child.string))
      node.entries.forEach(([, child], i) => visit(child, fields[i]))
    } else if (node.string !== undefined) {
      replace(node, ops.literal(node.raw, node.string, field, false))
    } else if (/^[-\d]/.test(node.raw)) {
      const alias = ops.number(node.raw, field)
      if (alias !== undefined) replace(node, JSON.stringify(alias))
    }
  }
  visit(parse(), key)
  if (!edits.length) return text
  let start = 0
  const parts = []
  for (const [from, to, replacement] of edits) {
    parts.push(text.slice(start, from), replacement)
    start = to
  }
  return parts.join('') + text.slice(start)
}
