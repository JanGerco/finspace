// Desk titling, with the Agent SDK mocked.
//
// No subprocess, no login, no network — the same discipline as loop.test.ts.
// What matters here is the contract the renderer depends on: a title comes
// back clean, or null comes back, and NOTHING throws. The rail has already
// saved the desk by the time this runs.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultWorkspace } from '@shared/workspace'

let capturedOptions: Record<string, unknown> = {}
let capturedPrompt = ''
/** What the fake CLI does this call: yield these events, or throw. */
let plan: { events?: unknown[]; throws?: Error } = {}

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ prompt, options }: { prompt: string; options: Record<string, unknown> }) => {
    capturedPrompt = prompt
    capturedOptions = options
    return (async function* () {
      if (plan.throws) throw plan.throws
      for (const event of plan.events ?? []) yield event
    })()
  },
}))

vi.mock('../services/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}))

const { buildPrompt, generateDeskTitle, sanitizeTitle } = await import('./title')

const WORKSPACE = createDefaultWorkspace({ id: 'ws_x', now: '2026-01-01T00:00:00.000Z' })

function result(text: string, over: Record<string, unknown> = {}): unknown {
  return { type: 'result', subtype: 'success', is_error: false, result: text, ...over }
}

beforeEach(() => {
  plan = {}
  capturedOptions = {}
  capturedPrompt = ''
})

describe('generateDeskTitle', () => {
  it('returns the title the model wrote', async () => {
    plan = { events: [result('BTC Funding Squeeze')] }
    expect(
      await generateDeskTitle({ instruction: 'show me BTC funding', workspace: WORKSPACE }),
    ).toBe('BTC Funding Squeeze')
  })

  it('runs with no tools at all — a naming turn reaches for nothing', async () => {
    plan = { events: [result('BTC Desk')] }
    await generateDeskTitle({ instruction: 'a desk', workspace: WORKSPACE })
    expect(capturedOptions.tools).toEqual([])
    expect(capturedOptions.maxTurns).toBe(1)
    // Naming a desk is not a conversation anyone resumes.
    expect(capturedOptions.persistSession).toBe(false)
  })

  it('shows the model the request AND what the desk holds', async () => {
    plan = { events: [result('BTC Desk')] }
    await generateDeskTitle({ instruction: 'show me BTC funding', workspace: WORKSPACE })
    expect(capturedPrompt).toContain('show me BTC funding')
    expect(capturedPrompt).toContain('Chart')
    expect(capturedPrompt).toContain('symbol BTC')
  })

  it('returns null when the turn failed, rather than failing the save', async () => {
    plan = { events: [{ type: 'result', subtype: 'error_during_execution' }] }
    expect(await generateDeskTitle({ instruction: 'x', workspace: WORKSPACE })).toBeNull()
  })

  it('returns null when the turn reported an API error', async () => {
    plan = { events: [result('overloaded', { is_error: true })] }
    expect(await generateDeskTitle({ instruction: 'x', workspace: WORKSPACE })).toBeNull()
  })

  it('swallows a thrown SDK failure — signed out is not a save failure', async () => {
    plan = { throws: new Error('401 authentication') }
    expect(await generateDeskTitle({ instruction: 'x', workspace: WORKSPACE })).toBeNull()
  })

  it('returns null when the turn produced no result at all', async () => {
    plan = { events: [] }
    expect(await generateDeskTitle({ instruction: 'x', workspace: WORKSPACE })).toBeNull()
  })
})

describe('sanitizeTitle', () => {
  it('keeps a clean title', () => {
    expect(sanitizeTitle('BTC Funding Squeeze')).toBe('BTC Funding Squeeze')
  })

  it('strips the quotes and the lead-in a chattier reply carries', () => {
    expect(sanitizeTitle('Title: "BTC Funding Squeeze"')).toBe('BTC Funding Squeeze')
    expect(sanitizeTitle('**ETH Liquidation Watch**')).toBe('ETH Liquidation Watch')
    expect(sanitizeTitle('SOL Momentum Desk.')).toBe('SOL Momentum Desk')
  })

  it('takes the first non-empty line', () => {
    expect(sanitizeTitle('\n\nBTC Funding Squeeze\n\nAlternatively: BTC Watch')).toBe(
      'BTC Funding Squeeze',
    )
  })

  it('rejects prose — a paragraph truncated is a worse name than the derived one', () => {
    expect(
      sanitizeTitle(
        'Here is a name for your desk, which I chose because it reflects the funding focus',
      ),
    ).toBeNull()
  })

  it('rejects an empty reply', () => {
    expect(sanitizeTitle('')).toBeNull()
    expect(sanitizeTitle('   \n  ')).toBeNull()
    expect(sanitizeTitle('""')).toBeNull()
  })
})

describe('buildPrompt', () => {
  it('names the windows the desk actually holds', () => {
    const prompt = buildPrompt({ instruction: 'build it', workspace: WORKSPACE })
    expect(prompt).toContain('Chart')
    expect(prompt).toContain('Time & Sales')
    expect(prompt).toContain('Name this desk.')
  })
})
