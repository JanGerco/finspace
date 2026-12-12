// The run's ledger: one row per definition-of-done step, printed as it happens and summarised
// at the end.
//
// `NOT-VERIFIABLE` is a first-class outcome rather than a skipped test, and it
// is never reported alone: a step that cannot be checked headlessly still
// records what WAS checked, so the report can say "the window set is right, but
// nobody has seen it" instead of implying either more or less than that.

export type StepStatus = 'PASS' | 'FAIL' | 'NOT-VERIFIABLE'

export interface Step {
  n: number
  title: string
  status: StepStatus
  /** Facts the status rests on. Numbers and names, not adjectives. */
  evidence: string[]
  /** Why a step is not verifiable, or what a pass does not cover. */
  caveat?: string
}

export interface TurnRecord {
  label: string
  instruction: string
  ms: number
  /** Tool names in call order, `!` marking a call the reducer rejected. */
  calls: string[]
  /** Narration, split the way the agent panel splits it: a delta arriving after
   *  a tool call opens a NEW block rather than reopening the last one. Joining
   *  them into one string would report a run-on sentence the user never sees. */
  narration: string[]
  ok: boolean
  error?: string
  /** ms from hitting enter to the first narration token, and to the first tool
   *  call. The dead gap before anything moves is what actually matters;
   *  total duration cannot see it. Undefined when the turn produced neither. */
  firstTextMs?: number
  firstToolMs?: number
  /** ms to the first streamed reasoning summary. Added when thinking display
   *  was turned on: from that point `firstTextMs` alone stopped answering the
   *  question this record exists to answer, because the first thing the user
   *  SEES may now be a thought rather than a sentence. The narration number is
   *  kept beside it — the two together say whether the gap was closed or merely
   *  relabelled. Undefined when the model answered without thinking. */
  firstThinkingMs?: number
}

const MARK: Record<StepStatus, string> = {
  PASS: 'PASS          ',
  FAIL: 'FAIL          ',
  'NOT-VERIFIABLE': 'NOT-VERIFIABLE',
}

export class Report {
  readonly steps: Step[] = []
  readonly turns: TurnRecord[] = []
  readonly notes: string[] = []

  step(n: number, title: string, status: StepStatus, evidence: string[], caveat?: string): Step {
    const row: Step = { n, title, status, evidence, ...(caveat ? { caveat } : {}) }
    this.steps.push(row)
    console.log(`${MARK[status]}  ${String(n).padStart(2)}. ${title}`)
    for (const line of evidence) console.log(`                    ${line}`)
    if (caveat) console.log(`                    — ${caveat}`)
    return row
  }

  turn(record: TurnRecord): void {
    this.turns.push(record)
  }

  /** Something true about the run that is not one step's business. */
  note(text: string): void {
    this.notes.push(text)
    console.log(`  note: ${text}`)
  }

  get failed(): Step[] {
    return this.steps.filter((s) => s.status === 'FAIL')
  }

  summary(): string {
    const counts = { PASS: 0, FAIL: 0, 'NOT-VERIFIABLE': 0 }
    for (const s of this.steps) counts[s.status] += 1
    return `${counts.PASS} pass · ${counts.FAIL} fail · ${counts['NOT-VERIFIABLE']} not verifiable`
  }
}

export function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`
}
