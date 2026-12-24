// Test Plan: always-on-server §4.2.2
/**
 * Always-On Server REQ-007 AC4, REQ-019, REQ-022 (with T-U-23.2.08): a joined
 * screen never writes its folder's `workspace.json` or `session.json`. The
 * layout is the server app's model's, changed by the screen's intents through
 * the `layout` service (model.ts, chatsServed.ts); the screen's own state
 * stays on its computer. Driven through the screen adapter
 * (serve/screenRuntime.ts) with a fake back end that holds the files.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Runtime } from '../runtime/types'
import { screenRuntime } from '../serve/screenRuntime'
import { isLayoutFile, isSessionFile } from './modelPanels'

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const FOLDER = '/work/site'
const LAYOUT = `${FOLDER}/.cooperate/workspace.json`
const SESSION = `${FOLDER}/.cooperate/session.json`

/** Every write the back end itself was asked for. */
const backEndWrites: string[] = []

function backEnd(files: Map<string, string>): Runtime {
  return {
    file: {
      readFile: async (file: string) => { const text = files.get(file); if (text === undefined) throw new Error('ENOENT'); return text },
      writeFile: async (file: string, content: string) => { backEndWrites.push(file); files.set(file, content); return file },
    },
  } as unknown as Runtime
}

describe('a joined screen never writes the workspace\'s layout or session file', () => {
  let files: Map<string, string>
  beforeEach(() => {
    backEndWrites.length = 0
    files = new Map([[LAYOUT, '{"version":1,"name":"site","color":""}'], [SESSION, '{"version":1,"panels":{}}']])
  })

  it('T-U-23.2.08 the screen\'s layout and session writes are refused, and the files stay as the server wrote them', async () => {
    const screen = screenRuntime(() => backEnd(files), { slot: 1, backEndScope: 'local', folder: FOLDER })
    const layout = files.get(LAYOUT)
    const session = files.get(SESSION)
    await expect(screen.runtime.file.writeFile(LAYOUT, '{"version":1,"name":"mine","color":""}')).rejects.toMatchObject({ code: 'layout-server-only' })
    await expect(screen.runtime.file.writeFile(SESSION, '{"version":1,"panels":{}}')).rejects.toMatchObject({ code: 'layout-server-only' })
    expect(files.get(LAYOUT)).toBe(layout)
    expect(files.get(SESSION)).toBe(session)
    expect(backEndWrites).toStrictEqual([])
  })

  it('other files, and another folder\'s layout, are written as sent', async () => {
    const screen = screenRuntime(() => backEnd(files), { slot: 1, backEndScope: 'local', folder: FOLDER })
    await screen.runtime.file.writeFile(`${FOLDER}/notes.json`, '{"x":1}')
    await screen.runtime.file.writeFile('/work/other/.cooperate/workspace.json', '{}')
    expect(files.get(`${FOLDER}/notes.json`)).toBe('{"x":1}')
    expect(backEndWrites).toStrictEqual([`${FOLDER}/notes.json`, '/work/other/.cooperate/workspace.json'])
  })

  it('knows the layout and session files only for its own folder', () => {
    expect(isLayoutFile(FOLDER, LAYOUT)).toBe(true)
    expect(isLayoutFile(FOLDER, '/work/other/.cooperate/workspace.json')).toBe(false)
    expect(isLayoutFile(FOLDER, SESSION)).toBe(false)
    expect(isLayoutFile(FOLDER, `${FOLDER}/sub/.cooperate/workspace.json`)).toBe(false)
    expect(isSessionFile(FOLDER, SESSION)).toBe(true)
    expect(isSessionFile(FOLDER, LAYOUT)).toBe(false)
  })
})
