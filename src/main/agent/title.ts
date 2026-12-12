// Naming a saved desk, by asking the model.
//
// The renderer can already derive a name from the chat request on its own
// (`lib/desk-name.ts`), and does — instantly, with no process to spawn. This
// module is the improvement on top of it: a one-shot turn that reads the
// request AND the desk it produced, and writes the three-to-six words a person
// would have typed. "BTC Funding Squeeze" instead of "Show me BTC funding next
// to the book".
//
// It runs on the same Claude Code subscription as the turn loop (no key
// in this app), through the same SDK, with every tool removed. It is allowed
// to fail: every caller has the derived name to fall back on, which is why
// nothing here throws.

import { query } from '@anthropic-ai/claude-agent-sdk'
import { WINDOW_TYPE_LABELS } from '@shared/workspace'
import type { Workspace } from '@shared/workspace'
import { getLogger } from '../services/logger'

const logger = getLogger('agent-title')

/** A title is a handful of words. Anything past this is the model narrating,
 *  and we would rather fall back than put a paragraph in the rail. */
const MAX_TITLE = 48

/** The turn is one exchange with no tools; if it has not landed by now the CLI
 *  is wedged, and a save that never settles its name is worse than a derived
 *  one. */
const TIMEOUT_MS = 25_000

const SYSTEM_PROMPT = `You name saved trading desks in a financial terminal.

The user built a desk by asking for it. Given their request and what the desk
ended up holding, write the name they would have typed themselves.

Rules:
- 2 to 5 words. Never more than 48 characters.
- Name the instrument and the job: "BTC Funding Squeeze", "ETH Liquidation Watch".
- Title Case. No quotes, no trailing punctuation, no emoji.
- Reply with the title alone. No preamble, no explanation, no alternatives.`

export interface DeskTitleRequest {
  /** The chat request that shaped the desk, verbatim. */
  instruction: string
  workspace: Workspace
}

/**
 * A short title for this desk, or null when the model could not produce one.
 *
 * Null is a normal outcome — offline, signed out, rate limited, or a reply that
 * did not look like a title. The caller keeps the name it already had.
 */
export async function generateDeskTitle(
  request: DeskTitleRequest,
  signal?: AbortSignal,
): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  signal?.addEventListener('abort', () => controller.abort(), { once: true })

  try {
    const response = query({
      prompt: buildPrompt(request),
      options: {
        systemPrompt: SYSTEM_PROMPT,
        // No tools at all — this turn reads two paragraphs and writes five
        // words. Nothing it could reach for would help.
        tools: [],
        maxTurns: 1,
        // A title is a simple task; effort here buys latency, not quality.
        effort: 'low',
        // Naming a desk is not a conversation anyone resumes, and it has no
        // business appearing in the user's Claude Code session history.
        persistSession: false,
        abortController: controller,
      },
    })

    for await (const event of response) {
      if (event.type !== 'result') continue
      if (event.subtype !== 'success' || event.is_error) {
        logger.info(`no title: turn ended ${event.subtype}`)
        return null
      }
      return sanitizeTitle(event.result)
    }
    return null
  } catch (cause) {
    // Logged, never rethrown, never surfaced: the desk is already saved under
    // a name the user can read.
    logger.info(`no title: ${cause instanceof Error ? cause.message : String(cause)}`)
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** What the model gets. The desk contents matter as much as the request: "add
 *  the book too" names nothing on its own, but names plenty next to a window
 *  list. */
export function buildPrompt(request: DeskTitleRequest): string {
  return [
    'The user asked for:',
    request.instruction.trim(),
    '',
    'The desk they got:',
    describeDesk(request.workspace),
    '',
    'Name this desk.',
  ].join('\n')
}

function describeDesk(workspace: Workspace): string {
  const context = workspace.context
  const windows = workspace.windows.map((w) => WINDOW_TYPE_LABELS[w.type])
  const parts = [`symbol ${context.symbol}`]
  if (context.timeframe) parts.push(`timeframe ${context.timeframe}`)
  parts.push(windows.length > 0 ? `windows: ${windows.join(', ')}` : 'no windows')
  return parts.join(' · ')
}

/**
 * What came back, reduced to something that can be a name — or null.
 *
 * The model is instructed to reply with the title alone, and usually does. This
 * is what happens when it does not: the first line, stripped of the quotes and
 * the "Title:" lead-in a chattier reply carries, and rejected outright if it
 * still does not look like a title.
 */
export function sanitizeTitle(raw: string): string | null {
  const firstLine = raw.split('\n').find((line) => line.trim().length > 0)
  if (!firstLine) return null

  const title = firstLine
    .replace(/^\s*(?:title|name)\s*[:—-]\s*/i, '')
    .replace(/^[\s"'“”‘’*`]+|[\s"'“”‘’*`.,;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!title) return null
  // A reply this long is prose, not a name, and truncating prose produces a
  // worse name than the one the caller already has.
  if (title.length > MAX_TITLE) return null
  return title
}
