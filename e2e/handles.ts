// Naming what is still holding the event loop open.
//
// `why-is-node-running` is not installed and must not be. It is also not
// needed: `process.getActiveResourcesInfo()` gives the resource TYPES the loop
// is waiting on, and the undocumented `process._getActiveHandles()` gives the
// objects themselves — which is where the identifying detail lives. A
// `ChildProcess` is only useful if you can say WHICH child, and `spawnfile`
// says it.
//
// Used by the harness's bail-out: "still alive after disposal" is honest but
// unactionable on its own, and the next person to look at this should not have
// to re-derive what was holding it.

interface HandleLike {
  constructor?: { name?: string }
  spawnfile?: string
  pid?: number
  fd?: number
  _peername?: { address?: string; port?: number }
  destroyed?: boolean
}

function handles(): HandleLike[] {
  const p = process as unknown as { _getActiveHandles?: () => HandleLike[] }
  return typeof p._getActiveHandles === 'function' ? p._getActiveHandles() : []
}

/** One line per handle, with whatever identifies it: a child's executable, a
 *  socket's peer, a stream's fd. */
export function describeActiveHandles(): string[] {
  return handles().map((h) => {
    const kind = h?.constructor?.name ?? typeof h
    const detail: string[] = []
    if (typeof h?.pid === 'number') detail.push(`pid=${h.pid}`)
    if (typeof h?.spawnfile === 'string') detail.push(`spawnfile=${h.spawnfile}`)
    if (typeof h?.fd === 'number') detail.push(`fd=${h.fd}`)
    if (h?._peername?.address) detail.push(`peer=${h._peername.address}:${h._peername.port}`)
    return detail.length > 0 ? `${kind} ${detail.join(' ')}` : kind
  })
}

/** The resource types node itself says it is waiting on, counted. Handles and
 *  resources do not agree: a `Timeout` is a resource with no handle, and stdio
 *  is a handle node does not count as a reason to stay alive. */
export function describeActiveResources(): string {
  const counted = new Map<string, number>()
  for (const r of process.getActiveResourcesInfo()) counted.set(r, (counted.get(r) ?? 0) + 1)
  const parts = [...counted].map(([kind, n]) => (n === 1 ? kind : `${kind}×${n}`))
  return parts.length > 0 ? parts.join(', ') : '(none)'
}

/** Everything, formatted for the bail-out's console. */
export function reportActiveWork(label: string): string {
  const lines = [`${label}: ${describeActiveResources()}`]
  for (const h of describeActiveHandles()) lines.push(`  handle: ${h}`)
  return lines.join('\n')
}
