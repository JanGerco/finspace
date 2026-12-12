/**
 * Naming a newly saved desk.
 *
 * "Save desk" mints a NEW desk every time (see `forkWorkspace`), so without
 * this the rail fills with rows all called "FinSpace" and the user has only a
 * timestamp to tell them apart.
 */

/** The workspace schema's cap, mirrored here so a long name is trimmed to fit
 *  rather than rejected at save time. */
const MAX_NAME = 120

/** A name that no saved desk is already using.
 *
 * Copies are numbered off the STEM, not off the last name produced: a desk
 * saved five times reads "FinSpace 5", never "FinSpace 2 2 2 2". Comparison is
 * case-insensitive because two rows differing only in case read as duplicates.
 */
export function uniqueDeskName(base: string, taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()))
  const wanted = clamp(base.trim() || 'Untitled desk')
  if (!used.has(wanted.toLowerCase())) return wanted

  const stem = wanted.replace(/\s+\d+$/, '').trim() || wanted
  for (let n = 2; ; n++) {
    const candidate = withSuffix(stem, ` ${n}`)
    if (!used.has(candidate.toLowerCase())) return candidate
  }
}

function clamp(name: string): string {
  return name.length <= MAX_NAME ? name : name.slice(0, MAX_NAME).trimEnd()
}

/** Trims the STEM to make room for the suffix — a name cut to length after the
 *  number is appended would lose the very digit that makes it unique. */
function withSuffix(stem: string, suffix: string): string {
  const room = Math.max(1, MAX_NAME - suffix.length)
  return `${stem.slice(0, room).trimEnd()}${suffix}`
}

/* ── Titling a desk from the conversation ─────────────────────────────────
   A desk is built by asking for it, so the request that built it is the best
   name anyone is going to write for it. "Show me BTC funding next to the
   book" beats "FinSpace 4" in the rail, and it costs no model call: the
   transcript already holds what the user typed, verbatim.             */

/** Longer than this stops being a title and starts being the sentence again.
 *  The rail is 220px, so nothing near this is fully visible anyway — the cap
 *  is about what the name MEANS when it is read back, not about fitting. */
const MAX_TITLE = 48

/** The slice of a transcript turn a title needs. Structural on purpose: this
 *  module has no business importing the agent store. */
export interface TitledTurn {
  readonly instruction: string
  readonly blocks: readonly {
    readonly kind: string
    readonly name?: string
    readonly ok?: boolean
  }[]
}

/** The one tool that names a desk. If the user asked for a name, that name is
 *  the answer and nothing here should second-guess it. */
const RENAME_TOOL = 'rename_workspace'

/** Read-only, so a turn that only did this changed no desk and titles none. */
const READ_ONLY_TOOLS = new Set(['get_workspace_state'])

/**
 * A name for the desk about to be saved, taken from the chat request that last
 * shaped it — or `fallback` when the transcript has nothing to offer.
 *
 * Searched newest-first, and only turns that actually CHANGED the desk count:
 * "what's funding on BTC?" is a question, not the thing you just built.
 */
export function deskNameFromChat(turns: readonly TitledTurn[], fallback: string): string {
  const request = findShapingRequest(turns)
  return (request ? titleFromInstruction(request) : '') || fallback
}

/**
 * The chat request that last CHANGED the desk, verbatim — or null when there
 * isn't one.
 *
 * Verbatim because two callers want different things from it: the local title
 * above, and the model, which writes a better one from the same words.
 *
 * Searched newest-first, and only turns that actually changed something count:
 * "what's funding on BTC?" is a question, not the thing you just built. Null
 * for an explicit rename too — the user has already said what to call this
 * desk, and neither caller should talk them out of it.
 */
export function findShapingRequest(turns: readonly TitledTurn[]): string | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    if (!turn) continue
    const changes = turn.blocks.filter(
      (block) =>
        block.kind === 'action' &&
        block.ok !== false &&
        !READ_ONLY_TOOLS.has(block.name ?? ''),
    )
    if (changes.length === 0) continue
    if (changes.some((block) => block.name === RENAME_TOOL)) return null
    return turn.instruction.trim() || null
  }
  return null
}

/** One request, turned into something readable in a 220px rail. Empty when the
 *  request was nothing but pleasantries. */
export function titleFromInstruction(instruction: string): string {
  const collapsed = instruction.replace(/\s+/g, ' ').trim()
  const stripped = stripLeadIn(collapsed)
  // First clause only. A request with three sentences in it is titled by the
  // first, the way a commit is titled by its subject line.
  const core = (stripped.split(/[.!?;\n]/)[0] ?? '').trim() || stripped
  if (!core) return ''
  return capitalize(truncateAtWord(core.replace(/[\s,:;-]+$/, ''), MAX_TITLE))
}

/** "hey claude, could you please …" is how people talk and none of it is the
 *  request. Stripped repeatedly because these stack. */
const LEAD_IN =
  /^(?:hey|hi|hello|yo|ok(?:ay)?|so|now|then|and|also|please|pls|claude|can you|could you|would you|will you|i want(?: you)?(?: to)?|i(?:'|’)?d like(?: you)?(?: to)?|let(?:'|’)?s|lets|give me|for me)\b[\s,]*/i

function stripLeadIn(text: string): string {
  let out = text
  for (let i = 0; i < 5; i++) {
    const next = out.replace(LEAD_IN, '')
    if (next === out) break
    out = next
  }
  // Nothing survived, so the request was pleasantries end to end and there is
  // no title in it. Say so rather than handing back the pleasantries.
  return out.trim()
}

/** Cuts on a word boundary when there is a reasonable one, so a title reads as
 *  a shortened phrase rather than a severed word. */
function truncateAtWord(text: string, max: number): string {
  if (text.length <= max) return text
  const head = text.slice(0, max)
  const space = head.lastIndexOf(' ')
  const cut = space > max * 0.6 ? head.slice(0, space) : head
  return `${cut.replace(/[\s,:;-]+$/, '')}…`
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}
