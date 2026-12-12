// Telemetry, and mostly: what telemetry must never write down.
//
// The interesting tests here are not the ones proving an event round-trips.
// They are the ones that fail if a future edit widens what the log holds — an
// address, an instruction, a price. That failure is the whole point of the
// module, so it is asserted three separate ways: against an independent copy
// of the key table, against a serialized line built from a hostile payload,
// and against the bytes actually on disk.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createDefaultWorkspace, createWorkspace } from '@shared/workspace'
import type { ReducerOrigin, Workspace } from '@shared/workspace'
import { asSymbol } from '@shared/primitives'

const ctx = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => ctx.userData, getVersion: () => '0.1.0-test' },
}))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))

const {
  EVENT_FIELDS,
  TELEMETRY_FILE,
  flushTelemetry,
  initTelemetry,
  record,
  recordFeedError,
  recordWorkspaceDelta,
  serializeEvent,
  telemetryPath,
} = await import('./telemetry')
type TelemetryEvent = Parameters<typeof record>[0]

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'finspace-telemetry-'))
  ctx.userData = root
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function start(): void {
  initTelemetry({ dir: root, source: 'fixture', now: () => '2026-09-09T00:00:00.000Z' })
}

async function lines(): Promise<Record<string, unknown>[]> {
  await flushTelemetry()
  return readFileSync(join(root, TELEMETRY_FILE), 'utf8')
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
}

/**
 * One of every event, with realistic values. Every test below walks this list,
 * so a new event type that nobody thought about is a new event type nobody
 * tested — add it here and the rest of the file starts asserting on it.
 */
const EVERY_EVENT: TelemetryEvent[] = [
  { event: 'app_start', version: '0.1.0', source: 'live' },
  { event: 'turn_started', turn: 3 },
  {
    event: 'turn_ended',
    turn: 3,
    outcome: 'ok',
    ms: 13_400,
    sdkMs: 11_200,
    overheadMs: 2_200,
    toolCalls: 4,
    warm: true,
  },
  { event: 'tool_call', tool: 'create_window', outcome: 'ok', origin: 'agent' },
  { event: 'tool_call', tool: 'resize_window', outcome: 'noop', origin: 'command' },
  { event: 'tool_call', tool: 'move_window', outcome: 'rejected', origin: 'user' },
  { event: 'window_created', windowType: 'chart', by: 'agent' },
  { event: 'window_removed', windowType: 'orderbook', by: 'user' },
  { event: 'context_changed', field: 'symbol', by: 'user' },
  { event: 'feed_error', kind: 'disconnected' },
  { event: 'session_warm', ms: 1_980, ok: true },
]

/**
 * An INDEPENDENT copy of the allowlist, written out by hand rather than
 * imported.
 *
 * This is the test that fails when someone adds a field to an event. Two
 * copies of one table is normally a smell; here it is the mechanism. Adding
 * `address` to `EVENT_FIELDS` and to the event type would otherwise be a
 * green change — the serializer would copy it and every other assertion would
 * still pass. With this table it is a red one, and the diff that makes it
 * green again says out loud what is being written to a user's disk.
 */
const EXPECTED_FIELDS: Record<string, string[]> = {
  app_start: ['version', 'source'],
  turn_started: ['turn'],
  turn_ended: ['turn', 'outcome', 'ms', 'sdkMs', 'overheadMs', 'toolCalls', 'warm'],
  tool_call: ['tool', 'outcome', 'origin'],
  window_created: ['windowType', 'by'],
  window_removed: ['windowType', 'by'],
  context_changed: ['field', 'by'],
  feed_error: ['kind'],
  session_warm: ['ms', 'ok'],
}

describe('what may be written down', () => {
  it('records exactly the keys the allowlist names, and no others', () => {
    expect(Object.keys(EVENT_FIELDS).sort()).toEqual(Object.keys(EXPECTED_FIELDS).sort())
    for (const [name, fields] of Object.entries(EXPECTED_FIELDS)) {
      expect([...EVENT_FIELDS[name as keyof typeof EVENT_FIELDS]]).toEqual(fields)
    }
  })

  it('serializes every event type to the allowlisted keys plus seq, at, event', () => {
    for (const event of EVERY_EVENT) {
      const line = serializeEvent(1, '2026-09-09T00:00:00.000Z', event)
      expect(line).not.toBeNull()
      const parsed = JSON.parse(line as string) as Record<string, unknown>
      expect(Object.keys(parsed)).toEqual([
        'seq',
        'at',
        'event',
        ...EXPECTED_FIELDS[event.event],
      ])
      expect(parsed.seq).toBe(1)
      expect(parsed.at).toBe('2026-09-09T00:00:00.000Z')
    }
  })

  it('drops a payload field nobody allowlisted, however it got there', () => {
    // What a careless future edit looks like from the serializer's side: the
    // caller passes more than the type admits, and none of it reaches disk.
    const smuggled = {
      event: 'tool_call',
      tool: 'create_window',
      outcome: 'ok',
      origin: 'command',
      address: '0x1234567890abcdef1234567890abcdef12345678',
      prompt: 'put ETH beside BTC and tell me if my position is underwater',
      price: 64_211.5,
      size: 0.42,
      pnl: -1_200.75,
      path: 'C:\\Users\\someone\\Documents\\keys.txt',
    } as unknown as TelemetryEvent

    const line = serializeEvent(7, '2026-09-09T00:00:00.000Z', smuggled) as string
    expect(line).toBe(
      '{"seq":7,"at":"2026-09-09T00:00:00.000Z","event":"tool_call","tool":"create_window","outcome":"ok","origin":"command"}',
    )
    for (const leak of ['0x1234', 'underwater', '64211', '0.42', '-1200', 'keys.txt']) {
      expect(line).not.toContain(leak)
    }
  })

  it('redacts an address that arrives inside an allowlisted string', () => {
    // The second lock. `kind` is allowlisted, so the key filter alone would
    // pass this straight through.
    const line = serializeEvent(1, 'now', {
      event: 'feed_error',
      kind: '0xdeadbeefcafe0123 disconnected',
    }) as string
    expect(line).toContain('[redacted]')
    expect(line).not.toContain('0xdeadbeef')
  })

  it('caps a string, so a free-form value cannot become a transcript', () => {
    const line = serializeEvent(1, 'now', {
      event: 'feed_error',
      kind: 'x'.repeat(500),
    }) as string
    expect((JSON.parse(line) as { kind: string }).kind).toHaveLength(64)
  })

  it('refuses an event name that is not in the table', () => {
    const line = serializeEvent(1, 'now', { event: 'wallet_connected' } as unknown as TelemetryEvent)
    expect(line).toBeNull()
  })

  it('records who turned the key, in the three words the reducer uses', () => {
    // Who built the desk is one question — palette, agent, or both — and this
    // field is the whole of the answer the log can give. Asserted against
    // `ReducerOrigin` itself rather than three literals, so a fourth origin in
    // the reducer arrives here as a red test rather than as a silently
    // unrecorded one.
    const origins: ReducerOrigin[] = ['user', 'command', 'agent']
    for (const origin of origins) {
      const line = serializeEvent(1, 'now', {
        event: 'tool_call',
        tool: 'create_window',
        outcome: 'ok',
        origin,
      }) as string
      expect((JSON.parse(line) as { origin: string }).origin).toBe(origin)
    }
  })

  it('cannot carry an identity in the origin field', () => {
    // The field is a closed enum in the type system. This asserts the second
    // lock holds for it too, because a future caller reaching this function
    // with a widened value is exactly what the serializer exists to survive.
    const line = serializeEvent(1, 'now', {
      event: 'tool_call',
      tool: 'create_window',
      outcome: 'ok',
      origin: 'user 0xdeadbeefcafe0123',
    } as unknown as TelemetryEvent) as string
    expect(line).toContain('[redacted]')
    expect(line).not.toContain('0xdeadbeef')
  })

  it('writes nothing address-shaped or prompt-shaped to the real file', async () => {
    start()
    for (const event of EVERY_EVENT) record(event)
    await flushTelemetry()
    const written = readFileSync(join(root, TELEMETRY_FILE), 'utf8')
    expect(written).not.toMatch(/0x[0-9a-fA-F]{6,}/)
    // Every value on every line is a scalar from a closed vocabulary or a
    // number. Nothing prose-shaped: no spaces inside any recorded string.
    for (const line of await lines()) {
      for (const [key, value] of Object.entries(line)) {
        if (key === 'at') continue
        if (typeof value === 'string') expect(value).not.toMatch(/\s/)
      }
    }
  })
})

describe('the file on disk', () => {
  it('opens every run with app_start and numbers events from one', async () => {
    start()
    record({ event: 'turn_started', turn: 1 })
    const [first, second] = await lines()
    expect(first).toMatchObject({ seq: 1, event: 'app_start', source: 'fixture' })
    expect(second).toMatchObject({ seq: 2, event: 'turn_started', turn: 1 })
  })

  it('appends to a file that is already there rather than truncating it', async () => {
    start()
    record({ event: 'turn_started', turn: 1 })
    await flushTelemetry()
    // A second run of the same app, same directory.
    initTelemetry({ dir: root, source: 'live' })
    record({ event: 'turn_started', turn: 1 })
    const all = await lines()
    expect(all).toHaveLength(4)
    expect(all.map((l) => l.event)).toEqual([
      'app_start',
      'turn_started',
      'app_start',
      'turn_started',
    ])
    // seq restarts, which is how a reader tells one run from the next.
    expect(all.map((l) => l.seq)).toEqual([1, 2, 1, 2])
  })

  it('rotates rather than growing without bound', async () => {
    const path = join(root, TELEMETRY_FILE)
    writeFileSync(path, 'x'.repeat(1_000_001), 'utf8')
    start()
    record({ event: 'turn_started', turn: 1 })
    await flushTelemetry()

    expect(readFileSync(`${path}.1`, 'utf8')).toHaveLength(1_000_001)
    const kept = readFileSync(path, 'utf8')
    expect(kept.length).toBeLessThan(1_000)
    expect(kept).toContain('app_start')
  })

  it('says where it is writing', () => {
    start()
    expect(telemetryPath()).toBe(join(root, TELEMETRY_FILE))
  })

  it('is a no-op before it is initialized, not a crash', () => {
    // The order handlers register in is not this module's business, and a turn
    // must never fail because telemetry was not ready.
    expect(() => recordFeedError('disconnected')).not.toThrow()
  })
})

describe('what a desk change records', () => {
  function twoDesks(): { before: Workspace; after: Workspace } {
    const before = createDefaultWorkspace()
    return { before, after: { ...before, windows: [...before.windows] } }
  }

  it('records a window the agent added, by type', async () => {
    start()
    const { before, after } = twoDesks()
    const extra = { ...before.windows[0], id: 'win_new' }
    recordWorkspaceDelta(before, { ...after, windows: [...after.windows, extra] }, 'agent')

    const events = (await lines()).filter((l) => l.event === 'window_created')
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ windowType: extra.type, by: 'agent' })
  })

  it('records a window the user removed between turns', async () => {
    start()
    const { before, after } = twoDesks()
    const [dropped, ...rest] = after.windows
    recordWorkspaceDelta(before, { ...after, windows: rest }, 'user')

    const events = (await lines()).filter((l) => l.event === 'window_removed')
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ windowType: dropped.type, by: 'user' })
  })

  it('records which context field moved and not what it moved to', async () => {
    start()
    const before = createDefaultWorkspace()
    const after = { ...before, context: { ...before.context, symbol: asSymbol('SOL') } }
    recordWorkspaceDelta(before, after, 'user')

    const events = (await lines()).filter((l) => l.event === 'context_changed')
    expect(events).toEqual([
      expect.objectContaining({ field: 'symbol', by: 'user' }),
    ])
    expect(JSON.stringify(events)).not.toContain('SOL')
  })

  it('treats a different desk as a different desk, not as wholesale churn', async () => {
    start()
    const before = createDefaultWorkspace()
    // An explicit id because `createWorkspace` mints `ws_${now}`: these two are
    // built in the same millisecond, so without it they are one desk and the
    // guard correctly reads an empty desk as three windows torn down.
    const other = createWorkspace({ id: 'ws_elsewhere', name: 'another desk' })
    recordWorkspaceDelta(before, other, 'user')

    const events = (await lines()).filter((l) => l.event !== 'app_start')
    expect(events).toEqual([])
  })
})
