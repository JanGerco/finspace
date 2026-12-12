// Deep comparison for definition-of-done step 13 — "restore the workspace".
//
// A boolean is not enough evidence for that step. What the report needs is the
// PATH that differs, because the interesting failures here are quiet ones: a
// timestamp regenerated on load, a window nudged by the overlap resolver, an
// optional field dropped by the schema. Any of those still "restores a
// workspace"; none of them restores THE workspace.

export interface Difference {
  path: string
  before: unknown
  after: unknown
}

/** Every leaf where `before` and `after` disagree, in document order. Arrays
 *  compare by index, which is right here: window order is part of the state. */
export function differences(before: unknown, after: unknown, path = ''): Difference[] {
  if (Object.is(before, after)) return []

  const bothObjects =
    typeof before === 'object' && before !== null && typeof after === 'object' && after !== null
  if (!bothObjects) return [{ path: path || '<root>', before, after }]

  if (Array.isArray(before) !== Array.isArray(after)) {
    return [{ path: path || '<root>', before, after }]
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    const out: Difference[] = []
    if (before.length !== after.length) {
      out.push({ path: `${path}.length`, before: before.length, after: after.length })
    }
    const n = Math.min(before.length, after.length)
    for (let i = 0; i < n; i++) out.push(...differences(before[i], after[i], `${path}[${i}]`))
    return out
  }

  const b = before as Record<string, unknown>
  const a = after as Record<string, unknown>
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])]
  const out: Difference[] = []
  for (const key of keys) {
    out.push(...differences(b[key], a[key], path ? `${path}.${key}` : key))
  }
  return out
}

export function describeDifference(d: Difference): string {
  return `${d.path}: ${short(d.before)} -> ${short(d.after)}`
}

function short(value: unknown): string {
  const text = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value) ?? 'undefined'
  return text.length > 60 ? `${text.slice(0, 57)}…` : text
}
