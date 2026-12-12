// The account — one public Hyperliquid address, for the app.
//
// Deliberately NOT part of the workspace. The address used to live in
// `workspace.context`, which made the wallet a property of the layout: saving a
// desk froze whichever address was set at the time, loading one imposed it, and
// a desk built before the address was pasted came back with no account and took
// the live one down with it. A person has one wallet and many desks.
//
// Main owns the value; this store is the renderer's copy of it. Every write
// goes through the bridge, so what the top bar shows and what settings.json
// holds cannot drift — and a reload comes back connected.

import { create } from 'zustand'

interface AccountStore {
  /** null means no account has been added yet — a real state, not a missing
   *  value, and the state every new user starts in. */
  address: string | null

  /** False until main has answered once. A top bar that offers "Add Hyperliquid
   *  account" before it has looked is telling the user something untrue, so the
   *  button waits for this rather than assuming null. */
  hydrated: boolean

  /** The last rejection from main, or null. An address typo is a thing to
   *  render, not an exception. */
  error: string | null

  /** Read what a previous session left. Idempotent and safe to call from an
   *  effect that may run twice. */
  hydrate: () => Promise<void>

  /** Set the account, or pass null to clear it. Resolves once main has
   *  accepted or rejected it. */
  setAddress: (next: string | null) => Promise<void>
}

export const useAccountStore = create<AccountStore>((set, get) => ({
  address: null,
  hydrated: false,
  error: null,

  hydrate: async () => {
    if (get().hydrated) return
    // The bridge is asked, not assumed. No bridge at all is a test or a
    // browser tab, and an older preload has no `getAddress` on it — neither is
    // a failure, so settle `hydrated` rather than leaving the UI waiting on an
    // answer that is never coming.
    const api = window.api
    if (typeof api?.account?.getAddress !== 'function') {
      set({ hydrated: true })
      return
    }
    const address = await api.account.getAddress()
    // A user who pasted an address while this was in flight has said something
    // more recent than the file has; their paste wins.
    set((state) => (state.address === null ? { address, hydrated: true } : { hydrated: true }))
  },

  setAddress: async (next) => {
    const api = window.api
    if (typeof api?.account?.setAddress !== 'function') {
      // Nothing to persist to, but the top bar still has to reflect what the
      // user just did.
      set({ address: next, error: null })
      return
    }

    // Optimistic: the address was already validated by the popover, and the
    // positions window should start loading on the click rather than after a
    // round trip. The rejection path below puts the previous one back.
    const previous = get().address
    set({ address: next, error: null })

    const rejection = await api.account.setAddress(next)
    if (rejection) set({ address: previous, error: rejection.detail })
  },
}))
