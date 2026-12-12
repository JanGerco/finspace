import { ipcMain, app } from 'electron'
import { homedir } from 'os'
import { IPC } from '../../shared/ipc-channels'
import { getLogger } from '../services/logger'
import {
  listWorkspaces,
  loadWorkspace,
  saveWorkspace,
  deleteWorkspace,
  fileWorkspace,
} from '../services/workspace-store'
import {
  listGroups,
  createGroup,
  updateGroup,
  setGroupArchived,
  deleteGroup,
} from '../services/group-store'
import {
  getLastWorkspaceId,
  setLastWorkspaceId,
} from '../services/settings'
import { registerMarketHandlers } from './market'
import { registerAccountHandlers } from './account'
import { registerAgentHandlers } from './agent'
import type {
  FinSpaceCreateGroupRequest,
  FinSpaceSaveWorkspaceRequest,
  FinSpaceUpdateGroupRequest,
} from '../../preload/api-types'

/**
 * Every channel main answers. The market channels live in ./market.ts and the
 * agent channels in ./agent.ts, each owning its own lifetime; this file wires
 * them in and answers the rest.
 *
 * INVARIANT: this app holds no credential to leak. The agent loop runs on
 * the user's Claude Code subscription, which the Agent SDK owns, so there
 * is no key channel here and settings.json stores nothing sensitive.
 */

const logger = getLogger('ipc')

export function registerIpcHandlers(): void {
  ipcMain.handle(IPC.APP_GET_PATH, (_e, name: unknown) => {
    if (name === 'home') return homedir()
    if (name === 'userData' || name === 'logs' || name === 'documents') return app.getPath(name)
    throw new Error(`unsupported path name: ${String(name)}`)
  })

  // ── Workspace persistence ───────────────────────────────────────────────
  ipcMain.handle(IPC.WORKSPACE_LIST, () => listWorkspaces())
  ipcMain.handle(IPC.WORKSPACE_LOAD, (_e, id: unknown) => loadWorkspace(id))
  ipcMain.handle(IPC.WORKSPACE_SAVE, (_e, req: FinSpaceSaveWorkspaceRequest) => saveWorkspace(req))
  ipcMain.handle(IPC.WORKSPACE_DELETE, (_e, id: unknown) => deleteWorkspace(id))
  // Filing, not editing: both of these rewrite the envelope and hand the body
  // back untouched, so a drag between folders never risks the layout.
  ipcMain.handle(IPC.WORKSPACE_SET_GROUP, (_e, id: unknown, groupId: unknown) =>
    fileWorkspace(id, { groupId: typeof groupId === 'string' ? groupId : null }),
  )
  ipcMain.handle(IPC.WORKSPACE_SET_ARCHIVED, (_e, id: unknown, archived: unknown) =>
    fileWorkspace(id, { archivedAt: archived === true ? new Date().toISOString() : null }),
  )
  ipcMain.handle(IPC.WORKSPACE_GET_LAST, () => getLastWorkspaceId())
  ipcMain.handle(IPC.WORKSPACE_SET_LAST, (_e, id: unknown) =>
    setLastWorkspaceId(typeof id === 'string' ? id : null),
  )

  // ── Desk groups ─────────────────────────────────────────────────────────
  // The folders the library is filed into. Archiving one is a SUBTREE
  // operation — see group-store — so it is one channel rather than the
  // renderer walking the tree and issuing N calls it could half-finish.
  ipcMain.handle(IPC.GROUP_LIST, () => listGroups())
  ipcMain.handle(IPC.GROUP_CREATE, (_e, req: FinSpaceCreateGroupRequest) => createGroup(req))
  ipcMain.handle(IPC.GROUP_UPDATE, (_e, req: FinSpaceUpdateGroupRequest) => updateGroup(req))
  ipcMain.handle(IPC.GROUP_SET_ARCHIVED, (_e, id: unknown, archived: unknown) =>
    setGroupArchived(id, archived === true),
  )
  ipcMain.handle(IPC.GROUP_DELETE, (_e, id: unknown) => deleteGroup(id))

  // ── Agent turns ────────────────────────────────────────────────────────
  registerAgentHandlers()

  // ── Market data ─────────────────────────────────────────────────────────
  registerMarketHandlers()

  // ── Account (a public address, read-only) ───────────────────────────────
  // After the market handlers, which build the hub these ride on.
  registerAccountHandlers()

  logger.info('ipc handlers registered')
}
