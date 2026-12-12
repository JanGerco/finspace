// Fixture builders for the workspace tests.
//
// Every fixture is built THROUGH the reducer rather than as an object literal, so
// a test can never assert against a workspace shape the real code would refuse
// to produce. Timestamps are fixed so `updatedAt` assertions stay deterministic.

import type { CreateWindowInput, ReducerOptions, Workspace } from './index'
import { createWindow, createWorkspace } from './index'

export const T0 = '2026-01-01T00:00:00.000Z'
export const T1 = '2026-01-02T00:00:00.000Z'

export const FIXTURE_OPTIONS: ReducerOptions = { now: T0, createdBy: 'user' }

export function emptyWorkspace(name = 'Test Desk'): Workspace {
  return createWorkspace({ id: 'ws_1', name, now: T0 })
}

/** Build a workspace by running create_window for each spec. Throws on failure —
 *  a fixture that cannot be built is a broken test, not a test case. */
export function workspaceWith(...specs: CreateWindowInput[]): Workspace {
  return specs.reduce<Workspace>((workspace, spec) => {
    const outcome = createWindow(workspace, spec, FIXTURE_OPTIONS)
    if (!outcome.result.ok) {
      throw new Error(`fixture create_window failed: ${outcome.result.message}`)
    }
    return outcome.workspace
  }, emptyWorkspace())
}

/** Deep clone via JSON, for asserting that an action did not mutate its input. */
export function snapshot<T>(value: T): T {
  return JSON.parse(JSON.stringify(value))
}
