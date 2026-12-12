// Run with the harness's own config, which is the only one that includes this
// folder:  npx vitest run -c e2e/vite.config.ts
//
// The assertion that matters is not "the promise resolved" — it is
// `getActiveResourcesInfo()`. That is the observation the original bug hid
// behind: the race settled correctly every time, and the process still would
// not exit. Unref'd timers are not reported there, so a `Timeout` in that list
// is exactly "a timer node is staying alive for".

import { describe, expect, it } from 'vitest'
import { deadline } from './deadline'

/** How many timers node currently considers a reason to keep running. Read as a
 *  DELTA around the code under test: vitest's own worker keeps timers of its
 *  own, so the absolute number is not ours to assert. */
const pendingTimers = (): number =>
  process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length

describe('deadline', () => {
  it('leaves no pending timer once cancelled', async () => {
    const before = pendingTimers()
    const d = deadline(60_000, () => 'expired')
    expect(pendingTimers()).toBe(before + 1)

    d.cancel()
    expect(pendingTimers()).toBe(before)
  })

  it('does not run onReached after cancel', async () => {
    let ran = false
    const d = deadline(1, () => {
      ran = true
      return null
    })
    d.cancel()
    await new Promise((r) => setTimeout(r, 20))
    expect(ran).toBe(false)
  })

  it('settles with onReached when the clock runs out', async () => {
    const d = deadline(1, () => 'expired')
    await expect(d.reached).resolves.toBe('expired')
  })

  it('is safe to cancel after it has already fired', async () => {
    const before = pendingTimers()
    const d = deadline(1, () => null)
    await d.reached
    expect(() => d.cancel()).not.toThrow()
    expect(pendingTimers()).toBe(before)
  })

  // The regression this file exists for: three of these, uncancelled, are what
  // kept `npm run e2e:live` alive for three minutes after its report.
  it('loses a race without leaving its timer behind', async () => {
    const before = pendingTimers()
    const d = deadline(60_000, () => 'expired')
    const winner = await Promise.race([Promise.resolve('work'), d.reached])
    d.cancel()
    expect(winner).toBe('work')
    expect(pendingTimers()).toBe(before)
  })
})
