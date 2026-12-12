import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC } from '../shared/ipc-channels'
import type { AgentEvent, AgentSendResult } from '../shared/agent-events'
import type { FeedState } from '@shared/models/feed'
import type {
  FinSpaceAccountResult,
  FinSpaceApi,
  FinSpaceDataSource,
  FinSpaceDeskGroup,
  FinSpaceMarketFetchResult,
  FinSpaceMarketFailure,
  FinSpaceWorkspaceRecord,
  FinSpaceWorkspaceSummary,
} from './api-types'

// One method per IPC channel, nothing else. `ipcRenderer` itself is never
// exposed: with it, any script the renderer loads could invoke every channel
// main has ever registered, including ones added later.

const api: FinSpaceApi = {
  getPath: (name) => ipcRenderer.invoke(IPC.APP_GET_PATH, name) as Promise<string>,

  workspaces: {
    list: () => ipcRenderer.invoke(IPC.WORKSPACE_LIST) as Promise<FinSpaceWorkspaceSummary[]>,
    load: (id) =>
      ipcRenderer.invoke(IPC.WORKSPACE_LOAD, id) as Promise<FinSpaceWorkspaceRecord | null>,
    save: (req) =>
      ipcRenderer.invoke(IPC.WORKSPACE_SAVE, req) as Promise<FinSpaceWorkspaceSummary | null>,
    delete: (id) => ipcRenderer.invoke(IPC.WORKSPACE_DELETE, id) as Promise<boolean>,
    setGroup: (id, groupId) =>
      ipcRenderer.invoke(IPC.WORKSPACE_SET_GROUP, id, groupId) as Promise<
        FinSpaceWorkspaceSummary | null
      >,
    setArchived: (id, archived) =>
      ipcRenderer.invoke(IPC.WORKSPACE_SET_ARCHIVED, id, archived) as Promise<
        FinSpaceWorkspaceSummary | null
      >,
    getLast: () => ipcRenderer.invoke(IPC.WORKSPACE_GET_LAST) as Promise<string | null>,
    setLast: (id) => ipcRenderer.invoke(IPC.WORKSPACE_SET_LAST, id) as Promise<void>,
  },

  groups: {
    list: () => ipcRenderer.invoke(IPC.GROUP_LIST) as Promise<FinSpaceDeskGroup[]>,
    create: (req) => ipcRenderer.invoke(IPC.GROUP_CREATE, req) as Promise<FinSpaceDeskGroup | null>,
    update: (req) => ipcRenderer.invoke(IPC.GROUP_UPDATE, req) as Promise<FinSpaceDeskGroup | null>,
    setArchived: (id, archived) =>
      ipcRenderer.invoke(IPC.GROUP_SET_ARCHIVED, id, archived) as Promise<number>,
    remove: (id) => ipcRenderer.invoke(IPC.GROUP_DELETE, id) as Promise<boolean>,
  },

  market: {
    source: () => ipcRenderer.invoke(IPC.MARKET_SOURCE) as Promise<FinSpaceDataSource>,
    subscribe: (key) => ipcRenderer.invoke(IPC.MARKET_SUBSCRIBE, key),
    unsubscribe: (key) => ipcRenderer.invoke(IPC.MARKET_UNSUBSCRIBE, key),
    retry: (key) => ipcRenderer.invoke(IPC.MARKET_RETRY, key),
    fetch: (request) =>
      ipcRenderer.invoke(IPC.MARKET_FETCH, request) as Promise<
        FinSpaceMarketFetchResult | FinSpaceMarketFailure
      >,
    // The IpcRendererEvent is dropped deliberately: handing the renderer an
    // object with a `sender` on it would give page code a way back to the
    // channel surface this bridge exists to narrow.
    onUpdate: (listener) => {
      const wrapped = (_event: IpcRendererEvent, state: FeedState): void => listener(state)
      ipcRenderer.on(IPC.MARKET_UPDATE, wrapped)
      return () => ipcRenderer.removeListener(IPC.MARKET_UPDATE, wrapped)
    },
  },

  // Read-only, as a surface: an address goes out, read-only state comes back, and
  // there is no method here that could carry a key or place an order.
  account: {
    getAddress: () => ipcRenderer.invoke(IPC.ACCOUNT_GET_ADDRESS) as Promise<string | null>,
    setAddress: (address) => ipcRenderer.invoke(IPC.ACCOUNT_SET_ADDRESS, address),
    summary: (address) =>
      ipcRenderer.invoke(IPC.ACCOUNT_GET_SUMMARY, address) as Promise<FinSpaceAccountResult>,
    onUpdate: (listener) => {
      // The IpcRendererEvent is dropped for the same reason it is on
      // market.onUpdate: its `sender` is a way back to the whole channel
      // surface this bridge exists to narrow.
      const wrapped = (_event: IpcRendererEvent, state: FeedState<'account'>): void =>
        listener(state)
      ipcRenderer.on(IPC.ACCOUNT_UPDATE, wrapped)
      return () => ipcRenderer.removeListener(IPC.ACCOUNT_UPDATE, wrapped)
    },
  },

  agent: {
    send: (request) => ipcRenderer.invoke(IPC.AGENT_SEND, request) as Promise<AgentSendResult>,
    cancel: () => ipcRenderer.invoke(IPC.AGENT_CANCEL) as Promise<void>,
    title: (request) => ipcRenderer.invoke(IPC.AGENT_TITLE, request) as Promise<string | null>,
    onEvent: (listener) => {
      // One listener per subscriber, removed by the returned function. The
      // event carries its own turnId, so a late subscriber can ignore a turn
      // it did not start rather than needing a separate channel.
      const wrapped = (_e: unknown, event: AgentEvent): void => listener(event)
      ipcRenderer.on(IPC.AGENT_EVENT, wrapped)
      return () => ipcRenderer.removeListener(IPC.AGENT_EVENT, wrapped)
    },
  },
}

// contextIsolation is on, so this is the only channel between the two worlds.
// The `else` branch exists because a misconfigured window would otherwise
// throw here and render a blank app with no explanation.
if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('api', api)
} else {
  throw new Error('contextIsolation is disabled — refusing to expose the API on window')
}
