// =============================================================================
// How a launch starts (Remote Works Like Local REQ-020, REQ-021).
//
// A real launch starts at the Workspace Chooser. A test copy (an E2E launch or an
// app-driver copy: CATE_E2E=1, never a packaged release build) starts without it
// by default, so the specs and the driver keep today's start: what the copy saved
// is reopened, and where nothing is, a folder is opened as its workspace (a fresh
// temporary one, or the one CATE_E2E_START names). A test copy opts into the
// chooser with CATE_E2E_START=chooser.
// =============================================================================

import path from 'node:path'

/** The test copies' start option (e2e/fixtures/electron-app.ts, scripts/app-driver.mjs). */
export const START_OPTION_ENV = 'CATE_E2E_START'
/** Its value for a test copy that starts at the chooser, as a real launch does. */
export const START_AT_CHOOSER = 'chooser'

export type LaunchStart =
  /** The chooser, before any workspace opens. */
  | { kind: 'chooser' }
  /** A test copy: reopen what it saved; with nothing saved, open `folder` as its
   *  workspace (null: a fresh temporary folder). */
  | { kind: 'folder'; folder: string | null }

/** How this launch starts. `packaged` is app.isPackaged: a release build ignores the
 *  test copies' option, whatever its environment says. */
export function launchStart(env: Record<string, string | undefined>, packaged: boolean): LaunchStart {
  if (packaged || env.CATE_E2E !== '1') return { kind: 'chooser' }
  const option = env[START_OPTION_ENV]?.trim()
  if (option === START_AT_CHOOSER) return { kind: 'chooser' }
  if (option && path.isAbsolute(option)) return { kind: 'folder', folder: path.resolve(option) }
  return { kind: 'folder', folder: null }
}

/** The name a test copy's fresh start folder is given: it becomes the workspace's
 *  name, the same one an untitled workspace had (so specs read it as before). */
export const START_FOLDER_NAME = 'Workspace'
