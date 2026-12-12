import { afterEach, describe, expect, it } from 'vitest'
import { setSymbolUniverse } from '../symbol-universe'
import {
  createDefaultWorkspace,
  deserializeWorkspace,
  SCHEMA_VERSION,
  serializeWorkspace,
  summarize,
  toSerializable,
  validateWorkspace,
  type Workspace,
} from './index'
import { T0, workspaceWith } from './test-support'

/** The shape a wallet address has on disk; never validated here, only carried. */
const ADDRESS = '0x1234567890abcdef1234567890abcdef12345678'

const desk: Workspace = workspaceWith(
  { type: 'chart' },
  { type: 'trades' },
  { type: 'derivatives', config: { mode: 'funding' } },
  { type: 'orderbook', config: { symbol: 'ETH', depth: 40 } },
  { type: 'positions', config: { followsWorkspaceSymbol: false } },
  { type: 'market-stats', title: 'Overview' },
)

describe('round trip', () => {
  it('serialize -> JSON -> deserialize is deep-equal', () => {
    const result = deserializeWorkspace(serializeWorkspace(desk))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.workspace).toEqual(desk)
  })

  it('round-trips the default workspace too', () => {
    const original = createDefaultWorkspace({ id: 'ws_x', now: T0 })
    const result = deserializeWorkspace(serializeWorkspace(original))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.workspace).toEqual(original)
  })

  it('survives a second trip unchanged — no key is lost or invented', () => {
    const once = deserializeWorkspace(serializeWorkspace(desk))
    expect(once.ok).toBe(true)
    if (!once.ok) return
    expect(serializeWorkspace(once.workspace)).toBe(serializeWorkspace(desk))
  })

  it('accepts an already-parsed object, not just a string', () => {
    const result = deserializeWorkspace(toSerializable(desk))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.workspace).toEqual(desk)
  })

  it('stamps the schema version in the envelope', () => {
    expect(toSerializable(desk).schemaVersion).toBe(SCHEMA_VERSION)
  })
})

describe('rejecting bad blobs', () => {
  it.each([
    ['not JSON at all', 'this is not json'],
    ['a bare array', '[]'],
    ['null', 'null'],
    ['an unversioned workspace', JSON.stringify(desk)],
    ['a future schema version', JSON.stringify({ schemaVersion: 99, workspace: desk })],
    [
      'a window with an invented type',
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        workspace: { ...desk, windows: [{ ...desk.windows[0], type: 'heatmap' }] },
      }),
    ],
    [
      'a window missing its position',
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        workspace: { ...desk, windows: [{ ...desk.windows[0], position: undefined }] },
      }),
    ],
    [
      // Not "a symbol the venue does not list" — that one LOADS now, and has
      // its own describe block below. This is a string that could never be a
      // ticker on any venue: `feedKeyId` builds `candles:${symbol}:${tf}`, so a
      // symbol carrying the separator would collide two feeds into one key.
      'a symbol no feed key could carry',
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        workspace: { ...desk, context: { ...desk.context, symbol: 'PURR/USDC' } },
      }),
    ],
    [
      'an empty symbol in context',
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        workspace: { ...desk, context: { ...desk.context, symbol: '' } },
      }),
    ],
  ])('rejects %s', (_label, blob) => {
    const result = deserializeWorkspace(blob)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toBe('MALFORMED_WORKSPACE')
  })

  it('reports which field failed, so a corrupt save is diagnosable', () => {
    const result = deserializeWorkspace(
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        workspace: { ...desk, context: { ...desk.context, timeframe: '3s' } },
      }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues?.some((i) => i.path.includes('timeframe'))).toBe(true)
  })

  it('never throws', () => {
    for (const input of [undefined, null, 0, '', '{', [], { schemaVersion: 1 }]) {
      expect(() => deserializeWorkspace(input)).not.toThrow()
    }
  })
})

/* ── Desks saved on a market the venue has since dropped ──────────────────
   `docs/design/symbol-universe.md`, section 4. The desk loads WHOLE: same windows,
   same bindings, same geometry. What changes is what the window draws, and
   that is `WindowBody`'s job, not persistence's — an enum against the current
   universe here would fail the whole file over one window, which is the data
   loss section 4 refuses.                                                    */

describe('a delisted market', () => {
  afterEach(() => setSymbolUniverse(null))

  /** A desk built on DELIST, saved while the venue still listed it. */
  const saved = JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    workspace: {
      ...desk,
      context: { ...desk.context, symbol: 'DELIST' },
      windows: [{ ...desk.windows[0], contextBinding: { symbol: 'DELIST' } }],
    },
  })

  it('loads the desk whole, on a venue that no longer lists it', () => {
    setSymbolUniverse(['BTC', 'ETH', 'SOL'])

    const result = deserializeWorkspace(saved)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.workspace.context.symbol).toBe('DELIST')
    expect(result.workspace.windows).toHaveLength(1)
    expect(result.workspace.windows[0]?.contextBinding).toEqual({ symbol: 'DELIST' })
  })

  it('does not rewrite the desk to something that still lists', () => {
    // Rebinding would leave a desk that looks fine and shows something other
    // than what was saved, with nothing on screen saying so — the store-and-
    // screen drift the one action layer exists to prevent.
    setSymbolUniverse(['BTC'])

    const result = deserializeWorkspace(saved)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.workspace.context.symbol).not.toBe('BTC')
  })

  it('loads the same way when the universe never loaded at all', () => {
    // Offline. The load cannot depend on a fetch having come back, or an app
    // with no network rejects its own saved desks.
    setSymbolUniverse(null)

    const result = deserializeWorkspace(saved)
    expect(result.ok).toBe(true)
  })
})

describe('validateWorkspace', () => {
  it('accepts an in-memory workspace with no envelope', () => {
    const result = validateWorkspace(desk)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.workspace).toEqual(desk)
  })

  it('catches a corrupt store snapshot before it reaches disk', () => {
    const result = validateWorkspace({ ...desk, windows: [{ id: 'x' }] })
    expect(result.ok).toBe(false)
  })
})

describe('summarize', () => {
  it('is enough for the picker without loading the body', () => {
    expect(summarize(desk)).toEqual({
      id: desk.id,
      name: desk.name,
      updatedAt: desk.updatedAt,
      windowCount: 6,
    })
  })
})

/* ── Desks saved before the agent window was retired ──────────────────────
   These are honestly schemaVersion 1; it is the set of window types inside
   that shrank. They have to keep opening, minus the window that no longer
   exists.                                                                   */

describe('a retired window type', () => {
  /** What a desk saved before the change literally looks like on disk. */
  function withAgentWindow(): unknown {
    const envelope = toSerializable(desk) as unknown as {
      schemaVersion: number
      workspace: { windows: unknown[] }
    }
    return {
      schemaVersion: envelope.schemaVersion,
      workspace: {
        ...envelope.workspace,
        windows: [
          ...envelope.workspace.windows,
          {
            id: 'win_agent',
            type: 'agent',
            config: {},
            position: { x: 0, y: 40, w: 4, h: 14 },
            contextBinding: { symbol: 'workspace' },
            createdBy: 'user',
          },
        ],
      },
    }
  }

  it('opens the desk without it, rather than refusing the whole file', () => {
    const result = deserializeWorkspace(withAgentWindow())
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.workspace.windows.map((w) => w.id)).not.toContain('win_agent')
    // Everything else survived — this is a migration, not a reset.
    expect(result.workspace.windows).toHaveLength(desk.windows.length)
  })

  it('reads it out of a JSON string too, which is the shape on disk', () => {
    const result = deserializeWorkspace(JSON.stringify(withAgentWindow()))
    expect(result.ok).toBe(true)
  })

  it('closes the hole it leaves, so the store and the grid agree', () => {
    const result = deserializeWorkspace(withAgentWindow())
    expect(result.ok).toBe(true)
    if (!result.ok) return

    // The dropped window sat at y:40. Nothing may be left stranded below the
    // desk it was part of.
    const lowest = Math.max(...result.workspace.windows.map((w) => w.position.y))
    expect(lowest).toBeLessThan(40)
  })

  it('leaves a desk with no retired window byte-for-byte alone', () => {
    const result = deserializeWorkspace(serializeWorkspace(desk))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.workspace).toEqual(desk)
  })
})

describe('a desk saved with an account address in its context', () => {
  /** What every desk saved before the wallet became app state looks like on
   *  disk. `workspaceContextSchema` is strict, so this file is unreadable
   *  unless the load knows to lift the field out. */
  function withAccountAddress(address: unknown = ADDRESS): unknown {
    const envelope = toSerializable(desk) as unknown as {
      schemaVersion: number
      workspace: { context: Record<string, unknown> }
    }
    return {
      schemaVersion: envelope.schemaVersion,
      workspace: {
        ...envelope.workspace,
        context: { ...envelope.workspace.context, accountAddress: address },
      },
    }
  }

  it('opens, rather than being refused for a key we removed', () => {
    const result = deserializeWorkspace(withAccountAddress())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.workspace.context).toEqual(desk.context)
    expect(result.workspace.windows).toHaveLength(desk.windows.length)
  })

  it('hands the address back so it can be adopted instead of retyped', () => {
    const result = deserializeWorkspace(withAccountAddress())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.legacyAccountAddress).toBe(ADDRESS)
  })

  it('reads it out of a JSON string too, which is the shape on disk', () => {
    const result = deserializeWorkspace(JSON.stringify(withAccountAddress()))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.legacyAccountAddress).toBe(ADDRESS)
  })

  it('reports nothing for a desk that never had one', () => {
    const result = deserializeWorkspace(serializeWorkspace(desk))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.legacyAccountAddress).toBeUndefined()
    // Untouched files must come back byte-for-byte, migration or no migration.
    expect(result.workspace).toEqual(desk)
  })

  it('ignores a stored value that is not an address-shaped string', () => {
    // Nothing validates this field any more — it is read off disk before the
    // schema runs — so a hand-edited file must not put junk into app state.
    for (const junk of [null, 42, '', { address: ADDRESS }]) {
      const result = deserializeWorkspace(withAccountAddress(junk))
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      expect(result.legacyAccountAddress).toBeUndefined()
    }
  })
})
