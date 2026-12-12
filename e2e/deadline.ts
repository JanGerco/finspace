// A timeout that can be stood down.
//
// This exists because of a bug that cost this repo a known issue and a
// force-exit: the harness bounded each agent turn with
//
//   Promise.race([invoke(AGENT_SEND, …), sleep(TURN_TIMEOUT_MS).then(cancel)])
//
// which reads correctly and is not. **Winning a race does not cancel the loser.**
// The sleep's timer stays pending — and ref'd — for its full three minutes after
// the turn has long since answered, so three turns left three live timers, and
// node had a reason to stay alive for three minutes after `dispose` had released
// everything it owned. The handle was never the SDK's subprocess; it was this.
//
// The rule the shape encodes: a timer is a resource with an owner, and the owner
// releases it. `clearTimeout` on the winning path is the whole fix.

export interface Deadline<T> {
  /** Settles only if the deadline passes. Race the real work against this. */
  readonly reached: Promise<T>
  /** Stand the timer down. Idempotent, and safe after it has already fired. */
  cancel(): void
}

/**
 * `onReached` runs when the clock runs out and its result settles `reached`.
 * It is not called if `cancel` gets there first.
 */
export function deadline<T>(ms: number, onReached: () => T | Promise<T>): Deadline<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const reached = new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      Promise.resolve()
        .then(onReached)
        .then(resolve, reject)
    }, ms)
  })
  // Nothing awaits `reached` when the work wins, so an expiry that rejected
  // after the fact would surface as an unhandled rejection with no owner left
  // to catch it. The race's winner has already been reported by then.
  reached.catch(() => {})
  return {
    reached,
    cancel: () => clearTimeout(timer),
  }
}
