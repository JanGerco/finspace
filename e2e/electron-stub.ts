// The only thing this harness fakes: the Electron shell.
//
// Everything under test — the IPC handlers, the provider hub, the reducer, the
// agent loop — is the real module. But `src/main/**` imports `ipcMain` and
// `app` from a package that only exists inside an Electron process, so a
// headless run has to supply those two objects or nothing loads at all.
//
// It is a stub, not a mock: it stores handlers and hands back a path. It has no
// opinion about what any handler does, and every assertion in the run is made
// against a real handler's real return value. `e2e/vite.config.ts` aliases the
// bare specifier `electron` here, so `src/main/ipc/*.ts` is loaded verbatim.

import { join } from 'node:path'
import { tmpdir } from 'node:os'

export interface StubEvent {
  sender: FakeWebContents
}

type Handler = (event: StubEvent, ...args: never[]) => unknown

const handlers = new Map<string, Handler>()

export const ipcMain = {
  handle(channel: string, handler: Handler): void {
    handlers.set(channel, handler)
  },
  removeHandler(channel: string): void {
    handlers.delete(channel)
  },
  on(): void {},
  removeAllListeners(): void {},
}

/** Channels main answered a `handle` for, in registration order. */
export function registeredChannels(): string[] {
  return [...handlers.keys()]
}

/**
 * Call a real handler the way `ipcRenderer.invoke` would.
 *
 * Throws on an unregistered channel rather than returning undefined: a silent
 * undefined here would read downstream as "the handler said no", which is a
 * different and much more interesting failure than "nobody registered it".
 */
export async function invoke<T = unknown>(
  channel: string,
  sender: FakeWebContents,
  ...args: unknown[]
): Promise<T> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`no handler registered for "${channel}"`)
  return (await handler({ sender }, ...(args as never[]))) as T
}

/** Resolved lazily, so the entry script can set FINSPACE_USERDATA in its body
 *  — ESM would have evaluated this module long before that line runs. */
let userDataDir: string | null = null

function resolveUserData(): string {
  if (userDataDir !== null) return userDataDir
  userDataDir =
    process.env.FINSPACE_USERDATA ?? join(tmpdir(), 'finspace-e2e', `run-${process.pid}`)
  return userDataDir
}

export const app = {
  getPath(name: string): string {
    const base = resolveUserData()
    switch (name) {
      case 'userData':
        return base
      case 'logs':
        return join(base, 'logs')
      case 'documents':
        return join(base, 'documents')
      default:
        throw new Error(`electron-stub: unsupported path name "${name}"`)
    }
  },
}

/**
 * Just enough `WebContents` for the three modules that hold one: an id, a
 * `send` that records, `isDestroyed`, and the `destroyed` event the market and
 * account refcounts release on.
 */
export class FakeWebContents {
  /** `at` is what makes time-to-first-token measurable: the run needs to know
   *  WHEN a narration delta reached the renderer, not just that it did. */
  readonly sent: { channel: string; payload: unknown; at: number }[] = []
  private destroyed = false
  private readonly listeners: (() => void)[] = []

  constructor(readonly id: number) {}

  isDestroyed(): boolean {
    return this.destroyed
  }

  send(channel: string, payload: unknown): void {
    this.sent.push({ channel, payload, at: Date.now() })
  }

  once(event: string, listener: () => void): void {
    if (event === 'destroyed') this.listeners.push(listener)
  }

  /** What a window close or a reload does — the case a leaked ref shows up in. */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    for (const listener of this.listeners.splice(0)) listener()
  }

  received(channel: string): unknown[] {
    return this.sent.filter((m) => m.channel === channel).map((m) => m.payload)
  }
}
