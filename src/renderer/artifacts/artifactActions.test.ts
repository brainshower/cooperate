// Artifacts REQ-020 – REQ-022.7: what the menus' actions do, and the one error
// notice a refusal or failure shows.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ notices: [] as Array<{ state: string; lead: string; what?: string; text: string }>, openCreatorChat: vi.fn(async () => true) }))
vi.mock('../ui/transientNoticeStore', () => ({ showTransientNotice: (notice: typeof h.notices[number]) => { h.notices.push(notice) } }))
vi.mock('./creatorChat', () => ({ openCreatorChat: h.openCreatorChat }))

import { deleteArtifact, deleteConfirmation, exportArtifactHtml, openArtifactChat, relocateArtifact, renameArtifact, runArtifactAction, type ArtifactActionTarget } from './artifactActions'

const target: ArtifactActionTarget = { workspaceId: 'ws', id: 'art_1a2b3c', label: 'Vendor comparison', folder: '.cooperate/artifacts/vendor-comparison', kept: false, creatorChat: 'actor-chat' }
const api = {
  artifactPickFolder: vi.fn(async (_request: unknown): Promise<string | null> => '/work/site/artifacts/vendor-comparison'),
  artifactRelocate: vi.fn(async (_request: unknown): Promise<unknown> => ({ ok: true, folder: 'artifacts/vendor-comparison' })),
  artifactExportHtml: vi.fn(async (_request: unknown): Promise<unknown> => ({ ok: true, path: '/tmp/vendor-comparison.html' })),
  artifactDelete: vi.fn(async (_request: unknown): Promise<unknown> => ({ ok: true })),
  artifactRename: vi.fn(async (_request: unknown): Promise<unknown> => ({ ok: true, label: 'x' })),
}
const refusal = (code: string) => ({ ok: false, code, message: 'a main-process sentence the user never sees' })

beforeEach(() => {
  h.notices.length = 0; h.openCreatorChat.mockClear(); h.openCreatorChat.mockResolvedValue(true)
  for (const mock of Object.values(api)) mock.mockClear()
  api.artifactPickFolder.mockResolvedValue('/work/site/artifacts/vendor-comparison')
  api.artifactRelocate.mockResolvedValue({ ok: true, folder: 'artifacts/vendor-comparison' })
  api.artifactExportHtml.mockResolvedValue({ ok: true, path: '/tmp/vendor-comparison.html' })
  api.artifactDelete.mockResolvedValue({ ok: true })
  api.artifactRename.mockResolvedValue({ ok: true, label: 'x' })
  ;(globalThis as unknown as { window: unknown }).window = { electronAPI: api }
})

describe('Keep in workspace… / Move…', () => {
  it('T-U-067 the main process shows the picker for this artifact, and a successful keep shows no notice', async () => {
    await expect(relocateArtifact(target)).resolves.toBe(true)
    expect(api.artifactPickFolder).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c' })
    expect(api.artifactRelocate).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', destination: '/work/site/artifacts/vendor-comparison' })
    expect(h.notices).toStrictEqual([])
  })

  it('T-U-067 a kept artifact uses the same flow', async () => {
    await expect(relocateArtifact({ ...target, kept: true, folder: 'docs/reports/vendors' })).resolves.toBe(true)
    expect(api.artifactPickFolder).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c' })
  })

  it('T-U-067 cancelling the picker changes nothing and shows nothing', async () => {
    api.artifactPickFolder.mockResolvedValue(null)
    await expect(relocateArtifact(target)).resolves.toBe(false)
    expect(api.artifactRelocate).not.toHaveBeenCalled()
    expect(h.notices).toStrictEqual([])
  })

  it.each([
    ['not-empty', "That folder isn't empty. Choose an empty folder or a new one."],
    ['not-a-folder', "That's a file, not a folder. Choose an empty folder or a new one."],
    ['outside-workspace', 'Choose a folder inside this workspace.'],
    ['workspace-root', 'An artifact needs a folder of its own, not the workspace folder itself.'],
    ['inside-cate', 'Choose a folder outside .cooperate.'],
    ['same-folder', 'The artifact is already in that folder.'],
    ['inside-itself', "Choose a folder that isn't inside the artifact's own folder."],
    ['move-failed', "The folder couldn't be moved. The artifact is where it was."],
    ['not-found', 'This artifact no longer exists.'],
  ])('T-U-067 a keep refused as %s shows exactly one error notice saying why', async (code, why) => {
    api.artifactRelocate.mockResolvedValue(refusal(code))
    await expect(relocateArtifact(target)).resolves.toBe(false)
    expect(h.notices).toStrictEqual([{ state: 'error', lead: "Couldn't move the artifact", what: why, text: `Couldn't move the artifact. ${why}` }])
  })

  it('T-U-067 a file chosen as the folder is not called a folder that isn’t empty', async () => {
    api.artifactRelocate.mockResolvedValue(refusal('not-a-folder'))
    await relocateArtifact(target)
    expect(h.notices).toHaveLength(1)
    expect(h.notices[0].what).not.toContain("isn't empty")
  })

  it('T-U-067 a keep that throws, or a picker that fails, still shows one notice', async () => {
    api.artifactRelocate.mockRejectedValue(new Error('ipc down'))
    await expect(relocateArtifact(target)).resolves.toBe(false)
    expect(h.notices).toHaveLength(1)
    h.notices.length = 0
    api.artifactPickFolder.mockRejectedValue(new Error('no dialog'))
    await expect(relocateArtifact(target)).resolves.toBe(false)
    expect(h.notices).toHaveLength(1)
    expect(h.notices[0].state).toBe('error')
  })
})

describe('a bad request (bad-args)', () => {
  const generic = 'Something went wrong. Nothing was changed.'
  it('T-U-067 shows one generic notice under the lead of the action that failed, never the move-failed text', async () => {
    api.artifactRelocate.mockResolvedValue(refusal('bad-args'))
    api.artifactRename.mockResolvedValue(refusal('bad-args'))
    api.artifactExportHtml.mockResolvedValue(refusal('bad-args'))
    api.artifactDelete.mockResolvedValue(refusal('bad-args'))
    await expect(relocateArtifact(target)).resolves.toBe(false)
    await expect(renameArtifact(target, 'New label')).resolves.toBe(false)
    await expect(exportArtifactHtml(target)).resolves.toBe(false)
    await expect(deleteArtifact(target, async () => true)).resolves.toBe(false)
    expect(h.notices.map(notice => [notice.lead, notice.what])).toStrictEqual([
      ["Couldn't move the artifact", generic], ["Couldn't rename the artifact", generic],
      ["Couldn't export the artifact", generic], ["Couldn't delete the artifact", generic],
    ])
    for (const notice of h.notices) expect(notice.text).not.toContain("couldn't be moved")
  })

  it('T-U-067 a code the renderer does not know still falls back to the action\'s own failure text', async () => {
    api.artifactExportHtml.mockResolvedValue(refusal('no-such-code'))
    await exportArtifactHtml(target)
    expect(h.notices).toStrictEqual([expect.objectContaining({ what: "The file couldn't be written." })])
  })
})

describe('Export HTML…', () => {
  it('T-U-067 a written file and a cancelled save dialog both show no notice', async () => {
    await expect(exportArtifactHtml(target)).resolves.toBe(true)
    expect(api.artifactExportHtml).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c' })
    api.artifactExportHtml.mockResolvedValue({ ok: true, canceled: true })
    await expect(exportArtifactHtml(target)).resolves.toBe(false)
    expect(h.notices).toStrictEqual([])
  })

  it('T-U-067 a failed export shows exactly one error notice', async () => {
    api.artifactExportHtml.mockResolvedValue(refusal('export-failed'))
    await expect(exportArtifactHtml(target)).resolves.toBe(false)
    expect(h.notices).toStrictEqual([{ state: 'error', lead: "Couldn't export the artifact", what: "The file couldn't be written.", text: "Couldn't export the artifact. The file couldn't be written." }])
  })
})

describe('Delete…', () => {
  it('T-U-067 a confirmed delete removes the artifact and shows no notice', async () => {
    const confirm = vi.fn(async () => true)
    await expect(deleteArtifact(target, confirm)).resolves.toBe(true)
    expect(confirm).toHaveBeenCalledWith(target)
    expect(api.artifactDelete).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c' })
    expect(h.notices).toStrictEqual([])
  })

  it('T-U-067 a kept artifact whose file was already gone is deleted, and one warning says its folder was left as it is', async () => {
    api.artifactDelete.mockResolvedValue({ ok: true, folderLeft: true })
    const kept = { ...target, kept: true, folder: 'reports/vendors' }
    await expect(deleteArtifact(kept, async () => true)).resolves.toBe(true)
    expect(h.notices).toStrictEqual([{ state: 'warning', lead: 'Deleted “Vendor comparison”', what: 'Its file was already gone, so its folder reports/vendors was left as it is.',
      text: 'Deleted “Vendor comparison”. Its file was already gone, so its folder reports/vendors was left as it is.' }])
  })

  it('T-U-067 cancelling the confirmation deletes nothing', async () => {
    await expect(deleteArtifact(target, async () => false)).resolves.toBe(false)
    expect(api.artifactDelete).not.toHaveBeenCalled()
    expect(h.notices).toStrictEqual([])
  })

  it('T-U-067 a failed delete shows exactly one error notice', async () => {
    api.artifactDelete.mockResolvedValue(refusal('delete-failed'))
    await expect(deleteArtifact(target, async () => true)).resolves.toBe(false)
    expect(h.notices).toStrictEqual([{ state: 'error', lead: "Couldn't delete the artifact", what: "The folder couldn't be removed. The artifact is still here.", text: "Couldn't delete the artifact. The folder couldn't be removed. The artifact is still here." }])
  })

  it('the confirmation names the artifact; a kept one says its folder is in the workspace and git can bring it back', () => {
    expect(deleteConfirmation(target)).toStrictEqual({ title: 'Delete “Vendor comparison”?', body: "The artifact and its file are removed. This can't be undone.", confirmLabel: 'Delete' })
    const kept = deleteConfirmation({ ...target, kept: true, folder: 'artifacts/vendor-comparison' })
    expect(kept.body).toContain('artifacts/vendor-comparison')
    expect(kept.body).toContain('workspace')
    expect(kept.body).toContain('git')
  })
})

describe('rename and Open its chat', () => {
  it('renames with the trimmed label; the same label asks nothing of the registry', async () => {
    await expect(renameArtifact(target, '  Vendors  ')).resolves.toBe(true)
    expect(api.artifactRename).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', label: 'Vendors' })
    api.artifactRename.mockClear()
    await expect(renameArtifact(target, 'Vendor comparison')).resolves.toBe(true)
    expect(api.artifactRename).not.toHaveBeenCalled()
  })

  it('a refused rename (empty label, artifact deleted meanwhile) shows one notice', async () => {
    api.artifactRename.mockResolvedValue(refusal('invalid-label'))
    await expect(renameArtifact(target, '   ')).resolves.toBe(false)
    expect(h.notices).toStrictEqual([expect.objectContaining({ state: 'error', lead: "Couldn't rename the artifact", what: 'An artifact needs a label.' })])
    h.notices.length = 0
    api.artifactRename.mockResolvedValue(refusal('not-found'))
    await renameArtifact(target, 'Other')
    expect(h.notices).toStrictEqual([expect.objectContaining({ what: 'This artifact no longer exists.' })])
  })

  it('Open its chat opens the creator chat; a chat that is gone shows one notice', async () => {
    await expect(openArtifactChat(target)).resolves.toBe(true)
    expect(h.openCreatorChat).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', label: 'Vendor comparison', creatorChat: 'actor-chat' })
    expect(h.notices).toStrictEqual([])
    h.openCreatorChat.mockResolvedValue(false)
    await expect(openArtifactChat(target)).resolves.toBe(false)
    expect(h.notices).toStrictEqual([expect.objectContaining({ state: 'error', lead: "Couldn't open the chat", what: 'That chat no longer exists.' })])
  })
})

describe('running a menu choice', () => {
  it('routes each shared id to its action, and does nothing for a dismissed menu or an id the menu handles itself', async () => {
    const ui = { confirmDelete: vi.fn(async () => true), beginRename: vi.fn() }
    await runArtifactAction('rename', target, ui)
    expect(ui.beginRename).toHaveBeenCalledWith(target)
    await runArtifactAction('relocate', target, ui)
    expect(api.artifactRelocate).toHaveBeenCalledTimes(1)
    await runArtifactAction('export-html', target, ui)
    expect(api.artifactExportHtml).toHaveBeenCalledTimes(1)
    await runArtifactAction('delete', target, ui)
    expect(ui.confirmDelete).toHaveBeenCalledWith(target)
    expect(api.artifactDelete).toHaveBeenCalledTimes(1)
    await runArtifactAction('open-chat', target, ui)
    expect(h.openCreatorChat).toHaveBeenCalledTimes(1)
    for (const mock of Object.values(api)) mock.mockClear()
    for (const id of [null, 'reload', 'open-source', 'open']) await runArtifactAction(id, target, ui)
    for (const mock of Object.values(api)) expect(mock).not.toHaveBeenCalled()
    expect(h.notices).toStrictEqual([])
  })
})
