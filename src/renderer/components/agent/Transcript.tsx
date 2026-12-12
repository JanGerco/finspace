// The conversation itself: what the user asked, what the agent said, and
// what it did to the desk — in the order those things happened.
//
// Two rules from the identity do most of the work here. Mono is for anything
// machine-ish and sans for prose, never both in one line: an action chip is
// wholly mono because a tool name and its outcome are one machine fact, and
// narration is wholly sans because it is a sentence. And bold colour is earned:
// the only saturated thing in the whole transcript is the hairline down the
// left of what the USER said, because that is the one element a person scans
// back through a long session looking for.

import { useEffect, useRef } from 'react'
import type { JSX } from 'react'
import { cn } from '../../lib/cn'
import type { AgentTurn, TurnBlock } from '../../stores/agentStore'

interface TranscriptProps {
  turns: AgentTurn[]
}

export function Transcript({ turns }: TranscriptProps): JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)

  // Follow the tail. Assigning scrollTop rather than calling scrollIntoView:
  // the latter scrolls every scrollable ancestor, which in a rail beside a
  // grid means the desk jumps every time a token lands.
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [turns])

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-y-auto"
      role="log"
      aria-live="polite"
      aria-label="Agent conversation"
      data-testid="agent-transcript"
    >
      {turns.length === 0 ? <EmptyTranscript /> : null}
      {turns.map((turn, i) => (
        <TurnView key={turn.id} turn={turn} first={i === 0} />
      ))}
    </div>
  )
}

/** The app has to encourage the instruction, not wait for it. Short,
 *  useful, and not apologetic about having nothing in it yet. */
function EmptyTranscript(): JSX.Element {
  return (
    <div className="flex flex-col gap-2 px-3 py-4">
      <p className="t-body m-0 text-[rgb(var(--fg-muted))]">
        Tell the agent what you are trading and it builds the desk — a chart, your position,
        funding, the whole workspace. Change your mind out loud and it rearranges
      </p>
      <span className="t-hint">(try &ldquo;build me a BTC perpetuals workspace&rdquo;)</span>
    </div>
  )
}

function TurnView({ turn, first }: { turn: AgentTurn; first: boolean }): JSX.Element {
  // A turn that has been acknowledged but has produced nothing yet still has to
  // look alive. Six seconds of blank rail reads as broken however fast the
  // model actually is. Reasoning counts as something: once it is streaming, a
  // parenthetical "(working)" underneath it would be saying less, louder.
  const silent =
    turn.blocks.length === 0 && turn.reasoning === null && !isSettled(turn.status)

  return (
    <article
      className={cn(
        'flex flex-col gap-2 px-3 py-3',
        !first && 'border-t border-[rgb(var(--border))]',
      )}
      data-testid={`agent-turn-${turn.id}`}
      data-status={turn.status}
    >
      <div className="flex flex-col gap-1">
        <span className="t-label">You</span>
        <p className="t-body m-0 border-l-2 border-[rgb(var(--accent)_/_0.55)] pl-2 text-[rgb(var(--fg))]">
          {turn.instruction}
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <span className="t-label">FinSpace</span>

        {turn.blocks.map((block) =>
          block.kind === 'text' ? (
            <p key={block.id} className="t-body m-0 whitespace-pre-wrap text-[rgb(var(--fg))]">
              {block.text}
            </p>
          ) : (
            <ActionChip key={block.id} block={block} />
          ),
        )}

        {turn.reasoning !== null ? <Reasoning text={turn.reasoning.text} id={turn.id} /> : null}

        {silent ? (
          <span className="t-hint" data-testid={`agent-thinking-${turn.id}`}>
            (working)
          </span>
        ) : null}

        {turn.status === 'cancelled' ? (
          <span className="t-hint" data-testid={`agent-cancelled-${turn.id}`}>
            (stopped)
          </span>
        ) : null}

        {turn.error ? (
          <p
            className="t-body m-0 text-[rgb(var(--alert))]"
            data-testid={`agent-error-${turn.id}`}
          >
            {turn.error}
          </p>
        ) : null}
      </div>
    </article>
  )
}

/**
 * What the agent is thinking, while it is still thinking it.
 *
 * This is the answer to a rail that sat blank for ten of a twelve-second
 * turn: not a spinner, not a canned "working on it", but the model's own
 * summary of what it is about to do. Which means it has to LOOK provisional,
 * because a plan rendered with the weight of a conclusion is worse than
 * nothing — the user reads "pin the BTC windows" and believes it happened.
 *
 * Two things carry that, neither of them colour alone. It is labelled, in the
 * same mono `t-label` the transcript already uses to say who is speaking, so
 * the register change is legible before a word is read. And the prose itself
 * is `--fg-faint`, a full step below narration's `--fg`, which is the same
 * relationship a rejected action chip has to an accepted one.
 *
 * It never scrolls back: the store drops it the instant narration lands, and
 * again when the turn settles. It survives a tool call only because the summary
 * and the call it explains arrive in the same tick — see `AgentTurn.reasoning`.
 * It renders LAST, under the chips, because it is the live slot: the bottom
 * line of a turn in flight is where a reader looks for what is happening now.
 */
function Reasoning({ text, id }: { text: string; id: string }): JSX.Element {
  return (
    <div className="flex flex-col gap-1" data-testid={`agent-reasoning-${id}`}>
      <span className="t-label">Thinking</span>
      <p className="t-body m-0 whitespace-pre-wrap text-[rgb(var(--fg-faint))]">{text}</p>
    </div>
  )
}

function isSettled(status: AgentTurn['status']): boolean {
  return status === 'done' || status === 'error' || status === 'cancelled'
}

/**
 * One tool call, as one line.
 *
 * A failure is rendered, muted, in place — never dropped. Swallowing it is how
 * an agent that tried and was refused ends up looking like an agent that
 * ignored you, and the whole point of a structured refusal is that it is a value the user
 * and the model can both read.
 */
function ActionChip({ block }: { block: Extract<TurnBlock, { kind: 'action' }> }): JSX.Element {
  return (
    <div
      className={cn(
        'chip h-auto min-h-[22px] items-start gap-2 py-[3px] leading-[16px]',
        !block.ok && 'border-[rgb(var(--alert)_/_0.35)]',
      )}
      data-testid="agent-action"
      data-ok={block.ok}
    >
      <span
        className={cn('dot mt-[5px] shrink-0', block.ok ? 'dot-ok' : 'dot-alert')}
        aria-hidden
      />
      <span
        className={cn(
          'shrink-0 font-[500]',
          block.ok ? 'text-[rgb(var(--fg))]' : 'text-[rgb(var(--fg-faint))]',
        )}
      >
        {block.name}
      </span>
      <span className={cn('min-w-0', !block.ok && 'text-[rgb(var(--fg-faint))]')}>
        — {block.summary}
      </span>
    </div>
  )
}
