// The contextBridge surface, from the renderer's side of it.
//
// Scoped to the ACCOUNT methods, which is what this file was added alongside.
// What is worth asserting about a bridge is not that it forwards — it is which
// channel each method forwards to, that a listener can be removed again, and
// that the `IpcRendererEvent` never reaches page code: its `sender` is a way
// back to every channel main has ever registered, which is the whole reason
// this bridge exists.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FeedState } from '@shared/models/feed'
import type { FinSpaceApi } from './api-types'

const bridge = vi.hoisted(() => ({
  exposed: null as unknown,
  invokes: [] as { channel: string; args: unknown[] }[],
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
}))

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: unknown) => {
      bridge.exposed = api
    },
  },
  ipcRenderer: {
    invoke: (channel: string, ...args: unknown[]) => {
      bridge.invokes.push({ channel, args })
      return Promise.resolve(null)
    },
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      const set = bridge.listeners.get(channel) ?? new Set()
      set.add(listener)
      bridge.listeners.set(channel, set)
    },
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
      bridge.listeners.get(channel)?.delete(listener)
    },
  },
}))

// The module refuses to expose anything without it, which is a property worth
// keeping — so the test satisfies it rather than working around it.
;(process as NodeJS.Process & { contextIsolated?: boolean }).contextIsolated = true

const { IPC } = await import('../shared/ipc-channels')
await import('./index')

const api = bridge.exposed as FinSpaceApi

function emit(channel: string, state: FeedState): void {
  for (const listener of bridge.listeners.get(channel) ?? []) {
    listener({ sender: 'the whole channel surface' }, state)
  }
}

const ACCOUNT_STATE = {
  id: 'account:0xabc',
  key: { kind: 'account', address: '0xabc' },
  kind: 'account',
  status: 'live',
  data: null,
  error: null,
  ts: 1,
} as unknown as FeedState

beforeEach(() => {
  bridge.invokes.length = 0
  bridge.listeners.clear()
})

describe('window.api.account', () => {
  it('carries exactly four methods, and none of them is a credential', () => {
    expect(Object.keys(api.account).sort()).toEqual([
      'getAddress',
      'onUpdate',
      'setAddress',
      'summary',
    ])
    expect(JSON.stringify(Object.keys(api.account))).not.toMatch(/key|seed|sign|order|trade/i)
  })

  it('reads the remembered address on ACCOUNT_GET_ADDRESS, sending nothing', async () => {
    await api.account.getAddress()
    expect(bridge.invokes).toEqual([{ channel: IPC.ACCOUNT_GET_ADDRESS, args: [] }])
  })

  it('sends an address on ACCOUNT_SET_ADDRESS', async () => {
    await api.account.setAddress('0x1111111111111111111111111111111111111111')
    expect(bridge.invokes).toEqual([
      {
        channel: IPC.ACCOUNT_SET_ADDRESS,
        args: ['0x1111111111111111111111111111111111111111'],
      },
    ])
  })

  it('sends null to clear, rather than a second channel', async () => {
    await api.account.setAddress(null)
    expect(bridge.invokes[0]).toEqual({ channel: IPC.ACCOUNT_SET_ADDRESS, args: [null] })
  })

  it('asks for a summary on ACCOUNT_GET_SUMMARY', async () => {
    await api.account.summary('0x2222222222222222222222222222222222222222')
    expect(bridge.invokes[0]?.channel).toBe(IPC.ACCOUNT_GET_SUMMARY)
  })

  it('delivers ACCOUNT_UPDATE without the IpcRendererEvent', () => {
    const seen: unknown[] = []
    api.account.onUpdate((state) => seen.push(state))

    emit(IPC.ACCOUNT_UPDATE, ACCOUNT_STATE)

    expect(seen).toEqual([ACCOUNT_STATE])
  })

  it('returns its own unsubscribe', () => {
    const seen: unknown[] = []
    const off = api.account.onUpdate((state) => seen.push(state))

    off()
    emit(IPC.ACCOUNT_UPDATE, ACCOUNT_STATE)

    expect(seen).toEqual([])
    expect(bridge.listeners.get(IPC.ACCOUNT_UPDATE)?.size ?? 0).toBe(0)
  })

  it('keeps account updates off the market listener and vice versa', () => {
    const onAccount: unknown[] = []
    const onMarket: unknown[] = []
    api.account.onUpdate((state) => onAccount.push(state))
    api.market.onUpdate((state) => onMarket.push(state))

    emit(IPC.ACCOUNT_UPDATE, ACCOUNT_STATE)

    expect(onAccount).toHaveLength(1)
    expect(onMarket).toHaveLength(0)
  })
})
