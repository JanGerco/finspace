// Read the local telemetry log and say what it means.
//
//   npx vite-node -c vitest.config.ts scripts/read-telemetry.ts
//   npx vite-node -c vitest.config.ts scripts/read-telemetry.ts <path-to-jsonl>
//
// There is no `npm run` alias for this yet; adding `"telemetry:read"` beside
// `"fixtures:capture"` in `package.json` is a one-line change.
//
// WHAT IT IS FOR. `src/main/services/telemetry.ts` writes a line per event and
// answers nothing on its own. This turns those lines into the four numbers
// that matter: how long a turn takes, how much of that is not the model,
// which tools get called, and how often a call is refused — or, worse,
// accepted and does nothing.
//
// It runs under vite-node with vitest's config for the same reason
// `capture-fixtures.ts` does: that config is where a plain node script can
// resolve this repo's aliases. It imports nothing from `src/`, deliberately —
// everything under `src/main` reaches Electron eventually, and a reader that
// needs an Electron process to read a text file would be useless on a log
// someone emailed you.

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Must match `TELEMETRY_FILE` in `src/main/services/telemetry.ts`. The one
 *  place the two files touch, and the only reason to change it here. */
const FILE = 'telemetry.jsonl'

/**
 * Where `app.getPath('userData')` lands, in the order worth trying.
 *
 * TWO names, because Electron picks one: `finspace` under `npm run dev`, and
 * `FinSpace` — the `productName` — in a packaged build. Guessing one
 * and reporting "no telemetry recorded yet" at somebody who has been running
 * the app all week is the failure this list exists to avoid. Verified against
 * a dev run: `%APPDATA%` + `\finspace`.
 */
function userDataCandidates(): string[] {
  const names = ['finspace', 'FinSpace']
  if (process.platform === 'win32') {
    const roaming = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming')
    return names.map((name) => join(roaming, name))
  }
  if (process.platform === 'darwin') {
    return names.map((name) => join(homedir(), 'Library', 'Application Support', name))
  }
  const config = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config')
  return names.map((name) => join(config, name))
}

function resolveLog(): string {
  const named = process.argv[2]
  if (named !== undefined && named.length > 0) return named

  const explicit = process.env.FINSPACE_USERDATA
  if (explicit !== undefined) return join(explicit, FILE)

  const candidates = userDataCandidates().map((dir) => join(dir, FILE))
  // The first that exists; failing that the first, so the "nothing here yet"
  // message names the place a dev run would have written to.
  return candidates.find((path) => existsSync(path) || existsSync(`${path}.1`)) ?? candidates[0]
}

interface Event {
  seq: number
  at: string
  event: string
  [key: string]: unknown
}

/**
 * Both files, oldest first. A line that does not parse is skipped rather than
 * fatal: the last line of a log belonging to a process that is still running
 * can be half-written, and refusing to read a live log would make this useless
 * exactly when it is wanted.
 */
function load(path: string): Event[] {
  const events: Event[] = []
  let skipped = 0
  for (const candidate of [`${path}.1`, path]) {
    if (!existsSync(candidate)) continue
    for (const line of readFileSync(candidate, 'utf8').split('\n')) {
      if (line.length === 0) continue
      try {
        events.push(JSON.parse(line) as Event)
      } catch {
        skipped += 1
      }
    }
  }
  if (skipped > 0) console.log(`  (${skipped} unparseable line${skipped === 1 ? '' : 's'} skipped)`)
  return events
}

/* --------------------------------------------------------------- numbers */

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))
  return sorted[index]
}

/** n, median, p90 and the range. Not a mean: one 180-second stuck turn moves a
 *  mean and tells you nothing about the turn a user is waiting on now. */
function summarize(label: string, values: number[]): string {
  if (values.length === 0) return `${label.padEnd(22)}      —`
  const sorted = [...values].sort((a, b) => a - b)
  return (
    `${label.padEnd(22)} n=${String(sorted.length).padStart(3)}` +
    `  p50 ${fmt(percentile(sorted, 50))}` +
    `  p90 ${fmt(percentile(sorted, 90))}` +
    `  min ${fmt(sorted[0])}` +
    `  max ${fmt(sorted[sorted.length - 1])}`
  )
}

function fmt(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`.padStart(7)
}

function tally<T extends string>(values: T[]): Map<T, number> {
  const counts = new Map<T, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return counts
}

function of<T>(events: Event[], name: string): T[] {
  return events.filter((e) => e.event === name) as unknown as T[]
}

/* ----------------------------------------------------------------- report */

function main(): void {
  const path = resolveLog()
  console.log('FinSpace — local telemetry')
  console.log(`  log : ${path}`)

  if (!existsSync(path) && !existsSync(`${path}.1`)) {
    console.log('\n  no telemetry recorded yet — run the app once, then try again')
    process.exitCode = 1
    return
  }

  const events = load(path)
  const starts = of<Event & { version: string; source: string }>(events, 'app_start')
  console.log(`  runs: ${starts.length}, events: ${events.length}`)
  for (const [key, n] of tally(starts.map((s) => `${s.version} · ${s.source}`))) {
    console.log(`        ${n}× ${key}`)
  }

  /* ── turns ─────────────────────────────────────────────────────────── */

  type Turn = Event & {
    outcome: string
    ms: number
    sdkMs: number | null
    overheadMs: number | null
    toolCalls: number
    warm: boolean
  }
  const turns = of<Turn>(events, 'turn_ended')
  const done = turns.filter((t) => t.outcome === 'ok')

  console.log('\nTURNS')
  console.log(
    `  ${turns.length} ended — ${done.length} ok, ` +
      `${turns.filter((t) => t.outcome === 'error').length} error, ` +
      `${turns.filter((t) => t.outcome === 'cancelled').length} cancelled`,
  )
  console.log(`  ${summarize('wall clock', done.map((t) => t.ms))}`)
  console.log(
    `  ${summarize('the model (SDK)', done.flatMap((t) => (t.sdkMs === null ? [] : [t.sdkMs])))}`,
  )
  // The number pre-warming is about: wall clock minus what the SDK says the
  // turn cost. Before pre-warming it measured 2.0-2.3s, every turn, and came
  // from spawning a CLI process the user waits for.
  console.log(
    `  ${summarize('everything else', done.flatMap((t) => (t.overheadMs === null ? [] : [t.overheadMs])))}`,
  )

  const warm = done.filter((t) => t.warm)
  const cold = done.filter((t) => !t.warm)
  if (warm.length > 0 && cold.length > 0) {
    console.log('\n  by whether the process was already there:')
    console.log(`  ${summarize('cold · everything else', cold.flatMap((t) => (t.overheadMs === null ? [] : [t.overheadMs])))}`)
    console.log(`  ${summarize('warm · everything else', warm.flatMap((t) => (t.overheadMs === null ? [] : [t.overheadMs])))}`)
    console.log(`  ${summarize('cold · wall clock', cold.map((t) => t.ms))}`)
    console.log(`  ${summarize('warm · wall clock', warm.map((t) => t.ms))}`)
  }

  const warmups = of<Event & { ms: number; ok: boolean }>(events, 'session_warm')
  if (warmups.length > 0) {
    const failed = warmups.filter((w) => !w.ok).length
    console.log(
      `  ${summarize('pre-warm', warmups.filter((w) => w.ok).map((w) => w.ms))}` +
        (failed > 0 ? `  (${failed} failed)` : ''),
    )
  }

  /* ── tools ─────────────────────────────────────────────────────────── */

  type Call = Event & {
    tool: string
    outcome: 'ok' | 'noop' | 'rejected'
    /** Absent on any line written before `origin` existed. Reported as
     *  `unknown` rather than guessed at — a log that spans the change should
     *  say so instead of quietly attributing old lines to the agent. */
    origin?: 'user' | 'command' | 'agent'
  }
  const calls = of<Call>(events, 'tool_call')

  console.log('\nTOOL CALLS')
  if (calls.length === 0) console.log('  none')
  else {
    console.log(`  ${'tool'.padEnd(28)} ${'n'.padStart(4)}  ${'ok'.padStart(4)}  ${'no-op'.padStart(5)}  ${'refused'.padStart(7)}`)
    const byTool = new Map<string, Call[]>()
    for (const call of calls) byTool.set(call.tool, [...(byTool.get(call.tool) ?? []), call])
    for (const [tool, group] of [...byTool].sort((a, b) => b[1].length - a[1].length)) {
      const count = (outcome: string): number => group.filter((c) => c.outcome === outcome).length
      console.log(
        `  ${tool.padEnd(28)} ${String(group.length).padStart(4)}  ` +
          `${String(count('ok')).padStart(4)}  ${String(count('noop')).padStart(5)}  ${String(count('rejected')).padStart(7)}`,
      )
    }
    const rate = (outcome: string): string =>
      `${((100 * calls.filter((c) => c.outcome === outcome).length) / calls.length).toFixed(1)}%`
    // A no-op rate above zero is a claim the agent made that the desk did not
    // honour, and nothing else in this app can see it.
    console.log(`  ${'ALL'.padEnd(28)} ${String(calls.length).padStart(4)}   refused ${rate('rejected')}, no-op ${rate('noop')}`)

    // Palette, agent, or both. This is the only place that
    // question gets answered, and the answer is only as wide as what main can
    // see — see the caveat printed under it.
    console.log('\n  who turned the key')
    for (const [origin, n] of tally(calls.map((c) => c.origin ?? 'unknown'))) {
      console.log(`  ${origin.padEnd(28)} ${String(n).padStart(4)}  ${((100 * n) / calls.length).toFixed(1)}%`)
    }
    if (!calls.some((c) => c.origin === 'command' || c.origin === 'user')) {
      console.log(
        '  — only agent calls reach this log. Palette and hand calls are applied in\n' +
          '    the renderer, and main never sees them, so this split is not yet the\n' +
          '    whole answer. See docs/KNOWN-ISSUES.md 12.',
      )
    }
  }

  /* ── the desk ──────────────────────────────────────────────────────── */

  type WindowEvent = Event & { windowType: string; by: string }
  const created = of<WindowEvent>(events, 'window_created')
  const removed = of<WindowEvent>(events, 'window_removed')

  console.log('\nWINDOWS')
  if (created.length === 0 && removed.length === 0) console.log('  none')
  for (const [key, n] of tally(created.map((e) => `${e.windowType} by ${e.by}`))) {
    console.log(`  created  ${String(n).padStart(4)}  ${key}`)
  }
  for (const [key, n] of tally(removed.map((e) => `${e.windowType} by ${e.by}`))) {
    console.log(`  removed  ${String(n).padStart(4)}  ${key}`)
  }

  const context = of<Event & { field: string; by: string }>(events, 'context_changed')
  if (context.length > 0) {
    console.log('\nCONTEXT')
    for (const [key, n] of tally(context.map((e) => `${e.field} by ${e.by}`))) {
      console.log(`  ${String(n).padStart(4)}  ${key}`)
    }
  }

  const feed = of<Event & { kind: string }>(events, 'feed_error')
  if (feed.length > 0) {
    console.log('\nFEED ERRORS')
    for (const [kind, n] of tally(feed.map((e) => e.kind))) console.log(`  ${String(n).padStart(4)}  ${kind}`)
  }
}

main()
