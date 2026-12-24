// Test Plan: pptx-presentations §4.3.1
import { describe, expect, it, vi } from 'vitest'
import { isPresentationFile, openPresentationFile, type PresentationOpenDeps } from './presentationFiles'
import { formatLocator } from '../../../shared/runtimeLocator'

function deps(openPath: PresentationOpenDeps['openPath'] = vi.fn(async () => {})) {
  return { openPath: vi.fn(openPath), notice: vi.fn() }
}

describe('presentationFiles — isPresentationFile (REQ-013)', () => {
  it('T-U-066 treats .pptx, .POTX and .ppt as decks', () => {
    expect(isPresentationFile('/repo/Deck.pptx')).toBe(true)
    expect(isPresentationFile('/repo/Brand.POTX')).toBe(true)
    expect(isPresentationFile('/repo/old.ppt')).toBe(true)
    expect(isPresentationFile(formatLocator({ runtimeId: 'srv_1', path: '/home/me/My Deck.pptx' }))).toBe(true)
  })

  it('T-U-066 does not treat other files as decks', () => {
    expect(isPresentationFile('/repo/deck.pdf')).toBe(false)
    expect(isPresentationFile('/repo/sheet.xlsx')).toBe(false)
    expect(isPresentationFile('/repo/macro.pptm')).toBe(false)
    expect(isPresentationFile('/repo/pptx')).toBe(false)
    expect(isPresentationFile('/repo/folder.pptx/notes')).toBe(false)
    expect(isPresentationFile(formatLocator({ runtimeId: 'srv_1', path: '/home/me/deck.pdf' }))).toBe(false)
  })
})

describe('presentationFiles — openPresentationFile (REQ-013)', () => {
  it('T-U-067 opens a local deck in the default app', async () => {
    const d = deps()
    await openPresentationFile('/repo/Deck.pptx', 'ws-1', d)
    expect(d.openPath).toHaveBeenCalledWith('/repo/Deck.pptx', 'ws-1')
    expect(d.notice).not.toHaveBeenCalled()
  })

  it('T-U-067 shows an error notice naming the file when the open fails', async () => {
    const d = deps(async () => { throw new Error("Error invoking remote method 'shell:openPath': Error: No application knows how to open it") })
    await openPresentationFile('/repo/Deck.pptx', 'ws-1', d)
    expect(d.notice).toHaveBeenCalledTimes(1)
    const notice = d.notice.mock.calls[0][0]
    expect(notice.state).toBe('error')
    expect(notice.lead).toContain('Deck.pptx')
    expect(notice.what).toBe('No application knows how to open it')
  })

  it('T-U-068 a deck in a remote workspace shows the remote warning and opens nothing', async () => {
    const d = deps()
    await openPresentationFile(formatLocator({ runtimeId: 'srv_1', path: '/home/me/Deck.pptx' }), 'ws-remote', d)
    expect(d.openPath).not.toHaveBeenCalled()
    expect(d.notice).toHaveBeenCalledTimes(1)
    const notice = d.notice.mock.calls[0][0]
    expect(notice.state).toBe('warning')
    expect(notice.lead).toBe("Can't open Deck.pptx")
    expect(notice.what).toBe("Files in a remote workspace can't open in a local app. Ask the agent to save it as a PDF.")
  })
})
